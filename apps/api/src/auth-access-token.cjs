'use strict';
// Internal JWT service; no public HTTP routes or token logging.
const {createPrivateKey,createPublicKey,randomUUID}=require('node:crypto');
const {hashRefreshToken,rotateRefreshSession,InvalidRefreshSessionError}=require('./auth-session.cjs');
const {loginEmailSession}=require('./auth-email-login.cjs');
const {loginOidcSession,OidcLoginRejectedError}=require('./auth-oidc-login.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KID=/^[a-zA-Z0-9_-]{1,64}$/;
const TTL=900;
const DELIVERY_WINDOW_SECONDS=300;
class InvalidAccessTokenError extends Error{
  constructor(){super('invalid_access_token');this.name='InvalidAccessTokenError';}
}
class AccessTokenUnavailableError extends Error{
  constructor(){super('access_token_unavailable');this.name='AccessTokenUnavailableError';}
}
function configError(){return TypeError('invalid_access_token_configuration');}
function ecP256(key){return key.asymmetricKeyType==='ec'&&key.asymmetricKeyDetails?.namedCurve==='prime256v1';}
function createAccessTokenService({pool,limiter,issuer,audience,activeKid,privateKey,publicKeys,oidcProviders=null}={}){
  if(!pool||typeof pool.query!=='function'||!limiter||typeof limiter.check!=='function'||
     typeof issuer!=='string'||issuer.length<1||issuer.length>256||
     typeof audience!=='string'||audience.length<1||audience.length>256||
     typeof activeKid!=='string'||!KID.test(activeKid)||typeof privateKey!=='string'||
     !publicKeys||typeof publicKeys!=='object'||Array.isArray(publicKeys))throw configError();
  const providers=new Map();
  if(oidcProviders!==null){
    if(typeof oidcProviders!=='object'||Array.isArray(oidcProviders))throw configError();
    for(const [name,service] of Object.entries(oidcProviders)){
      if(name!=='GOOGLE'||!service||(service.purpose!==undefined&&service.purpose!=='LOGIN')||typeof service.complete!=='function')throw configError();
      // Capture trusted method at construction, never accept a request-supplied service.
      providers.set(name,Object.freeze({complete:service.complete.bind(service)}));
    }
  }
  const keys=new Map();let signingKey;
  try{
    signingKey=createPrivateKey(privateKey);
    if(!ecP256(signingKey))throw configError();
    const entries=Object.entries(publicKeys);
    if(entries.length<1||entries.length>8)throw configError();
    for(const [kid,pem] of entries){
      if(!KID.test(kid)||typeof pem!=='string'||!pem.startsWith('-----BEGIN PUBLIC KEY-----'))throw configError();
      const key=createPublicKey(pem);
      if(!ecP256(key))throw configError();
      keys.set(kid,key);
    }
    if(!keys.has(activeKid)||!createPublicKey(signingKey).export({type:'spki',format:'der'}).equals(keys.get(activeKid).export({type:'spki',format:'der'})))throw configError();
  }catch{throw configError();}
  const jose=()=>import('jose');
  // Always query PostgreSQL, no positive validity cache. A JWT alone is never authority.
  const eligibility=" AND u.status='ACTIVE' AND u.admission_status='APPROVED' AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider IN ('EMAIL','GOOGLE')) "+
    "AND (NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL') "+
    "OR (u.email_verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id=u.id AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text)))";
  async function liveSession(sessionId,condition,value,queryable=pool){
    let result;
    try{result=await queryable.query(
      "SELECT s.id,s.user_id,s.expires_at,s.delivery_deadline,s.delivery_confirmed_at FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id "+
      "WHERE s.id=$1 AND "+condition+"=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL OR s.delivery_deadline>clock_timestamp())"+eligibility,
      [sessionId,value]);}catch{throw new AccessTokenUnavailableError();}
    if(result.rowCount!==1)throw new InvalidAccessTokenError();
    return result.rows[0];
  }
  async function mint(client,session){
    // The session is not visible to other connections until this transaction commits.
    const row=await liveSession(session.sessionId,'s.refresh_token_hash',hashRefreshToken(session.refreshToken),client);
    const now=Math.floor(Date.now()/1000),exp=Math.min(now+TTL,Math.floor(new Date(row.expires_at).getTime()/1000));
    if(exp<=now)throw new InvalidAccessTokenError();
    try{
      const pending=await client.query(
        "UPDATE auth_sessions SET delivery_deadline=LEAST(expires_at,clock_timestamp()+($2::int*interval '1 second')) "+
        "WHERE id=$1 AND delivery_deadline IS NULL AND delivery_confirmed_at IS NULL AND revoked_at IS NULL RETURNING delivery_deadline",
        [row.id,DELIVERY_WINDOW_SECONDS]);
      if(pending.rowCount!==1)throw new AccessTokenUnavailableError();
      const {SignJWT}=await jose();
      const accessToken=await new SignJWT({sid:row.id}).setProtectedHeader({alg:'ES256',typ:'at+jwt',kid:activeKid})
        .setIssuer(issuer).setAudience(audience).setSubject(row.user_id).setJti(randomUUID()).setIssuedAt(now).setExpirationTime(exp).sign(signingKey);
      return Object.freeze({userId:row.user_id,...session,accessToken,accessExpiresAt:new Date(exp*1000).toISOString(),confirmBy:new Date(pending.rows[0].delivery_deadline).toISOString()});
    }catch{throw new AccessTokenUnavailableError();}
  }
  async function login(input,options={}){
    return loginEmailSession(pool,limiter,input,options,mint);
  }
  async function loginOidc(provider,input,options={}){
    const service=providers.get(provider);
    if(!service)throw new OidcLoginRejectedError();
    return loginOidcSession(pool,provider,service,input,options,mint);
  }
  async function refresh(input){
    let hash=null;
    try{hash=hashRefreshToken(input?.refreshToken);}catch(e){if(!(e instanceof InvalidRefreshSessionError))throw e;}
    let admission;
    try{admission=await limiter.check('refresh',{clientIp:input?.clientIp,subject:hash??'invalid-token'});}
    catch{throw new AccessTokenUnavailableError();}
    if(!admission||typeof admission.allowed!=='boolean')throw new AccessTokenUnavailableError();
    if(!admission.allowed||hash===null)throw new InvalidRefreshSessionError();
    return rotateRefreshSession(pool,input.refreshToken,mint);
  }
  async function verify(accessToken){
    if(typeof accessToken!=='string'||accessToken.length>4096||!(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).test(accessToken))throw new InvalidAccessTokenError();
    let payload;
    try{
      const {jwtVerify}=await jose();
      const result=await jwtVerify(accessToken,header=>{
        if(header.alg!=='ES256'||header.typ!=='at+jwt'||typeof header.kid!=='string'||!keys.has(header.kid)||
           Object.keys(header).sort().join(',')!=='alg,kid,typ')throw new InvalidAccessTokenError();
        return keys.get(header.kid);
      },{algorithms:['ES256'],typ:'at+jwt',issuer,audience,requiredClaims:['iss','aud','sub','sid','jti','iat','exp'],clockTolerance:0,maxTokenAge:TTL});
      payload=result.payload;
      const now=Math.floor(Date.now()/1000);
      if(payload.iss!==issuer||payload.aud!==audience||!UUID.test(payload.sub??'')||!UUID.test(payload.sid??'')||
         !UUID.test(payload.jti??'')||typeof payload.sub!=='string'||typeof payload.sid!=='string'||typeof payload.jti!=='string'||
         !Number.isSafeInteger(payload.iat)||!Number.isSafeInteger(payload.exp)||payload.iat>now||payload.exp<=now||
         payload.exp<=payload.iat||payload.exp-payload.iat>TTL)throw new InvalidAccessTokenError();
    }catch{throw new InvalidAccessTokenError();}
    const row=await liveSession(payload.sid,'s.user_id',payload.sub);
    if(payload.exp*1000>new Date(row.expires_at).getTime())throw new InvalidAccessTokenError();
    if(row.delivery_deadline!==null&&row.delivery_confirmed_at===null){
      // First successful JWT use proves possession, not delivery of both secrets.
      // Serialize confirmation with refresh, logout, reset and account changes.
      let client;
      try{
        client=await pool.connect();
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='1s'");
        await client.query("SET LOCAL statement_timeout='5s'");
        const owner=await client.query("SELECT id FROM auth_users WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' FOR UPDATE",[payload.sub]);
        if(owner.rowCount!==1)throw new InvalidAccessTokenError();
        const current=await liveSession(payload.sid,'s.user_id',payload.sub,client);
        if(payload.exp<=Math.floor(Date.now()/1000)||payload.exp*1000>new Date(current.expires_at).getTime())throw new InvalidAccessTokenError();
        if(current.delivery_deadline!==null&&current.delivery_confirmed_at===null){
          const confirmed=await client.query(
            "WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS t) "+
            "UPDATE auth_sessions s SET delivery_confirmed_at=stamp.t FROM stamp "+
            "WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>stamp.t "+
            "AND s.delivery_confirmed_at IS NULL AND s.delivery_deadline>stamp.t RETURNING s.id",
            [payload.sid,payload.sub]);
          if(confirmed.rowCount!==1)throw new InvalidAccessTokenError();
        }
        await client.query('COMMIT');
      }catch(e){
        if(client){try{await client.query('ROLLBACK');}catch{}}
        if(e instanceof InvalidAccessTokenError)throw e;
        throw new AccessTokenUnavailableError();
      }finally{if(client)client.release();}
    }
    return Object.freeze({userId:row.user_id,sessionId:row.id});
  }
  return Object.freeze({login,loginOidc,refresh,verify});
}
module.exports={createAccessTokenService,InvalidAccessTokenError,AccessTokenUnavailableError};

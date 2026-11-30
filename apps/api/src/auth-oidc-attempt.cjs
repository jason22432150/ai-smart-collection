'use strict';
// Purpose-separated OIDC state machine; no provider HTTP or identity mutation.
const {randomBytes,createHash,createHmac}=require('node:crypto');
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const PROFILE=/^[a-z0-9_-]{1,64}$/;
const TTL_SECONDS=300,MAX_PENDING=10000;
class OidcAttemptRejectedError extends Error{
  constructor(){super('oidc_attempt_rejected');this.name='OidcAttemptRejectedError';}
}
class OidcAttemptUnavailableError extends Error{
  constructor(){super('oidc_attempt_unavailable');this.name='OidcAttemptUnavailableError';}
}
const validToken=value=>typeof value==='string'&&TOKEN.test(value)&&Buffer.from(value,'base64url').length===32&&Buffer.from(value,'base64url').toString('base64url')===value;
const digest=value=>createHash('sha256').update(value,'utf8').digest('hex');
function configError(){return TypeError('invalid_oidc_attempt_configuration');}
function createOidcAttemptService({pool,limiter,secret,profiles}={}){
  if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||!limiter||typeof limiter.check!=='function'||
     !Buffer.isBuffer(secret)||secret.length!==32||!Array.isArray(profiles)||profiles.length<1||profiles.length>16)throw configError();
  const key=Buffer.from(secret),configured=new Map();
  for(const item of profiles){
    if(!item||typeof item.id!=='string'||!PROFILE.test(item.id)||configured.has(item.id)||
       item.provider!=='GOOGLE'||!['LOGIN','LINK_GOOGLE','LINK_EMAIL','UNLINK_EMAIL'].includes(item.purpose??'LOGIN')||typeof item.clientId!=='string'||item.clientId.length<1||item.clientId.length>255||
       !/^[A-Za-z0-9._-]+$/.test(item.clientId)||typeof item.redirectUri!=='string'||item.redirectUri.length>1024)throw configError();
    let uri;try{uri=new URL(item.redirectUri);}catch{throw configError();}
    // Initial backend callback profile only. Native custom-scheme flows are separate.
    if(uri.protocol!=='https:'||uri.username||uri.password||uri.hash||uri.search||uri.href!==item.redirectUri)throw configError();
    const p=Object.freeze({id:item.id,provider:item.provider,clientId:item.clientId,redirectUri:item.redirectUri,purpose:item.purpose??'LOGIN'});
    configured.set(p.id,Object.freeze({...p,configHash:createHmac('sha256',key).update(JSON.stringify(p)).digest('hex')}));
  }
  const derive=(kind,p,state)=>createHmac('sha256',key).update(JSON.stringify(['oidc-attempt-v1',kind,p.configHash,state])).digest('base64url');
  const bindingHash=(p,binding)=>createHmac('sha256',key).update(JSON.stringify(['oidc-binding-v1',p.configHash,binding])).digest('hex');
  async function admit(action,input,subject){
    let result;
    try{result=await limiter.check(action,{clientIp:input?.clientIp,subject});}catch{throw new OidcAttemptUnavailableError();}
    if(!result||typeof result.allowed!=='boolean')throw new OidcAttemptUnavailableError();
    if(!result.allowed)throw new OidcAttemptRejectedError();
  }
  function profile(input){
    if(typeof input?.profileId!=='string'||!PROFILE.test(input.profileId))return null;
    const p=configured.get(input.profileId);
    return p&&p.purpose===(input.purpose??'LOGIN')?p:null;
  }
  async function begin(input){
    const p=profile(input),binding=input?.clientBinding;
    await admit('oidcBegin',input,p?'profile:'+p.id:'invalid-profile');
    if(!p||!validToken(binding))throw new OidcAttemptRejectedError();
    const state=randomBytes(32).toString('base64url');
    let client;
    try{
      client=await pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='1s'");
      // Bound storage across all replicas; cleanup never consumes valid attempts.
      await client.query('SELECT pg_advisory_xact_lock(245819,401)');
      await client.query('DELETE FROM auth_oidc_attempts WHERE state_hash IN (SELECT state_hash FROM auth_oidc_attempts WHERE expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED)');
      const count=await client.query('SELECT count(*)::int AS n FROM auth_oidc_attempts');
      if(count.rows[0].n>=MAX_PENDING)throw new OidcAttemptUnavailableError();
      const created=await client.query(
        "INSERT INTO auth_oidc_attempts(state_hash,binding_hash,provider,profile_id,config_hash,expires_at) "+
        "VALUES($1,$2,$3,$4,$5,clock_timestamp()+($6::int*interval '1 second')) RETURNING expires_at",
        [digest(state),bindingHash(p,binding),p.provider,p.id,p.configHash,TTL_SECONDS]);
      await client.query('COMMIT');
      const nonce=derive('nonce',p,state);
      const pkce=Object.freeze({method:'S256',challenge:createHash('sha256').update(derive('pkce',p,state),'ascii').digest('base64url')});
      return Object.freeze({provider:p.provider,purpose:p.purpose,profileId:p.id,clientId:p.clientId,redirectUri:p.redirectUri,state,nonce,pkce,expiresAt:new Date(created.rows[0].expires_at).toISOString()});
    }catch(e){if(client){try{await client.query('ROLLBACK');}catch{}}throw new OidcAttemptUnavailableError();}
    finally{if(client)client.release();}
  }
  async function consume(input){
    const p=profile(input),state=input?.state,binding=input?.clientBinding;
    await admit('oidcConsume',input,validToken(state)?digest(state):'invalid-state');
    if(!p||!validToken(state)||!validToken(binding))throw new OidcAttemptRejectedError();
    let result;
    try{
      // Single atomic delete: wrong profile/binding does not burn a valid attempt.
      result=await pool.query(
        "DELETE FROM auth_oidc_attempts WHERE state_hash=$1 AND binding_hash=$2 AND provider=$3 AND profile_id=$4 AND config_hash=$5 AND expires_at>clock_timestamp() RETURNING state_hash",
        [digest(state),bindingHash(p,binding),p.provider,p.id,p.configHash]);
    }catch{throw new OidcAttemptUnavailableError();}
    if(result.rowCount!==1)throw new OidcAttemptRejectedError();
    // Trusted server-side exchange only. Never return the verifier to a public client.
    return Object.freeze({provider:p.provider,purpose:p.purpose,profileId:p.id,clientId:p.clientId,redirectUri:p.redirectUri,expectedNonce:derive('nonce',p,state),codeVerifier:derive('pkce',p,state)});
  }
  return Object.freeze({begin,consume});
}
module.exports={createOidcAttemptService,OidcAttemptRejectedError,OidcAttemptUnavailableError};

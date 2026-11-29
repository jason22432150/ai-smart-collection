'use strict';
// Trusted backend-only Apple authorization-code exchange. No account mutation.
const {createHash,timingSafeEqual,createPrivateKey}=require('node:crypto');
const AUTH='https://appleid.apple.com/auth/authorize';
const TOKEN='https://appleid.apple.com/auth/token';
const KEYS='https://appleid.apple.com/auth/keys';
const ISSUERS=['https://appleid.apple.com'];
const MAX_BODY=65536, TIMEOUT=5000, CACHE_MS=300000;
class AppleOidcRejectedError extends Error{
  constructor(){super('apple_oidc_rejected');this.name='AppleOidcRejectedError';}
}
class AppleOidcUnavailableError extends Error{
  constructor(){super('apple_oidc_unavailable');this.name='AppleOidcUnavailableError';}
}
const safeString=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&/^[\x21-\x7e]+$/.test(v);
function same(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length&&timingSafeEqual(x,y);
}
async function jsonRequest(fetcher,url,options={}){
  const signal=AbortSignal.timeout(TIMEOUT);
  let response,reader;
  try{
    response=await fetcher(url,{...options,redirect:'error',signal,cache:'no-store'});
    if(response.status!==200){
      if(response.body)await response.body.cancel();
      if(url===TOKEN&&response.status===400)throw new AppleOidcRejectedError();
      throw new AppleOidcUnavailableError();
    }
    if(!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw new AppleOidcUnavailableError();
    const size=response.headers.get('content-length');
    if(size!==null&&(!/^\d+$/.test(size)||Number(size)>MAX_BODY))throw new AppleOidcUnavailableError();
    reader=response.body.getReader();let total=0;const chunks=[];
    while(true){
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;if(total>MAX_BODY)throw new AppleOidcUnavailableError();
      chunks.push(Buffer.from(value));
    }
    const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AppleOidcUnavailableError();
    return parsed;
  }catch(e){
    if(reader){try{await reader.cancel();}catch{}}
    else if(response?.body&&!response.bodyUsed){try{await response.body.cancel();}catch{}}
    if(e instanceof AppleOidcRejectedError)throw e;
    throw new AppleOidcUnavailableError();
  }finally{if(reader)reader.releaseLock();}
}
function createAppleOidcService({attempts,profileId,clientId,teamId,keyId,privateKey,redirectUri,fetcher=globalThis.fetch}={}){
  if(!attempts||typeof attempts.begin!=='function'||typeof attempts.consume!=='function'||
    typeof profileId!=='string'||!(/^[a-z0-9_-]{1,64}$/).test(profileId)||
    !safeString(clientId,255)||!(/^[A-Za-z0-9.-]+$/).test(clientId)||
    typeof teamId!=='string'||!(/^[A-Z0-9]{10}$/).test(teamId)||typeof keyId!=='string'||!(/^[A-Z0-9]{10}$/).test(keyId)||typeof privateKey!=='string'||typeof fetcher!=='function'||typeof redirectUri!=='string'||redirectUri.length>1024)
    throw TypeError('invalid_apple_oidc_configuration');
  let uri;try{uri=new URL(redirectUri);}catch{throw TypeError('invalid_apple_oidc_configuration');}
  if(uri.protocol!=='https:'||uri.username||uri.password||uri.search||uri.hash||uri.href!==redirectUri)
    throw TypeError('invalid_apple_oidc_configuration');
  let signingKey;
  try{signingKey=createPrivateKey(privateKey);if(signingKey.asymmetricKeyType!=='ec'||signingKey.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error('wrong curve');}
  catch{throw TypeError('invalid_apple_oidc_configuration');}
  async function signClientSecret(){
    try{
      const {SignJWT}=await import('jose');const now=Math.floor(Date.now()/1000);
      return await new SignJWT({}).setProtectedHeader({alg:'ES256',kid:keyId}).setIssuer(teamId).setSubject(clientId).setAudience('https://appleid.apple.com').setIssuedAt(now).setExpirationTime(now+300).sign(signingKey);
    }catch{throw new AppleOidcUnavailableError();}
  }
  let cached=null,loading=null,nextFetch=0;
  async function keyset(){
    if(cached&&Date.now()<cached.until)return cached.resolve;
    if(loading)return loading;
    if(Date.now()<nextFetch)throw new AppleOidcUnavailableError();
    nextFetch=Date.now()+10000;
    loading=(async()=>{
      try{
        const {createLocalJWKSet}=await import('jose');
        const jwks=await jsonRequest(fetcher,KEYS);
        if(!Array.isArray(jwks.keys)||jwks.keys.length<1||jwks.keys.length>16)throw new AppleOidcUnavailableError();
        const seen=new Set();
        for(const k of jwks.keys){
          if(!k||k.kty!=='RSA'||k.alg!=='RS256'||k.use!=='sig'||!safeString(k.kid,128)||seen.has(k.kid)||
             !safeString(k.n,2048)||!safeString(k.e,16)||!(/^[A-Za-z0-9_-]+$/).test(k.n)||!(/^[A-Za-z0-9_-]+$/).test(k.e)||
             Buffer.from(k.n,'base64url').length<256||Object.hasOwn(k,'d'))throw new AppleOidcUnavailableError();
          seen.add(k.kid);
        }
        const resolve=createLocalJWKSet(jwks);
        cached={resolve,until:Date.now()+CACHE_MS};
        return resolve;
      }catch{throw new AppleOidcUnavailableError();}
      finally{loading=null;}
    })();
    return loading;
  }
  function matched(a){
    return a?.provider==='APPLE'&&a.profileId===profileId&&a.clientId===clientId&&a.redirectUri===redirectUri;
  }
  async function begin(input){
    const a=await attempts.begin({profileId,clientBinding:input?.clientBinding,clientIp:input?.clientIp});
    if(!matched(a)||!safeString(a.state,43)||!safeString(a.nonce,43)||a.pkce!==null)throw new AppleOidcUnavailableError();
    const url=new URL(AUTH);
    url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:'email',state:a.state,nonce:a.nonce,response_mode:'form_post'}).toString();
    return Object.freeze({authorizationUrl:url.href,expiresAt:a.expiresAt});
  }
  async function complete(input){
    if(!safeString(input?.code,4096))throw new AppleOidcRejectedError();
    const a=await attempts.consume({profileId,state:input?.state,clientBinding:input?.clientBinding,clientIp:input?.clientIp});
    if(!matched(a)||!safeString(a.expectedNonce,43)||a.codeVerifier!==null)throw new AppleOidcUnavailableError();
    const clientSecret=await signClientSecret();
    const data=await jsonRequest(fetcher,TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
      body:new URLSearchParams({grant_type:'authorization_code',code:input.code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri}).toString()});
    if(!safeString(data.id_token,16384)||!safeString(data.access_token,8192)||typeof data.token_type!=='string'||data.token_type.toLowerCase()!=='bearer')throw new AppleOidcRejectedError();
    const resolve=await keyset();
    let payload;
    try{
      const {jwtVerify}=await import('jose');
      const verified=await jwtVerify(data.id_token,header=>{
        if(header.alg!=='RS256'||!safeString(header.kid,128)||Object.keys(header).some(k=>!['alg','kid','typ'].includes(k))||(header.typ!==undefined&&header.typ!=='JWT'))throw new AppleOidcRejectedError();
        return resolve(header);
      },{algorithms:['RS256'],issuer:ISSUERS,audience:clientId,requiredClaims:['iss','aud','sub','iat','exp','nonce'],clockTolerance:30,maxTokenAge:600});
      payload=verified.payload;
      const now=Math.floor(Date.now()/1000);
      const expectedHash=createHash('sha256').update(data.access_token,'ascii').digest().subarray(0,16).toString('base64url');
      if(payload.aud!==clientId||(payload.azp!==undefined&&payload.azp!==clientId)||!safeString(payload.sub,255)||
        !same(payload.nonce,a.expectedNonce)||(payload.at_hash!==undefined&&!same(payload.at_hash,expectedHash))||
        !Number.isSafeInteger(payload.iat)||!Number.isSafeInteger(payload.exp)||payload.iat>now+30||payload.exp<=now||payload.exp<=payload.iat)
        throw new AppleOidcRejectedError();
    }catch{throw new AppleOidcRejectedError();}
    // Ignore email, email_verified, is_private_email and untrusted callback user data.
    // Private Relay addresses are not account identifiers. No provider tokens returned.
    return Object.freeze({provider:'APPLE',subject:payload.sub});
  }
  return Object.freeze({begin,complete});
}
module.exports={createAppleOidcService,AppleOidcRejectedError,AppleOidcUnavailableError};

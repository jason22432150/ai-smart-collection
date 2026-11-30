'use strict';
// Trusted backend-only Google authorization-code exchange. No account mutation.
const {createHash,timingSafeEqual}=require('node:crypto');
const {normalizeEmail}=require('./auth-email-password.cjs');
const AUTH='https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN='https://oauth2.googleapis.com/token';
const KEYS='https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS=['https://accounts.google.com','accounts.google.com'];
const MAX_BODY=65536, TIMEOUT=5000, CACHE_MS=300000;
class GoogleOidcRejectedError extends Error{
  constructor(){super('google_oidc_rejected');this.name='GoogleOidcRejectedError';}
}
class GoogleOidcUnavailableError extends Error{
  constructor(){super('google_oidc_unavailable');this.name='GoogleOidcUnavailableError';}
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
      if(url===TOKEN&&response.status===400)throw new GoogleOidcRejectedError();
      throw new GoogleOidcUnavailableError();
    }
    if(!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw new GoogleOidcUnavailableError();
    const size=response.headers.get('content-length');
    if(size!==null&&(!/^\d+$/.test(size)||Number(size)>MAX_BODY))throw new GoogleOidcUnavailableError();
    reader=response.body.getReader();let total=0;const chunks=[];
    while(true){
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;if(total>MAX_BODY)throw new GoogleOidcUnavailableError();
      chunks.push(Buffer.from(value));
    }
    const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new GoogleOidcUnavailableError();
    return parsed;
  }catch(e){
    if(reader){try{await reader.cancel();}catch{}}
    else if(response?.body&&!response.bodyUsed){try{await response.body.cancel();}catch{}}
    if(e instanceof GoogleOidcRejectedError)throw e;
    throw new GoogleOidcUnavailableError();
  }finally{if(reader)reader.releaseLock();}
}
function createGoogleOidcService({attempts,profileId,clientId,clientSecret,redirectUri,purpose='LOGIN',relay=false,fetcher=globalThis.fetch}={}){
  if(!['LOGIN','LINK_GOOGLE','LINK_EMAIL','UNLINK_EMAIL'].includes(purpose)||!attempts||typeof attempts.begin!=='function'||typeof attempts.consume!=='function'||
    typeof profileId!=='string'||!(/^[a-z0-9_-]{1,64}$/).test(profileId)||
    !safeString(clientId,255)||!clientId.endsWith('.apps.googleusercontent.com')||
    !safeString(clientSecret,512)||typeof fetcher!=='function'||typeof redirectUri!=='string'||redirectUri.length>1024)
    throw TypeError('invalid_google_oidc_configuration');
  let uri;try{uri=new URL(redirectUri);}catch{throw TypeError('invalid_google_oidc_configuration');}
  if(uri.protocol!=='https:'||uri.username||uri.password||uri.search||uri.hash||uri.href!==redirectUri)
    throw TypeError('invalid_google_oidc_configuration');
  let cached=null,loading=null,nextFetch=0;
  async function keyset(){
    if(cached&&Date.now()<cached.until)return cached.resolve;
    if(loading)return loading;
    if(Date.now()<nextFetch)throw new GoogleOidcUnavailableError();
    nextFetch=Date.now()+10000;
    loading=(async()=>{
      try{
        const {createLocalJWKSet}=await import('jose');
        const jwks=await jsonRequest(fetcher,KEYS);
        if(!Array.isArray(jwks.keys)||jwks.keys.length<1||jwks.keys.length>16)throw new GoogleOidcUnavailableError();
        const seen=new Set();
        for(const k of jwks.keys){
          if(!k||k.kty!=='RSA'||k.alg!=='RS256'||k.use!=='sig'||!safeString(k.kid,128)||seen.has(k.kid)||
             !safeString(k.n,2048)||!safeString(k.e,16)||!(/^[A-Za-z0-9_-]+$/).test(k.n)||!(/^[A-Za-z0-9_-]+$/).test(k.e)||
             Buffer.from(k.n,'base64url').length<256||Object.hasOwn(k,'d'))throw new GoogleOidcUnavailableError();
          seen.add(k.kid);
        }
        const resolve=createLocalJWKSet(jwks);
        cached={resolve,until:Date.now()+CACHE_MS};
        return resolve;
      }catch{throw new GoogleOidcUnavailableError();}
      finally{loading=null;}
    })();
    return loading;
  }
  function matched(a){
    return a?.provider==='GOOGLE'&&a.purpose===purpose&&a.profileId===profileId&&a.clientId===clientId&&a.redirectUri===redirectUri;
  }
  async function begin(input){
    const a=await attempts.begin({profileId,purpose,clientBinding:input?.clientBinding,clientIp:input?.clientIp});
    if(!matched(a)||!safeString(a.state,43)||!safeString(a.nonce,43)||a.pkce?.method!=='S256'||!safeString(a.pkce.challenge,43))throw new GoogleOidcUnavailableError();
    const url=new URL(AUTH);
    url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:'openid email',state:a.state,nonce:a.nonce,code_challenge:a.pkce.challenge,code_challenge_method:'S256',access_type:'online'}).toString();
    if(purpose!=='LOGIN')url.searchParams.set('prompt','select_account');
    return Object.freeze({authorizationUrl:url.href,expiresAt:a.expiresAt});
  }
  async function complete(input){
    if(relay?input?.code!==undefined:!safeString(input?.code,4096))throw new GoogleOidcRejectedError();
    const a=await attempts.consume({profileId,purpose,state:input?.state,clientBinding:input?.clientBinding,clientIp:input?.clientIp});
    if(!matched(a)||!safeString(a.expectedNonce,43)||!safeString(a.codeVerifier,43))throw new GoogleOidcUnavailableError();
    const code=relay?a.code:input.code;
    if(!safeString(code,4096))throw new GoogleOidcRejectedError();
    const data=await jsonRequest(fetcher,TOKEN,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
      body:new URLSearchParams({grant_type:'authorization_code',code,client_id:clientId,client_secret:clientSecret,redirect_uri:redirectUri,code_verifier:a.codeVerifier}).toString()});
    if(!safeString(data.id_token,16384)||!safeString(data.access_token,8192)||typeof data.token_type!=='string'||data.token_type.toLowerCase()!=='bearer')throw new GoogleOidcRejectedError();
    const resolve=await keyset();
    let payload;
    try{
      const {jwtVerify}=await import('jose');
      const verified=await jwtVerify(data.id_token,header=>{
        if(header.alg!=='RS256'||!safeString(header.kid,128)||Object.keys(header).some(k=>!['alg','kid','typ'].includes(k))||(header.typ!==undefined&&header.typ!=='JWT'))throw new GoogleOidcRejectedError();
        return resolve(header);
      },{algorithms:['RS256'],issuer:ISSUERS,audience:clientId,requiredClaims:['iss','aud','sub','iat','exp','nonce','at_hash'],clockTolerance:30,maxTokenAge:600});
      payload=verified.payload;
      const now=Math.floor(Date.now()/1000);
      const expectedHash=createHash('sha256').update(data.access_token,'ascii').digest().subarray(0,16).toString('base64url');
      if(payload.aud!==clientId||(payload.azp!==undefined&&payload.azp!==clientId)||!safeString(payload.sub,255)||
        !same(payload.nonce,a.expectedNonce)||!same(payload.at_hash,expectedHash)||
        !Number.isSafeInteger(payload.iat)||!Number.isSafeInteger(payload.exp)||payload.iat>now+30||payload.exp<=now||payload.exp<=payload.iat)
        throw new GoogleOidcRejectedError();
    }catch{throw new GoogleOidcRejectedError();}
    // Subject remains the account key. Only an authoritative, signed email
    // is suitable for initial admission. No alias/dot/plus canonicalization.
    let verifiedEmail=null;
    if(payload.email_verified===true){
      try{
        const email=normalizeEmail(payload.email);
        const domain=email.split('@')[1];
        if(domain==='gmail.com'||(typeof payload.hd==='string'&&payload.hd.toLowerCase()===domain))verifiedEmail=email;
      }catch{}
    }
    return Object.freeze({provider:'GOOGLE',subject:payload.sub,verifiedEmail});
  }
  return Object.freeze({purpose,begin,complete});
}
module.exports={createGoogleOidcService,GoogleOidcRejectedError,GoogleOidcUnavailableError};

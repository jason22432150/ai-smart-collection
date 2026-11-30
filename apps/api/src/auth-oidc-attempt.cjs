'use strict';
// Purpose-separated OIDC state machine; no provider HTTP or identity mutation.
const {randomBytes,createHash,createHmac,createCipheriv,createDecipheriv}=require('node:crypto');
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const PROFILE=/^[a-z0-9_-]{1,64}$/;
const TTL_SECONDS=300,MAX_PENDING=10000;
class OidcAttemptRejectedError extends Error{
  constructor(){super('oidc_attempt_rejected');this.name='OidcAttemptRejectedError';}
}
class OidcAttemptUnavailableError extends Error{
  constructor(){super('oidc_attempt_unavailable');this.name='OidcAttemptUnavailableError';}
}
class OidcAttemptPendingError extends Error{constructor(){super('oidc_attempt_pending');this.name='OidcAttemptPendingError';}}
const validCode=v=>typeof v==='string'&&v.length>=1&&v.length<=4096&&/^[\x21-\x7e]+$/.test(v);
const validToken=value=>typeof value==='string'&&TOKEN.test(value)&&Buffer.from(value,'base64url').length===32&&Buffer.from(value,'base64url').toString('base64url')===value;
const digest=value=>createHash('sha256').update(value,'utf8').digest('hex');
function configError(){return TypeError('invalid_oidc_attempt_configuration');}
function createOidcAttemptService({pool,limiter,secret,profiles}={}){
  if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||!limiter||typeof limiter.check!=='function'||
     !Buffer.isBuffer(secret)||secret.length!==32||!Array.isArray(profiles)||profiles.length<1||profiles.length>16)throw configError();
  const key=Buffer.from(secret),configured=new Map();
  for(const item of profiles){
    if(!item||typeof item.id!=='string'||!PROFILE.test(item.id)||configured.has(item.id)||
       (item.relay!==undefined&&typeof item.relay!=='boolean')||item.provider!=='GOOGLE'||!['LOGIN','LINK_GOOGLE','LINK_EMAIL','UNLINK_EMAIL'].includes(item.purpose??'LOGIN')||typeof item.clientId!=='string'||item.clientId.length<1||item.clientId.length>255||
       !/^[A-Za-z0-9._-]+$/.test(item.clientId)||typeof item.redirectUri!=='string'||item.redirectUri.length>1024)throw configError();
    let uri;try{uri=new URL(item.redirectUri);}catch{throw configError();}
    // Initial backend callback profile only. Native custom-scheme flows are separate.
    if(uri.protocol!=='https:'||uri.username||uri.password||uri.hash||uri.search||uri.href!==item.redirectUri)throw configError();
    const p=Object.freeze({id:item.id,provider:item.provider,clientId:item.clientId,redirectUri:item.redirectUri,purpose:item.purpose??'LOGIN',...(item.relay===true?{relay:true}:{})});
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
  const cipherKey=p=>createHmac('sha256',key).update('oidc-callback-key:v1:'+p.configHash).digest();
  const aad=(p,state)=>Buffer.from('oidc-callback:v1:'+p.configHash+':'+digest(state),'ascii');
  function seal(p,state,code){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',cipherKey(p),iv);
    cipher.setAAD(aad(p,state));
    const body=Buffer.concat([cipher.update(code,'ascii'),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),body]);
  }
  function open(p,state,data){
    const decipher=createDecipheriv('aes-256-gcm',cipherKey(p),data.subarray(0,12));
    decipher.setAAD(aad(p,state));decipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('ascii');
  }
  async function capture(input){
    const p=profile(input),state=input?.state,code=input?.code,cancelled=input?.cancelled===true;
    await admit('oidcCallback',input,validToken(state)?digest(state):'invalid-state');
    if(!p?.relay||!validToken(state)||(cancelled?code!==undefined:!validCode(code)))throw new OidcAttemptRejectedError();
    let result;
    try{
      result=await pool.query("UPDATE auth_oidc_attempts SET callback_outcome=$1,callback_ciphertext=$2 WHERE state_hash=$3 AND provider=$4 AND profile_id=$5 AND config_hash=$6 AND expires_at>clock_timestamp() AND callback_outcome IS NULL RETURNING state_hash",
       [cancelled?'CANCELLED':'CODE',cancelled?null:seal(p,state,code),digest(state),p.provider,p.id,p.configHash]);
    }catch{throw new OidcAttemptUnavailableError();}
    if(result.rowCount!==1)throw new OidcAttemptRejectedError();
    return Object.freeze({accepted:true});
  }
  async function consumeRelay(p,state,binding){
    let c,row;
    try{
      c=await pool.connect();await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='1s'");await c.query("SET LOCAL statement_timeout='5s'");
      const args=[digest(state),bindingHash(p,binding),p.provider,p.id,p.configHash];
      const found=await c.query("SELECT callback_outcome,callback_ciphertext FROM auth_oidc_attempts WHERE state_hash=$1 AND binding_hash=$2 AND provider=$3 AND profile_id=$4 AND config_hash=$5 AND expires_at>clock_timestamp() FOR UPDATE",args);
      if(found.rowCount!==1)throw new OidcAttemptRejectedError();
      row=found.rows[0];
      if(row.callback_outcome===null)throw new OidcAttemptPendingError();
      const removed=await c.query("DELETE FROM auth_oidc_attempts WHERE state_hash=$1 AND expires_at>clock_timestamp() RETURNING state_hash",[args[0]]);
      if(removed.rowCount!==1)throw new OidcAttemptRejectedError();
      await c.query('COMMIT');
    }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof OidcAttemptRejectedError||e instanceof OidcAttemptPendingError)throw e;throw new OidcAttemptUnavailableError();}
    finally{if(c)c.release();}
    if(row.callback_outcome!=='CODE')throw new OidcAttemptRejectedError();
    try{const code=open(p,state,row.callback_ciphertext);if(!validCode(code))throw Error();return code;}catch{throw new OidcAttemptRejectedError();}
  }
  async function consume(input){
    const p=profile(input),state=input?.state,binding=input?.clientBinding;
    await admit('oidcConsume',input,validToken(state)?digest(state):'invalid-state');
    if(!p||!validToken(state)||!validToken(binding))throw new OidcAttemptRejectedError();
    if(p.relay){const code=await consumeRelay(p,state,binding);return Object.freeze({provider:p.provider,purpose:p.purpose,profileId:p.id,clientId:p.clientId,redirectUri:p.redirectUri,expectedNonce:derive('nonce',p,state),codeVerifier:derive('pkce',p,state),code});}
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
  return Object.freeze({begin,consume,capture});
}
module.exports={createOidcAttemptService,OidcAttemptRejectedError,OidcAttemptUnavailableError,OidcAttemptPendingError};

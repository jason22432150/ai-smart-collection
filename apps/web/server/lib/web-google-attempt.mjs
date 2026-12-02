import {configuredOrigin,isOpaqueHandle,newHandle,WebAuthError} from './web-auth-policy.mjs';
import {timingSafeEqual} from 'node:crypto';
export const GOOGLE_WEB_CALLBACK='/api/web/google/callback';
export const GOOGLE_WEB_ATTEMPT_COOKIE='__Host-smart_collection_google';
export const GOOGLE_LINK_CALLBACK='/api/web/security/link-google/callback';
export const GOOGLE_LINK_ATTEMPT_COOKIE='__Host-smart_collection_google_link';
export const EMAIL_LINK_CALLBACK='/api/web/security/link-email/callback';
export const EMAIL_LINK_ATTEMPT_COOKIE='__Host-smart_collection_email_link';
export const EMAIL_UNLINK_CALLBACK='/api/web/security/unlink-email/callback';
export const EMAIL_UNLINK_ATTEMPT_COOKIE='__Host-smart_collection_email_unlink';
const TTL=300000;
function profile(purpose){
 if(purpose==='LOGIN')return {cookie:GOOGLE_WEB_ATTEMPT_COOKIE,callback:GOOGLE_WEB_CALLBACK};
 if(purpose==='LINK_GOOGLE')return {cookie:GOOGLE_LINK_ATTEMPT_COOKIE,callback:GOOGLE_LINK_CALLBACK};
 if(purpose==='LINK_EMAIL')return {cookie:EMAIL_LINK_ATTEMPT_COOKIE,callback:EMAIL_LINK_CALLBACK};
 if(purpose==='UNLINK_EMAIL')return {cookie:EMAIL_UNLINK_ATTEMPT_COOKIE,callback:EMAIL_UNLINK_CALLBACK};
 throw new WebAuthError(503);
}
function validActor(v){
 return v&&typeof v.sessionKey==='string'&&/^[a-f0-9]{64}$/.test(v.sessionKey)&&[v.sessionId,v.userId].every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id));
}
function sameActor(a,b){return validActor(a)&&validActor(b)&&a.sessionKey===b.sessionKey&&a.sessionId===b.sessionId&&a.userId===b.userId;}
export function webGoogleRedirect(origin){return configuredOrigin(origin)+GOOGLE_WEB_CALLBACK;}
export function validateGoogleAuthorization(value,{publicOrigin,clientId,purpose='LOGIN'}){
 const {callback}=profile(purpose);
 let u;try{u=new URL(value);}catch{throw new WebAuthError(503);}
 const p=u.searchParams,keys=['client_id','redirect_uri','response_type','scope','state','nonce','code_challenge','code_challenge_method','access_type'];
 if(purpose!=='LOGIN')keys.push('prompt');
 if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.username||u.password||u.hash||[...p.keys()].length!==keys.length||keys.some(k=>p.getAll(k).length!==1)||typeof clientId!=='string'||!clientId.endsWith('.apps.googleusercontent.com')||p.get('client_id')!==clientId||p.get('redirect_uri')!==configuredOrigin(publicOrigin)+callback||(purpose!=='LOGIN'&&p.get('prompt')!=='select_account')||p.get('response_type')!=='code'||p.get('scope')!=='openid email'||p.get('access_type')!=='online'||p.get('code_challenge_method')!=='S256'||!['state','nonce','code_challenge'].every(k=>isOpaqueHandle(p.get(k))))throw new WebAuthError(503);
 return {url:u.href,state:p.get('state')};
}
export function createGoogleWebAttempts({now=Date.now,maxAttempts=100,purpose='LOGIN'}={}){
 const {cookie}=profile(purpose);
 if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>1000)throw new WebAuthError(503);
 const attempts=new Map();
 function prune(){for(const [key,v] of attempts)if(v.expiresAt<=now())attempts.delete(key);}
 return Object.freeze({
  issue({state,clientBinding,invitationToken,expiresAt,actor,grant,email}){
   prune();
   if(!isOpaqueHandle(state)||!isOpaqueHandle(clientBinding)||(invitationToken!==undefined&&!isOpaqueHandle(invitationToken))||!Number.isSafeInteger(expiresAt)||expiresAt<=now()||attempts.size>=maxAttempts)throw new WebAuthError(503);
   if(purpose==='LOGIN'){
    if(actor!==undefined||grant!==undefined||email!==undefined)throw new WebAuthError(503);
   }else if(!validActor(actor)||invitationToken!==undefined||(purpose==='LINK_GOOGLE'?(!isOpaqueHandle(grant)||email!==undefined):purpose==='LINK_EMAIL'?(grant!==undefined||typeof email!=='string'||email.length<3||email.length>254):(grant!==undefined||email!==undefined)))throw new WebAuthError(503);
   const handle=newHandle(),expiry=Math.min(expiresAt,now()+TTL);
   attempts.set(handle,{state,clientBinding,invitationToken,expiresAt:expiry,...(purpose==='LOGIN'?{}:{actor:Object.freeze({...actor}),...(purpose==='LINK_GOOGLE'?{grant}:purpose==='LINK_EMAIL'?{email}:{})})});
   return {handle,cookie:cookie+'='+handle+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+Math.max(1,Math.floor((expiry-now())/1000))};
  },
  discard(handle){if(isOpaqueHandle(handle))attempts.delete(handle);},
  capture(handle,state,code){
   prune();
   if(!isOpaqueHandle(handle)||!isOpaqueHandle(state)||(code!==null&&!validCode(code)))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||Object.hasOwn(v,'code')||!timingSafeEqual(Buffer.from(v.state),Buffer.from(state)))throw new WebAuthError(401);
   v.code=code;
  },
  redeem(handle,actor){
   prune();
   if(!isOpaqueHandle(handle))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||!Object.hasOwn(v,'code'))throw new WebAuthError(401);
   if(purpose!=='LOGIN'&&!sameActor(v.actor,actor))throw new WebAuthError(409);
   attempts.delete(handle);
   return Object.freeze({...v});
  },
  consume(handle,state){
   if(purpose!=='LOGIN')throw new WebAuthError(403);
   prune();
   if(!isOpaqueHandle(handle)||!isOpaqueHandle(state))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||!timingSafeEqual(Buffer.from(v.state),Buffer.from(state)))throw new WebAuthError(401);
   attempts.delete(handle);return Object.freeze({...v});
  }
 });
}
export function clearGoogleWebAttempt(purpose='LOGIN'){return profile(purpose).cookie+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';}

const validCode=code=>typeof code==='string'&&code.length>0&&code.length<=4096&&/^[\x21-\x7e]+$/.test(code);
export function readGoogleAttempt(headers,purpose='LOGIN'){
 const cookie=profile(purpose).cookie;
 const raw=headers.get('cookie');
 if(raw===null)return null;
 if(raw.length>8192)throw new WebAuthError(400);
 const found=raw.split(';').map(v=>v.trim()).filter(v=>v.split('=',1)[0].trim()===cookie);
 if(found.length===0)return null;
 if(found.length!==1||!found[0].startsWith(cookie+'='))throw new WebAuthError(400);
 const handle=found[0].slice(cookie.length+1);
 if(!isOpaqueHandle(handle))throw new WebAuthError(400);
 return handle;
}
export function parseGoogleCallback(raw,purpose='LOGIN'){
 const {callback}=profile(purpose);
 if(typeof raw!=='string'||raw.length>8192||!raw.startsWith(callback+'?')||raw.includes('#'))throw new WebAuthError(400);
 const encoded=raw.slice(callback.length+1);
 try{decodeURIComponent(encoded.replace(/\+/g,' '));}catch{throw new WebAuthError(400);}
 const query=new URLSearchParams(encoded);
 const allowed=['state','code','error','error_description','scope','authuser','prompt','hd','iss'];
 for(const [k,v] of query)if(!allowed.includes(k)||query.getAll(k).length!==1||v.length>4096)throw new WebAuthError(400);
 const state=query.get('state'),code=query.get('code'),error=query.get('error');
 if(!isOpaqueHandle(state)||(code===null)===(error===null)||(code!==null&&!validCode(code))||(error!==null&&(!error||error.length>128)))throw new WebAuthError(400);
 if(query.has('iss')&&query.get('iss')!=='https://accounts.google.com')throw new WebAuthError(400);
 return {state,code};
}

import {configuredOrigin,isOpaqueHandle,newHandle,WebAuthError} from './web-auth-policy.mjs';
import {timingSafeEqual} from 'node:crypto';
export const GOOGLE_WEB_CALLBACK='/api/web/google/callback';
export const GOOGLE_WEB_ATTEMPT_COOKIE='__Host-smart_collection_google';
const TTL=300000;
export function webGoogleRedirect(origin){return configuredOrigin(origin)+GOOGLE_WEB_CALLBACK;}
export function validateGoogleAuthorization(value,{publicOrigin,clientId}){
 let u;try{u=new URL(value);}catch{throw new WebAuthError(503);}
 const p=u.searchParams,keys=['client_id','redirect_uri','response_type','scope','state','nonce','code_challenge','code_challenge_method','access_type'];
 if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.username||u.password||u.hash||[...p.keys()].length!==keys.length||keys.some(k=>p.getAll(k).length!==1)||typeof clientId!=='string'||!clientId.endsWith('.apps.googleusercontent.com')||p.get('client_id')!==clientId||p.get('redirect_uri')!==webGoogleRedirect(publicOrigin)||p.get('response_type')!=='code'||p.get('scope')!=='openid email'||p.get('access_type')!=='online'||p.get('code_challenge_method')!=='S256'||!['state','nonce','code_challenge'].every(k=>isOpaqueHandle(p.get(k))))throw new WebAuthError(503);
 return {url:u.href,state:p.get('state')};
}
export function createGoogleWebAttempts({now=Date.now,maxAttempts=100}={}){
 if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>1000)throw new WebAuthError(503);
 const attempts=new Map();
 function prune(){for(const [key,v] of attempts)if(v.expiresAt<=now())attempts.delete(key);}
 return Object.freeze({
  issue({state,clientBinding,invitationToken,expiresAt}){
   prune();
   if(!isOpaqueHandle(state)||!isOpaqueHandle(clientBinding)||(invitationToken!==undefined&&!isOpaqueHandle(invitationToken))||!Number.isSafeInteger(expiresAt)||expiresAt<=now()||attempts.size>=maxAttempts)throw new WebAuthError(503);
   const handle=newHandle(),expiry=Math.min(expiresAt,now()+TTL);
   attempts.set(handle,{state,clientBinding,invitationToken,expiresAt:expiry});
   return {handle,cookie:GOOGLE_WEB_ATTEMPT_COOKIE+'='+handle+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+Math.max(1,Math.floor((expiry-now())/1000))};
  },
  discard(handle){if(isOpaqueHandle(handle))attempts.delete(handle);},
  capture(handle,state,code){
   prune();
   if(!isOpaqueHandle(handle)||!isOpaqueHandle(state)||(code!==null&&!validCode(code)))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||Object.hasOwn(v,'code')||!timingSafeEqual(Buffer.from(v.state),Buffer.from(state)))throw new WebAuthError(401);
   v.code=code;
  },
  redeem(handle){
   prune();
   if(!isOpaqueHandle(handle))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||!Object.hasOwn(v,'code'))throw new WebAuthError(401);
   attempts.delete(handle);
   return Object.freeze({...v});
  },
  consume(handle,state){
   prune();
   if(!isOpaqueHandle(handle)||!isOpaqueHandle(state))throw new WebAuthError(401);
   const v=attempts.get(handle);
   if(!v||!timingSafeEqual(Buffer.from(v.state),Buffer.from(state)))throw new WebAuthError(401);
   attempts.delete(handle);return Object.freeze({...v});
  }
 });
}
export function clearGoogleWebAttempt(){return GOOGLE_WEB_ATTEMPT_COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';}

const validCode=code=>typeof code==='string'&&code.length>0&&code.length<=4096&&/^[\x21-\x7e]+$/.test(code);
export function readGoogleAttempt(headers){
 const raw=headers.get('cookie');
 if(raw===null)return null;
 if(raw.length>8192)throw new WebAuthError(400);
 const found=raw.split(';').map(v=>v.trim()).filter(v=>v.split('=',1)[0].trim()===GOOGLE_WEB_ATTEMPT_COOKIE);
 if(found.length===0)return null;
 if(found.length!==1||!found[0].startsWith(GOOGLE_WEB_ATTEMPT_COOKIE+'='))throw new WebAuthError(400);
 const handle=found[0].slice(GOOGLE_WEB_ATTEMPT_COOKIE.length+1);
 if(!isOpaqueHandle(handle))throw new WebAuthError(400);
 return handle;
}
export function parseGoogleCallback(raw){
 if(typeof raw!=='string'||raw.length>8192||!raw.startsWith(GOOGLE_WEB_CALLBACK+'?')||raw.includes('#'))throw new WebAuthError(400);
 const query=new URLSearchParams(raw.slice(GOOGLE_WEB_CALLBACK.length+1));
 const allowed=['state','code','error','error_description','scope','authuser','prompt','hd','iss'];
 for(const [k,v] of query)if(!allowed.includes(k)||query.getAll(k).length!==1||v.length>4096)throw new WebAuthError(400);
 const state=query.get('state'),code=query.get('code'),error=query.get('error');
 if(!isOpaqueHandle(state)||(code===null)===(error===null)||(code!==null&&!validCode(code))||(error!==null&&(!error||error.length>128)))throw new WebAuthError(400);
 if(query.has('iss')&&query.get('iss')!=='https://accounts.google.com')throw new WebAuthError(400);
 return {state,code};
}

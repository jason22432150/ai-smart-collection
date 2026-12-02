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

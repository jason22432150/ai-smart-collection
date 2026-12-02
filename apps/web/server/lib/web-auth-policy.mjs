import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

export const COOKIE_NAME='__Host-smart_collection';
export const WEB_SESSION_MAX_SECONDS=86400;
const HANDLE=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export class WebAuthError extends Error {
 constructor(status){super(status===401?'signed_out':status===503?'unavailable':'request_rejected');this.name='WebAuthError';this.status=status;}
}
export function isOpaqueHandle(value){return typeof value==='string'&&HANDLE.test(value);}
export function newHandle(){return randomBytes(32).toString('base64url');}
export function handleKey(handle){
 if(!isOpaqueHandle(handle))throw new WebAuthError(401);
 return createHash('sha256').update(handle).digest('hex');
}
export function configuredOrigin(value){
 let parsed;try{parsed=new URL(value);}catch{throw new WebAuthError(503);}
 if(parsed.protocol!=='https:'||parsed.origin!==value||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash)throw new WebAuthError(503);
 return parsed.origin;
}
/** Configure once, not from request Host or forwarded headers. */
export function createWebRequestPolicy(publicOrigin){
 const origin=configuredOrigin(publicOrigin);
 const csrfKey=randomBytes(32);
 function csrfFor(handle){
  if(!isOpaqueHandle(handle))throw new WebAuthError(401);
  return createHmac('sha256',csrfKey).update('smart-collection:web-csrf:v1:').update(handle).digest('base64url');
 }
 function readHandle(headers){
  const raw=headers.get('cookie');
  if(raw===null)return null;
  if(raw.length>8192)throw new WebAuthError(401);
  const matches=raw.split(';').map(v=>v.trim()).filter(v=>v.split('=',1)[0].trim()===COOKIE_NAME);
  if(matches.length===0)return null;
  if(matches.length!==1||!matches[0].startsWith(COOKIE_NAME+'='))throw new WebAuthError(401);
  const handle=matches[0].slice(COOKIE_NAME.length+1);
  if(!isOpaqueHandle(handle))throw new WebAuthError(401);
  return handle;
 }
 function verify(method,headers,{authenticated=false,handle=null}={}){
  // Only explicitly supported browser API calls. No CORS, no HTML form POST.
  if(method!=='GET'&&method!=='POST')throw new WebAuthError(403);
  if(headers.get('x-smart-collection-web')!=='1'||headers.has('authorization'))throw new WebAuthError(403);
  const suppliedOrigin=headers.get('origin'),site=headers.get('sec-fetch-site');
  if((suppliedOrigin!==null&&suppliedOrigin!==origin)||(site!==null&&site!=='same-origin'))throw new WebAuthError(403);
  if(authenticated&&(!isOpaqueHandle(handle)||readHandle(headers)!==handle))throw new WebAuthError(401);
  if(method==='POST'){
   if(suppliedOrigin!==origin||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('content-type')??''))throw new WebAuthError(403);
   if(authenticated){
    const supplied=headers.get('x-csrf-token');
    if(!isOpaqueHandle(supplied)||!timingSafeEqual(Buffer.from(supplied),Buffer.from(csrfFor(handle))))throw new WebAuthError(403);
   }
  }
 }
 return Object.freeze({origin,readHandle,verify,csrfFor});
}
export function sessionCookie(handle,maxAge){
 if(!isOpaqueHandle(handle)||!Number.isSafeInteger(maxAge)||maxAge<1||maxAge>WEB_SESSION_MAX_SECONDS)throw new WebAuthError(503);
 return COOKIE_NAME+'='+handle+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+maxAge;
}
export function clearSessionCookie(){
 return COOKIE_NAME+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
}
export const privateResponseHeaders=Object.freeze({'Cache-Control':'no-store','Pragma':'no-cache','Vary':'Cookie','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});

import {createWebRequestPolicy,sessionCookie,clearSessionCookie,privateResponseHeaders,WebAuthError} from './web-auth-policy.mjs';
import {createWebSessionVault} from './web-session-vault.mjs';
import {createWebUpstream} from './web-upstream.mjs';

function fields(body,allowed){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw new WebAuthError(400);
}
/** Framework-independent handlers. Route adapter must enforce request size and exact methods. */
export function createWebAuthService({publicOrigin,apiOrigin,http=fetch,now=Date.now,maxSessions=100,timeoutMs=15000}){
 const policy=createWebRequestPolicy(publicOrigin),vault=createWebSessionVault({now,maxSessions}),upstream=createWebUpstream({apiOrigin,http,now,timeoutMs});
 function response(status,body,cookie){
  return {status,headers:{...privateResponseHeaders,'Content-Type':'application/json; charset=utf-8',...(cookie?{'Set-Cookie':cookie}:{})},body};
 }
 async function safe(work){
  try{return await work();}
  catch(e){
   const status=e instanceof WebAuthError&&[400,401,403,409,503].includes(e.status)?e.status:503;
   return response(status,{error:status===401?'signed_out':status===409?'session_exists':status===503?'unavailable':'request_rejected'});
  }
 }
 function authorized(method,headers){
  policy.verify(method,headers);
  const handle=policy.readHandle(headers);
  policy.verify(method,headers,{authenticated:true,handle});
  return handle;
 }
 async function current(session){
  const old=session.pair;
  if(Date.parse(old.accessExpiresAt)>now()+30000)return old;
  // Never retry a possibly consumed one-use refresh token.
  try{
   const next=await upstream.refresh(old);
   if(next.userId!==old.userId||next.refreshFamilyId!==old.refreshFamilyId||next.sessionId===old.sessionId||next.refreshToken===old.refreshToken)throw new WebAuthError(503);
   await upstream.me(next);
   session.replace(next);return next;
  }catch(e){session.discard();throw e;}
 }
 async function anonymous(headers,body,allowed){
  policy.verify('POST',headers);fields(body,allowed);
  const previous=policy.readHandle(headers);
  if(previous){
   let exists=false;
   try{await vault.operate(previous,()=>{exists=true;});}
   catch(e){if(!(e instanceof WebAuthError)||e.status!==401)throw e;}
   if(exists)throw new WebAuthError(409);
  }
 }
 return Object.freeze({
  inviteRequest:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['email','invitationToken']);
   await upstream.inviteRequest(body);
   return response(202,{accepted:true});
  }),
  inviteActivate:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['email','invitationToken','verificationToken','username','password']);
   await upstream.inviteActivate(body);
   return response(200,{accepted:true,requiresLogin:true});
  }),
  forgotPassword:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['email']);
   await upstream.forgotPassword(body);
   return response(202,{accepted:true});
  }),
  resetPassword:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['resetToken','password']);
   await upstream.resetPassword(body);
   return response(200,{accepted:true,requiresLogin:true});
  }),
  login:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['email','password']);
   const pair=await upstream.login(body.email,body.password);
   try{
    const profile=await upstream.me(pair),issued=vault.issue(pair);
    return response(200,{profile,csrfToken:policy.csrfFor(issued.handle)},sessionCookie(issued.handle,issued.maxAge));
   }catch(e){
    // Best effort only; do not issue an unconfirmed browser session.
    try{await upstream.logout(pair);}catch{}
    throw e;
   }
  }),
  session:headers=>safe(async()=>{
   const handle=authorized('GET',headers);
   return vault.operate(handle,async session=>{
    const pair=await current(session);
    try{
     const profile=await upstream.me(pair);
     return response(200,{profile,csrfToken:policy.csrfFor(handle)});
    }catch(e){if(e instanceof WebAuthError&&e.status===401)session.discard();throw e;}
   });
  }),
  logout:(headers,body)=>safe(async()=>{
   const handle=authorized('POST',headers);fields(body,[]);
   return vault.operate(handle,async session=>{
    let remoteRevoked=false;
    try{
     // Avoid rotating solely to log out unless the access token has expired.
     const pair=Date.parse(session.pair.accessExpiresAt)>now()?session.pair:await current(session);
     await upstream.logout(pair);remoteRevoked=true;
    }catch{/* Ambiguous remote outcome: always invalidate local handle. */}
    finally{session.discard();}
    return response(200,{signedOut:true,remoteRevoked},clearSessionCookie());
   });
  })
 });
}

import {createWebRequestPolicy,sessionCookie,clearSessionCookie,privateResponseHeaders,WebAuthError,isOpaqueHandle,newHandle,handleKey} from './web-auth-policy.mjs';
import {createWebSessionVault} from './web-session-vault.mjs';
import {createWebUpstream} from './web-upstream.mjs';
import {validatePasswordChange} from './web-device-model.mjs';
import {linkEmailAddress,createMailboxContinuations} from './web-mailbox-continuation.mjs';
import {createGoogleWebAttempts,validateGoogleAuthorization,readGoogleAttempt,parseGoogleCallback,clearGoogleWebAttempt} from './web-google-attempt.mjs';

function fields(body,allowed){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw new WebAuthError(400);
}
/** Framework-independent handlers. Route adapter must enforce request size and exact methods. */
export function createWebAuthService({publicOrigin,apiOrigin,http=fetch,now=Date.now,maxSessions=100,timeoutMs=15000,googleClientId=null,privateTransport=false,manual=false}){
 const policy=createWebRequestPolicy(publicOrigin),vault=createWebSessionVault({now,maxSessions}),upstream=createWebUpstream({apiOrigin,http,now,timeoutMs,privateTransport,manual});
 if(googleClientId!==null&&(typeof googleClientId!=='string'||! /^[A-Za-z0-9._-]{1,230}\.apps\.googleusercontent\.com$/.test(googleClientId)))throw new WebAuthError(503);
 const attempts=createGoogleWebAttempts({now}),linkAttempts=createGoogleWebAttempts({now,purpose:'LINK_GOOGLE'});
 const linkPurpose='LINK_GOOGLE',emailPurpose='LINK_EMAIL',emailAttempts=createGoogleWebAttempts({now,purpose:'LINK_EMAIL'}),mailboxes=createMailboxContinuations({now,max:maxSessions});
 const unlinkPurpose='UNLINK_EMAIL',unlinkAttempts=createGoogleWebAttempts({now,purpose:unlinkPurpose});
 const actorFor=(handle,pair)=>({sessionKey:handleKey(handle),userId:pair.userId,sessionId:pair.sessionId});
 const loginInFlight=new Set();
 async function withLoginAttempt(headers,work){
  const handle=readGoogleAttempt(headers);
  if(handle===null)return work(null);
  if(loginInFlight.has(handle))throw new WebAuthError(409);
  if(loginInFlight.size>=1000)throw new WebAuthError(503);
  loginInFlight.add(handle);
  try{return await work(handle);}finally{loginInFlight.delete(handle);}
 }
 function requireGoogle(){if(!googleClientId)throw new WebAuthError(503);}
 function response(status,body,cookie){
  return {status,headers:{...privateResponseHeaders,'Content-Type':'application/json; charset=utf-8',...(cookie?{'Set-Cookie':cookie}:{})},body};
 }
 async function safe(work){
  try{return await work();}
  catch(e){
   const status=e instanceof WebAuthError&&[400,401,403,404,409,503].includes(e.status)?e.status:503;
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
 async function noExistingSession(headers){
  const previous=policy.readHandle(headers);
  if(previous){
   let exists=false;
   try{await vault.operate(previous,()=>{exists=true;});}
   catch(e){if(!(e instanceof WebAuthError)||e.status!==401)throw e;}
   if(exists)throw new WebAuthError(409);
  }
 }
 async function anonymous(headers,body,allowed){
  policy.verify('POST',headers);fields(body,allowed);
  await noExistingSession(headers);
 }
 async function issue(pair,requireGoogleIdentity=false){
  try{
   const profile=await upstream.me(pair);
   if(requireGoogleIdentity&&!profile.providers.includes('GOOGLE'))throw new WebAuthError(503);
   const issued=vault.issue(pair);
   return {profile,csrfToken:policy.csrfFor(issued.handle),cookie:sessionCookie(issued.handle,issued.maxAge)};
  }catch(e){try{await upstream.logout(pair);}catch{}throw e;}
 }
 // POST even for list: a stale tab's CSRF must not authorize a new cookie.
 async function collection(headers,body,allowed,work){
  const handle=authorized('POST',headers);fields(body,allowed);
  return vault.operate(handle,async session=>{
   const pair=await current(session);
   try{return response(200,await work(pair));}
   catch(e){if(e instanceof WebAuthError&&e.status===401)session.discard();throw e;}
  });
 }
 function callbackResponse(success,link=false){
  return {status:303,headers:{...privateResponseHeaders,Location:link==='unlinkEmail'?(success?'/?unlinkEmail=return':'/?unlinkEmail=failed'):link==='email'?(success?'/?linkEmail=return':'/?linkEmail=failed'):link?(success?'/?linkGoogle=return':'/?linkGoogle=failed'):(success?'/?google=return':'/?google=failed'),'Content-Type':'application/json; charset=utf-8','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"},body:{accepted:success}};
 }
 // Destructive credential operations invalidate the local handle even when
 // the remote outcome is ambiguous. Never retry a password change automatically.
 async function endSessions(headers,body,allowed,work,validate){
  const handle=authorized('POST',headers);fields(body,allowed);
  if(validate)validate(body);
  const previous=readGoogleAttempt(headers);
  return vault.operate(handle,async session=>{
   if(previous)attempts.discard(previous);
   let confirmed=false,status=503;
   try{
    const pair=await current(session);
    await work(pair);confirmed=true;status=200;
   }catch(e){if(e instanceof WebAuthError&&e.status===401)status=401;}
   finally{session.discard();}
   return response(status,{signedOut:true,remoteConfirmed:confirmed,requiresLogin:true},previous?[clearSessionCookie(),clearGoogleWebAttempt()]:clearSessionCookie());
  });
 }
 return Object.freeze({
  unlinkEmailBegin:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,[]);
   const previous=readGoogleAttempt(headers,unlinkPurpose);
   return vault.operate(handle,async session=>{
    const pair=await current(session),clientBinding=newHandle();
    const result=await upstream.unlinkEmailBegin(pair,clientBinding);
    const parsed=validateGoogleAuthorization(result.authorizationUrl,{publicOrigin,clientId:googleClientId,purpose:unlinkPurpose});
    const expiresAt=Math.min(Date.parse(result.expiresAt),Date.parse(pair.accessExpiresAt)-30000);
    if(previous)unlinkAttempts.discard(previous);
    const issued=unlinkAttempts.issue({state:parsed.state,clientBinding,actor:actorFor(handle,pair),expiresAt});
    return response(200,{authorizationUrl:parsed.url},issued.cookie);
   });
  }),
  unlinkEmailCallback:(headers,url)=>{
   try{
    requireGoogle();if(headers.has('authorization'))throw new WebAuthError(403);
    const {state,code}=parseGoogleCallback(url,unlinkPurpose);
    unlinkAttempts.capture(readGoogleAttempt(headers,unlinkPurpose),state,code);
    return callbackResponse(true,'unlinkEmail');
   }catch{return callbackResponse(false,'unlinkEmail');}
  },
  unlinkEmailFinish:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,[]);
   const attemptHandle=readGoogleAttempt(headers,unlinkPurpose);
   return vault.operate(handle,async session=>{
    // Never rotate the exact session bound to the retained Google proof.
    const pair=session.pair,actor=actorFor(handle,pair);
    let pending;
    try{pending=unlinkAttempts.redeem(attemptHandle,actor);}
    catch(e){if(e instanceof WebAuthError&&[401,409].includes(e.status))return response(409,{error:'link_expired'});throw e;}
    const clear=clearGoogleWebAttempt(unlinkPurpose);
    if(pending.code===null)return response(200,{cancelled:true},clear);
    if(Date.parse(pair.accessExpiresAt)<=now()+30000)return response(409,{error:'link_expired'},clear);
    let confirmed=false,status=503;
    try{await upstream.unlinkEmailComplete(pair,pending);confirmed=true;status=200;}
    catch(e){if(e instanceof WebAuthError&&e.status===401)status=401;}
    finally{mailboxes.discard(actor);session.discard();}
    return response(status,{signedOut:true,remoteConfirmed:confirmed,requiresLogin:true},[clearSessionCookie(),clear]);
   });
  }),
  linkEmailBegin:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,['email']);
   const email=linkEmailAddress(body.email),previous=readGoogleAttempt(headers,emailPurpose);
   return vault.operate(handle,async session=>{
    const pair=await current(session),actor=actorFor(handle,pair),clientBinding=newHandle();
    const result=await upstream.linkEmailBegin(pair,email,clientBinding);
    const parsed=validateGoogleAuthorization(result.authorizationUrl,{publicOrigin,clientId:googleClientId,purpose:emailPurpose});
    const expiresAt=Math.min(Date.parse(result.expiresAt),Date.parse(pair.accessExpiresAt)-30000);
    if(previous)emailAttempts.discard(previous);
    mailboxes.discard(actor);
    const issued=emailAttempts.issue({state:parsed.state,clientBinding,email,actor,expiresAt});
    return response(200,{authorizationUrl:parsed.url},issued.cookie);
   });
  }),
  linkEmailCallback:(headers,url)=>{
   try{
    requireGoogle();if(headers.has('authorization'))throw new WebAuthError(403);
    const {state,code}=parseGoogleCallback(url,emailPurpose);
    emailAttempts.capture(readGoogleAttempt(headers,emailPurpose),state,code);
    return callbackResponse(true,'email');
   }catch{return callbackResponse(false,'email');}
  },
  linkEmailRequest:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,[]);
   const attemptHandle=readGoogleAttempt(headers,emailPurpose);
   return vault.operate(handle,async session=>{
    const pair=session.pair,actor=actorFor(handle,pair);
    let pending;
    try{pending=emailAttempts.redeem(attemptHandle,actor);}
    catch(e){if(e instanceof WebAuthError&&[401,409].includes(e.status))return response(409,{error:'link_expired'});throw e;}
    const clear=clearGoogleWebAttempt(emailPurpose);
    if(pending.code===null)return response(200,{cancelled:true},clear);
    if(Date.parse(pair.accessExpiresAt)<=now()+30000)return response(409,{error:'link_expired'},clear);
    mailboxes.discard(actor);
    const expiresAt=Math.min(now()+600000,Date.parse(pair.accessExpiresAt)-30000,Date.parse(pair.expiresAt));
    try{
     await upstream.linkEmailRequest(pair,pending);
     const challengeId=mailboxes.issue(actor,pending.email,expiresAt);
     return response(202,{accepted:true,email:pending.email,challengeId},clear);
    }catch(e){
     const status=e instanceof WebAuthError&&e.status===401?401:503;
     return response(status,{error:'mail_unconfirmed'},clear);
    }
   });
  }),
  linkEmailActivate:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,['email','challengeId','verificationToken','password']);
   const email=linkEmailAddress(body.email);
   if(!isOpaqueHandle(body.challengeId)||!isOpaqueHandle(body.verificationToken)||typeof body.password!=='string'||!body.password.length||body.password.length>512||body.password.includes('\0'))throw new WebAuthError(400);
   return vault.operate(handle,async session=>{
    const pair=session.pair,actor=actorFor(handle,pair);
    try{mailboxes.read(actor,body.challengeId,email);}
    catch(e){if(e instanceof WebAuthError&&e.status===409)return response(409,{error:'link_expired'});throw e;}
    if(Date.parse(pair.accessExpiresAt)<=now()+30000){mailboxes.discard(actor);return response(409,{error:'link_expired'});}
    try{await upstream.linkEmailActivate(pair,{email,verificationToken:body.verificationToken,password:body.password});}
    catch(e){
     // An authoritative rejection can be retried manually only while this exact
     // pair is still confirmed. An ambiguous mutation is never retried.
     if(e instanceof WebAuthError&&e.status===401){
      try{await upstream.me(pair);return response(401,{error:'verification_rejected'});}catch{}
     }
     mailboxes.discard(actor);session.discard();
     return response(503,{signedOut:true,remoteConfirmed:false,requiresLogin:true},clearSessionCookie());
    }
    mailboxes.discard(actor);session.discard();
    return response(200,{signedOut:true,remoteConfirmed:true,requiresLogin:true},clearSessionCookie());
   });
  }),
  linkGoogleBegin:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,['password']);
   if(typeof body.password!=='string'||!body.password.length||body.password.length>512||body.password.includes('\0'))throw new WebAuthError(400);
   const previous=readGoogleAttempt(headers,linkPurpose);
   return vault.operate(handle,async session=>{
    const pair=await current(session);
    const proof=await upstream.linkGoogleReauth(pair,body.password),clientBinding=newHandle();
    const result=await upstream.linkGoogleBegin(pair,proof.grant,clientBinding);
    const parsed=validateGoogleAuthorization(result.authorizationUrl,{publicOrigin,clientId:googleClientId,purpose:linkPurpose});
    const expiresAt=Math.min(proof.expiresAt,Date.parse(result.expiresAt),Date.parse(pair.accessExpiresAt)-30000);
    if(previous)linkAttempts.discard(previous);
    const issued=linkAttempts.issue({state:parsed.state,clientBinding,grant:proof.grant,actor:actorFor(handle,pair),expiresAt});
    return response(200,{authorizationUrl:parsed.url},issued.cookie);
   });
  }),
  linkGoogleCallback:(headers,url)=>{
   try{
    requireGoogle();if(headers.has('authorization'))throw new WebAuthError(403);
    const {state,code}=parseGoogleCallback(url,linkPurpose);
    linkAttempts.capture(readGoogleAttempt(headers,linkPurpose),state,code);
    return callbackResponse(true,true);
   }catch{return callbackResponse(false,true);}
  },
  linkGoogleFinish:(headers,body)=>safe(async()=>{
   requireGoogle();const handle=authorized('POST',headers);fields(body,[]);
   const attemptHandle=readGoogleAttempt(headers,linkPurpose);
   return vault.operate(handle,async session=>{
    // Do not call current(): a refresh must never move the grant to another sid.
    const pair=session.pair;
    let pending;
    try{pending=linkAttempts.redeem(attemptHandle,actorFor(handle,pair));}
    catch(e){
     if(e instanceof WebAuthError&&[401,409].includes(e.status))return response(409,{error:'link_expired'});
     throw e;
    }
    const clear=clearGoogleWebAttempt(linkPurpose);
    if(pending.code===null)return response(200,{cancelled:true},clear);
    if(Date.parse(pair.accessExpiresAt)<=now()+30000)return response(409,{error:'link_expired'},clear);
    let confirmed=false,status=503;
    try{await upstream.linkGoogleComplete(pair,pending);confirmed=true;status=200;}
    catch(e){if(e instanceof WebAuthError&&e.status===401)status=401;}
    finally{session.discard();}
    return response(status,{signedOut:true,remoteConfirmed:confirmed,requiresLogin:true},[clearSessionCookie(),clear]);
   });
  }),
  unlinkGoogle:(headers,body)=>safe(async()=>{
   requireGoogle();
   return endSessions(headers,body,['password'],pair=>upstream.unlinkGoogle(pair,body.password),input=>{
    if(typeof input.password!=='string'||!input.password.length||input.password.length>512||input.password.includes('\0'))throw new WebAuthError(400);
   });
  }),
  listDevices:(headers,body)=>safe(()=>collection(headers,body,['after'],pair=>upstream.listDevices(pair,body.after===undefined?null:body.after))),
  revokeDevice:(headers,body)=>safe(()=>collection(headers,body,['familyId'],pair=>upstream.revokeDevice(pair,body.familyId))),
  logoutAll:(headers,body)=>safe(()=>endSessions(headers,body,[],pair=>upstream.logoutAll(pair))),
  changePassword:(headers,body)=>safe(()=>endSessions(headers,body,['currentPassword','newPassword'],pair=>upstream.changePassword(pair,body),validatePasswordChange)),
  createSourceTask:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','requestId','operation','consent'],pair=>upstream.createSourceTask(pair,body))),
  getSourceTask:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','jobId'],pair=>upstream.getSourceTask(pair,body))),
  listSourceSnapshots:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','after'],pair=>upstream.listSourceSnapshots(pair,body))),
  createSourceAiJob:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','snapshotId','requestId','provider','model','consent','resultConsent'],pair=>upstream.createSourceAiJob(pair,body))),
  getSourceAiJob:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','snapshotId','jobId'],pair=>upstream.getSourceAiJob(pair,body))),
  listSourceAnalyses:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','snapshotId'],pair=>upstream.listSourceAnalyses(pair,body))),
  readSourceSnapshot:(headers,body)=>safe(()=>collection(headers,body,['bookmarkId','snapshotId'],pair=>upstream.readSourceSnapshot(pair,body))),
  listBookmarks:(headers,body)=>safe(()=>collection(headers,body,['after'],pair=>upstream.listBookmarks(pair,body.after===undefined?null:body.after))),
  createBookmark:(headers,body)=>safe(()=>collection(headers,body,['url','intent','clientRequestId'],pair=>upstream.createBookmark(pair,body))),
  googleBegin:(headers,body)=>safe(async()=>{
   requireGoogle();await anonymous(headers,body,['invitationToken']);
   if(body.invitationToken!==undefined&&!isOpaqueHandle(body.invitationToken))throw new WebAuthError(400);
   return withLoginAttempt(headers,async previous=>{
    if(previous)attempts.discard(previous);
    const clientBinding=newHandle(),result=await upstream.googleBegin(clientBinding);
    const parsed=validateGoogleAuthorization(result.authorizationUrl,{publicOrigin,clientId:googleClientId});
    const expiresAt=Date.parse(result.expiresAt);
    const issued=attempts.issue({state:parsed.state,clientBinding,invitationToken:body.invitationToken,expiresAt});
    return response(200,{authorizationUrl:parsed.url},issued.cookie);
   });
  }),
  googleCallback:(headers,url)=>{
   try{
    requireGoogle();
    if(headers.has('authorization'))throw new WebAuthError(403);
    const {state,code}=parseGoogleCallback(url);
    attempts.capture(readGoogleAttempt(headers),state,code);
    return callbackResponse(true);
   }catch{return callbackResponse(false);}
  },
  googleFinish:(headers,body)=>safe(async()=>{
   requireGoogle();
   // Same-origin POST occurs after the callback navigation; Strict cookies
   // are visible here even if omitted on the cross-site callback itself.
   policy.verify('POST',headers);fields(body,[]);
   return withLoginAttempt(headers,async previous=>{
    try{await noExistingSession(headers);}
    catch(e){if(e instanceof WebAuthError&&e.status===409&&previous)attempts.discard(previous);throw e;}
    const pending=attempts.redeem(previous);
    try{
     if(pending.code===null)return response(401,{error:'signed_out'},clearGoogleWebAttempt());
     const pair=await upstream.googleComplete(pending),issued=await issue(pair,true);
     return response(200,{profile:issued.profile,csrfToken:issued.csrfToken},[issued.cookie,clearGoogleWebAttempt()]);
    }catch(e){
     const status=e instanceof WebAuthError&&e.status===401?401:503;
     return response(status,{error:status===401?'signed_out':'unavailable'},clearGoogleWebAttempt());
    }
   });
  }),
  inviteRequest:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,['email','invitationToken']);
   await upstream.inviteRequest(body);
   return response(202,{accepted:true});
  }),
  inviteActivate:(headers,body)=>safe(async()=>{
   await anonymous(headers,body,manual?['email','invitationToken','username','password']:['email','invitationToken','verificationToken','username','password']);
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
   policy.verify('POST',headers);fields(body,['email','password']);
   return withLoginAttempt(headers,async previous=>{
    await noExistingSession(headers);
    // Explicit Email sign-in supersedes the browser's pending Google proof,
    // even if password verification fails. Never redeem the older proof later.
    if(previous)attempts.discard(previous);
    const pair=await upstream.login(body.email,body.password),issued=await issue(pair);
    return response(200,{profile:issued.profile,csrfToken:issued.csrfToken},previous?[issued.cookie,clearGoogleWebAttempt()]:issued.cookie);
   });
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
   const previous=readGoogleAttempt(headers);
   return vault.operate(handle,async session=>{
    if(previous)attempts.discard(previous);
    let remoteRevoked=false;
    try{
     // Avoid rotating solely to log out unless the access token has expired.
     const pair=Date.parse(session.pair.accessExpiresAt)>now()?session.pair:await current(session);
     await upstream.logout(pair);remoteRevoked=true;
    }catch{/* Ambiguous remote outcome: always invalidate local handle. */}
    finally{session.discard();}
    return response(200,{signedOut:true,remoteRevoked},previous?[clearSessionCookie(),clearGoogleWebAttempt()]:clearSessionCookie());
   });
  })
 });
}

import {configuredOrigin,isOpaqueHandle,WebAuthError} from './web-auth-policy.mjs';
import {validatedPair} from './web-session-vault.mjs';
import {BOOKMARK_PAGE_SIZE,validBookmarkId,bookmarkPage,bookmarkInput,bookmarkCreated} from './web-bookmark-model.mjs';

import {DEVICE_PAGE_SIZE,validFamilyId,devicePage,validatePasswordChange} from './web-device-model.mjs';

import {sourceId,captureInput,taskCreated,taskStatus,snapshotPage,snapshotDetail,analysisPage,aiJobInput,aiJobReceipt,PAGE_SIZE} from './web-source-model.mjs';
const MAX_JSON_BYTES=16384;
function object(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw new WebAuthError(503);
 return value;
}
function text(value,max){return typeof value==='string'&&value.length>0&&value.length<=max&&!value.includes('\0');}
async function boundedJson(response,maxBytes=MAX_JSON_BYTES){
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw new WebAuthError(503);
 const length=response.headers.get('content-length');
 if(length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>maxBytes))throw new WebAuthError(503);
 if(!response.body)throw new WebAuthError(503);
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0,raw='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.byteLength;if(size>maxBytes)throw new WebAuthError(503);
   raw+=decoder.decode(value,{stream:true});
  }
  return object(JSON.parse(raw+decoder.decode()));
 }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
/** Server-only fixed upstream. No browser header, request URL or token forwarding. */
export function createWebUpstream({apiOrigin,http=fetch,now=Date.now,timeoutMs=15000,privateTransport=false,manual=false}){
 // Production BFF has one fixed internal bridge destination. No general
 // HTTP downgrade or caller-configured private upstream is supported.
 if(manual&&privateTransport!==true)throw new WebAuthError(503);
 if(privateTransport===true&&apiOrigin!=='http://172.30.239.3:3000')throw new WebAuthError(503);
 const origin=privateTransport===true?apiOrigin:configuredOrigin(apiOrigin);
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new WebAuthError(503);
 async function call(path,body,token,expected=200,maxBytes=MAX_JSON_BYTES,bookmark=false){
  const url=origin+'/api/v1/'+path;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await http(url,{
    method:body===undefined?'GET':'POST',
    headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal
   });
   if(response.redirected||(response.url&&response.url!==url))throw new WebAuthError(503);
   if(response.status===401)throw new WebAuthError(401);
   if(path.startsWith('source/')&&[400,404].includes(response.status))throw new WebAuthError(response.status);
   if(bookmark&&[400,409].includes(response.status))throw new WebAuthError(response.status);
   if(response.status!==expected)throw new WebAuthError(503);
   return await boundedJson(response,maxBytes);
  }catch(e){if(e instanceof WebAuthError)throw e;throw new WebAuthError(503);}
  finally{clearTimeout(timer);}
 }
 async function accepted(path,body,status){
  if((await call(path,body,undefined,status)).accepted!==true)throw new WebAuthError(503);
 }
 return Object.freeze({
  async unlinkEmailBegin(pair,clientBinding){
   if(!isOpaqueHandle(clientBinding))throw new WebAuthError(503);
   return call('auth/web/unlink/email/begin',{clientBinding},pair.accessToken);
  },
  async unlinkEmailComplete(pair,{state,clientBinding,code}){
   if(![state,clientBinding].every(isOpaqueHandle)||!text(code,4096))throw new WebAuthError(503);
   const result=await call('auth/web/unlink/email/complete',{state,clientBinding,code},pair.accessToken);
   if(result.userId!==pair.userId||result.provider!=='EMAIL'||result.requiresLogin!==true)throw new WebAuthError(503);
  },
  async linkEmailBegin(pair,email,clientBinding){
   if(!text(email,254)||!isOpaqueHandle(clientBinding))throw new WebAuthError(400);
   return call('auth/web/link/email/begin',{email,clientBinding},pair.accessToken);
  },
  async linkEmailRequest(pair,{email,state,clientBinding,code}){
   if(!text(email,254)||![state,clientBinding].every(isOpaqueHandle)||!text(code,4096))throw new WebAuthError(503);
   if((await call('auth/web/link/email/request',{email,state,clientBinding,code},pair.accessToken,202)).accepted!==true)throw new WebAuthError(503);
  },
  async linkEmailActivate(pair,{email,verificationToken,password}){
   if(!text(email,254)||!isOpaqueHandle(verificationToken)||!text(password,512))throw new WebAuthError(400);
   const result=await call('auth/web/link/email/activate',{email,verificationToken,password},pair.accessToken);
   if(result.userId!==pair.userId||result.provider!=='EMAIL'||result.requiresLogin!==true)throw new WebAuthError(503);
  },
  async linkGoogleReauth(pair,password){
   if(!text(password,512))throw new WebAuthError(400);
   const result=await call('auth/web/link/google/reauth',{password},pair.accessToken);
   const expiresAt=Date.parse(result.expiresAt);
   if(!isOpaqueHandle(result.grant)||!Number.isSafeInteger(expiresAt)||expiresAt<=now())throw new WebAuthError(503);
   return {grant:result.grant,expiresAt};
  },
  async linkGoogleBegin(pair,grant,clientBinding){
   if(!isOpaqueHandle(grant)||!isOpaqueHandle(clientBinding))throw new WebAuthError(503);
   return call('auth/web/link/google/begin',{grant,clientBinding},pair.accessToken);
  },
  async linkGoogleComplete(pair,{grant,clientBinding,state,code}){
   if(![grant,clientBinding,state].every(isOpaqueHandle)||!text(code,4096))throw new WebAuthError(503);
   const result=await call('auth/web/link/google/complete',{grant,clientBinding,state,code},pair.accessToken);
   if(result.userId!==pair.userId||result.provider!=='GOOGLE'||result.requiresLogin!==true)throw new WebAuthError(503);
  },
  async unlinkGoogle(pair,password){
   if(!text(password,512))throw new WebAuthError(400);
   const result=await call('auth/web/unlink/google',{password},pair.accessToken);
   if(result.userId!==pair.userId||result.provider!=='GOOGLE'||result.requiresLogin!==true)throw new WebAuthError(503);
  },
  async listDevices(pair,after){
   if(after!==null&&!validFamilyId(after))throw new WebAuthError(400);
   const path='auth/sessions?limit='+DEVICE_PAGE_SIZE+(after===null?'':'&after='+encodeURIComponent(after));
   return devicePage(await call(path,undefined,pair.accessToken),after,pair.refreshFamilyId);
  },
  async revokeDevice(pair,familyId){
   if(!validFamilyId(familyId)||familyId===pair.refreshFamilyId)throw new WebAuthError(400);
   if((await call('auth/sessions/revoke',{familyId},pair.accessToken)).accepted!==true)throw new WebAuthError(503);
   return {accepted:true};
  },
  async logoutAll(pair){
   if((await call('auth/logout-all',{},pair.accessToken)).accepted!==true)throw new WebAuthError(503);
  },
  async changePassword(pair,input){
   const body=validatePasswordChange(input);
   const result=await call('auth/password/change',body,pair.accessToken);
   if(result.accepted!==true||result.requiresLogin!==true)throw new WebAuthError(503);
  },
  async createSourceTask(pair,input){
   return taskCreated(await call('source/tasks',captureInput(input),pair.accessToken,202));
  },
  async getSourceTask(pair,input){
   const bookmarkId=sourceId(input.bookmarkId),jobId=sourceId(input.jobId);
   return taskStatus(await call('source/task?'+new URLSearchParams({bookmarkId,jobId}),undefined,pair.accessToken),bookmarkId,jobId);
  },
  async listSourceSnapshots(pair,input){
   const bookmarkId=sourceId(input.bookmarkId),after=input.after===undefined||input.after===null?null:sourceId(input.after);
   const q=new URLSearchParams({bookmarkId,limit:String(PAGE_SIZE)});if(after)q.set('after',after);
   return snapshotPage(await call('source/snapshots?'+q,undefined,pair.accessToken,200,65536),bookmarkId,after,now());
  },
  async createSourceAiJob(pair,input){
   const body=aiJobInput(input);
   return aiJobReceipt(await call('source/analysis-jobs',body,pair.accessToken,202),body,true);
  },
  async getSourceAiJob(pair,input){
   const expected={bookmarkId:sourceId(input.bookmarkId),snapshotId:sourceId(input.snapshotId),jobId:sourceId(input.jobId)};
   return aiJobReceipt(await call('source/analysis-job?'+new URLSearchParams(expected),undefined,pair.accessToken),expected);
  },
  async listSourceAnalyses(pair,input){
   const bookmarkId=sourceId(input.bookmarkId),snapshotId=sourceId(input.snapshotId);
   return analysisPage(await call('source/analyses?'+new URLSearchParams({bookmarkId,snapshotId}),undefined,pair.accessToken,200,1048576),bookmarkId,snapshotId,now());
  },
  async readSourceSnapshot(pair,input){
   const bookmarkId=sourceId(input.bookmarkId),snapshotId=sourceId(input.snapshotId);
   return snapshotDetail(await call('source/snapshot?'+new URLSearchParams({bookmarkId,snapshotId}),undefined,pair.accessToken,200,524288),bookmarkId,snapshotId,now());
  },
  async listBookmarks(pair,after){
   if(after!==null&&!validBookmarkId(after))throw new WebAuthError(400);
   const path='bookmarks?limit='+BOOKMARK_PAGE_SIZE+(after===null?'':'&after='+encodeURIComponent(after));
   return bookmarkPage(await call(path,undefined,pair.accessToken,200,1048576,true),after);
  },
  async createBookmark(pair,input){
   const {canonical,body}=bookmarkInput(input);
   return bookmarkCreated(await call('bookmarks',body,pair.accessToken,201,65536,true),canonical);
  },
  async googleBegin(clientBinding){
   if(!isOpaqueHandle(clientBinding))throw new WebAuthError(400);
   return call('auth/web/google/begin',{clientBinding});
  },
  async googleComplete({state,clientBinding,code,invitationToken}){
   if(!isOpaqueHandle(state)||!isOpaqueHandle(clientBinding)||!text(code,4096)||(invitationToken!==undefined&&!isOpaqueHandle(invitationToken)))throw new WebAuthError(400);
   return validatedPair(await call('auth/web/google/complete',{state,clientBinding,code,...(invitationToken===undefined?{}:{invitationToken})}),now());
  },
  async inviteRequest({email,invitationToken}){
   if(!text(email,254)||!isOpaqueHandle(invitationToken))throw new WebAuthError(400);
   await accepted('auth/invite/email/request',{email,invitationToken},202);
  },
  async inviteActivate({email,invitationToken,verificationToken,username,password}){
   if(!text(email,254)||!isOpaqueHandle(invitationToken)||(manual?verificationToken!==undefined:!isOpaqueHandle(verificationToken))||!text(username,40)||!text(password,512))throw new WebAuthError(400);
   const v=await call('auth/invite/email/activate',{email,invitationToken,verificationToken,username,password});
   if(typeof v.userId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.userId)||!text(v.email,254)||v.requiresVerification!==false)throw new WebAuthError(503);
  },
  async forgotPassword({email}){
   if(!text(email,254))throw new WebAuthError(400);
   await accepted('auth/password/forgot',{email},202);
  },
  async resetPassword({resetToken,password}){
   if(!isOpaqueHandle(resetToken)||!text(password,512))throw new WebAuthError(400);
   await accepted('auth/password/reset',{resetToken,password},200);
  },
  async login(email,password){
   if(!text(email,254)||!text(password,512))throw new WebAuthError(400);
   return validatedPair(await call('auth/login',{email,password,deviceLabel:'Web browser'}),now());
  },
  async refresh(pair){
   if(!isOpaqueHandle(pair?.refreshToken))throw new WebAuthError(503);
   return validatedPair(await call('auth/refresh',{refreshToken:pair.refreshToken}),now());
  },
  async me(pair){
   const v=object((await call('me',undefined,pair.accessToken)).data);
   if(v.userId!==pair.userId||!text(v.username,40)||(v.email!==null&&!text(v.email,254))||!Array.isArray(v.providers)||v.providers.length<1||v.providers.length>2||v.providers.some(x=>x!=='EMAIL'&&x!=='GOOGLE')||new Set(v.providers).size!==v.providers.length)throw new WebAuthError(503);
   return Object.freeze({userId:v.userId,username:v.username,email:v.email,providers:Object.freeze([...v.providers])});
  },
  async logout(pair){
   if((await call('auth/logout',{},pair.accessToken)).accepted!==true)throw new WebAuthError(503);
  }
 });
}

/** Native session foundation, independent of Demo storage and sync. */
import {normalizeSharedUrl} from './share-utils.ts';
export type TokenPair=Readonly<{userId:string;sessionId:string;refreshFamilyId:string;accessToken:string;refreshToken:string;expiresAt:string;accessExpiresAt:string;confirmBy:string}>;
export type Profile=Readonly<{userId:string;username:string;email:string|null;providers:readonly ('EMAIL'|'GOOGLE')[]}>;
export type SessionView=Readonly<{userId:string;sessionId:string;profile:Profile;accessExpiresAt:string}>;
export type DeviceSession=Readonly<{familyId:string;deviceLabel:string|null;createdAt:string;lastRefreshAt:string;expiresAt:string;current:boolean}>;
export type DevicePage=Readonly<{items:readonly DeviceSession[];nextCursor:string|null}>;
export type AccountSessionKey=Readonly<{userId:string;sessionId:string}>;
export type AccountUploadRow=Readonly<{id:string;originalUrl:string;canonicalUrl:string}>;
export type AccountUploadResult=Readonly<{ok:true;remoteId:string}|{ok:false;error:'NETWORK'|'UNAUTHORIZED'|'CONFLICT'|'UNAVAILABLE'}>;
export type RemoteBookmark=Readonly<{id:string;originalUrl:string;canonicalUrl:string;createdAt:string}>;
export type AccountDownloadResult=Readonly<{ok:true;rows:readonly RemoteBookmark[];nextCursor:string|null}|{ok:false;error:'NETWORK'|'UNAUTHORIZED'|'UNAVAILABLE'}>;
export interface CredentialStore {read():Promise<string|null>;write(value:string):Promise<void>;clear():Promise<void>}
type ErrorKind='not_found'|'pending'|'invalid'|'unavailable'|'storage'|'configuration'|'signed_out'|'session_exists';
export class AuthClientError extends Error {
 readonly kind:ErrorKind;
 constructor(kind:ErrorKind){super(kind);this.name='AuthClientError';this.kind=kind;}
}
const fail=(kind:ErrorKind):never=>{throw new AuthClientError(kind);};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const object=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))return fail('unavailable');return v as Record<string,unknown>;};
const date=(v:unknown):v is string=>typeof v==='string'&&v.length<=32&&Number.isFinite(Date.parse(v));
function pair(value:unknown):TokenPair {
 const v=object(value);
 if(!uuid(v.userId)||!uuid(v.sessionId)||!uuid(v.refreshFamilyId)||typeof v.accessToken!=='string'||v.accessToken.length>4096||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v.accessToken)||typeof v.refreshToken!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.refreshToken)||!date(v.expiresAt)||!date(v.accessExpiresAt)||!date(v.confirmBy)||Date.parse(v.confirmBy)>Date.parse(v.expiresAt))return fail('unavailable');
 return Object.freeze({userId:v.userId,sessionId:v.sessionId,refreshFamilyId:v.refreshFamilyId,accessToken:v.accessToken,refreshToken:v.refreshToken,expiresAt:v.expiresAt,accessExpiresAt:v.accessExpiresAt,confirmBy:v.confirmBy});
}
function profile(value:unknown,owner:string):Profile {
 const v=object(object(value).data);
 if(v.userId!==owner||typeof v.username!=='string'||!v.username||v.username.length>40||(v.email!==null&&typeof v.email!=='string')||!Array.isArray(v.providers)||v.providers.length<1||v.providers.length>2||v.providers.some(p=>p!=='EMAIL'&&p!=='GOOGLE')||new Set(v.providers).size!==v.providers.length)return fail('unavailable');
 return Object.freeze({userId:owner,username:v.username,email:v.email as string|null,providers:Object.freeze([...v.providers]) as Profile['providers']});
}
function devicePage(value:unknown,p:TokenPair,after:string|null,limit:number):DevicePage{
 const v=object(value);
 if(!Array.isArray(v.items)||v.items.length>limit||(v.nextCursor!==null&&!uuid(v.nextCursor)))return fail('unavailable');
 const items:DeviceSession[]=[];const seen=new Set<string>();
 for(const raw of v.items){
  const d=object(raw);
  if(!uuid(d.familyId)||seen.has(d.familyId)||d.familyId===after||(d.deviceLabel!==null&&(typeof d.deviceLabel!=='string'||d.deviceLabel.length>128))||!date(d.createdAt)||!date(d.lastRefreshAt)||!date(d.expiresAt)||typeof d.current!=='boolean'||d.current!==(d.familyId===p.refreshFamilyId))return fail('unavailable');
  seen.add(d.familyId);items.push(Object.freeze({familyId:d.familyId,deviceLabel:d.deviceLabel as string|null,createdAt:d.createdAt,lastRefreshAt:d.lastRefreshAt,expiresAt:d.expiresAt,current:d.current}));
 }
 if(v.nextCursor!==null&&(items.length!==limit||v.nextCursor!==items[items.length-1]?.familyId))return fail('unavailable');
 return Object.freeze({items:Object.freeze(items),nextCursor:v.nextCursor as string|null});
}
export type SourceOperation='INITIAL_CAPTURE'|'REFRESH_SOURCE';
export type SourceStatus='AWAITING_POLICY'|'POLICY_REVIEW'|'FETCH_LEASE'|'POLICY_DENIED'|'CANCELLED'|'RETRY_WAIT'|'VALIDATED'|'FAILED'|'CAPTURED';
export type SourceTask=Readonly<{jobId:string;status:SourceStatus;expiresAt:string;operation:SourceOperation;attemptCount?:number}>;
export type SourceVersion=Readonly<{snapshotId:string;captureMethod:string;parserVersion:number;capturedAt:string;retentionUntil:string;coverage:'PARTIAL'|'NONE';contentTrust:'UNTRUSTED_SOURCE';truncated:boolean}>;
export type SourcePage=Readonly<{data:readonly SourceVersion[];nextCursor:string|null}>;
export type SourceArticle=SourceVersion&Readonly<{bookmarkId:string;metadata:Readonly<{title:string|null;description:string|null;author:string|null;publishedAt:string|null}>;articleText:string|null}>;
export type SourceAiJobStatus='AWAITING_APPROVAL'|'APPROVED'|'RUNNING'|'COMPLETED'|'FAILED'|'EXPIRED'|'REVOKED';
export type SourceAiJob=Readonly<{jobId:string;bookmarkId:string;snapshotId:string;provider:'local-openai';model:string;status:SourceAiJobStatus;createdAt:string;expiresAt:string;created?:boolean}>;
export function validSourceAiModel(v:unknown):v is string{return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v)&&!/[\r\n]/.test(v);}
function aiJobRow(raw:unknown,expected:{bookmarkId:string;snapshotId:string;model:string;jobId?:string},created:boolean):SourceAiJob{
 const v=object(raw);
 if(!uuid(v.jobId)||v.jobId!==v.jobId.toLowerCase()||v.bookmarkId!==expected.bookmarkId||v.snapshotId!==expected.snapshotId||v.provider!=='local-openai'||!validSourceAiModel(v.model)||v.model!==expected.model||typeof v.status!=='string'||!['AWAITING_APPROVAL','APPROVED','RUNNING','COMPLETED','FAILED','EXPIRED','REVOKED'].includes(v.status)||!date(v.createdAt)||!date(v.expiresAt)||Date.parse(v.expiresAt)<=Date.parse(v.createdAt)||Date.parse(v.expiresAt)-Date.parse(v.createdAt)>300000||(created?typeof v.created!=='boolean':v.jobId!==expected.jobId))return fail('unavailable');
 return Object.freeze({jobId:v.jobId,bookmarkId:expected.bookmarkId,snapshotId:expected.snapshotId,provider:'local-openai',model:v.model,status:v.status as SourceAiJobStatus,createdAt:v.createdAt,expiresAt:v.expiresAt,...(created?{created:v.created as boolean}:{})});
}
export type SourceAnalysis=Readonly<{analysisId:string;provider:string;model:string;promptVersion:1;createdAt:string;retentionUntil:string;analysisTrust:'UNVERIFIED_AI_OUTPUT';coverage:'PARTIAL';result:Readonly<{summary:string;keyPoints:readonly Readonly<{text:string;evidence:string}>[];category:string;tags:readonly string[]}>}>;
const AI_CATEGORIES=['TECHNOLOGY','SCIENCE','BUSINESS','HEALTH','EDUCATION','CULTURE','LIFESTYLE','OTHER'];
function aiText(v:unknown,max:number):string{
 if(typeof v!=='string'||!v.trim()||[...v].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))return fail('unavailable');
 return v;
}
function analysisRow(raw:unknown):SourceAnalysis{
 const a=object(raw),r=object(a.result);
 if(!uuid(a.analysisId)||a.analysisId!==a.analysisId.toLowerCase()||typeof a.provider!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(a.provider)||typeof a.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(a.model)||a.promptVersion!==1||a.analysisTrust!=='UNVERIFIED_AI_OUTPUT'||a.coverage!=='PARTIAL'||!date(a.createdAt)||!date(a.retentionUntil)||Date.parse(a.retentionUntil)<=Date.now()||Date.parse(a.createdAt)>=Date.parse(a.retentionUntil)||typeof r.category!=='string'||!AI_CATEGORIES.includes(r.category)||!Array.isArray(r.keyPoints)||r.keyPoints.length<1||r.keyPoints.length>5||!Array.isArray(r.tags)||r.tags.length>8)return fail('unavailable');
 const tags=r.tags.map(t=>aiText(t,40));
 if(tags.some(t=>t!==t.trim())||new Set(tags.map(t=>t.toLowerCase())).size!==tags.length)return fail('unavailable');
 const keyPoints=r.keyPoints.map(raw=>{const p=object(raw);return Object.freeze({text:aiText(p.text,300),evidence:aiText(p.evidence,500)});});
 return Object.freeze({analysisId:a.analysisId,provider:a.provider,model:a.model,promptVersion:1,createdAt:a.createdAt,retentionUntil:a.retentionUntil,analysisTrust:'UNVERIFIED_AI_OUTPUT',coverage:'PARTIAL',result:Object.freeze({summary:aiText(r.summary,1200),keyPoints:Object.freeze(keyPoints),category:r.category,tags:Object.freeze(tags)})});
}
const SOURCE_STATUSES:readonly string[]=['AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','POLICY_DENIED','CANCELLED','RETRY_WAIT','VALIDATED','FAILED','CAPTURED'];
const sourceId=(v:unknown):string=>uuid(v)&&v===v.toLowerCase()?v:fail('configuration');
function sourcePrivacy(v:Record<string,unknown>){
 if(v.accessScope!=='PRIVATE'||v.sharingAuthorized!==false||v.aiProcessingAuthorized!==false)return fail('unavailable');
}
function sourceVersion(raw:unknown):SourceVersion{
 const v=object(raw);
 if(!uuid(v.snapshotId)||v.snapshotId!==v.snapshotId.toLowerCase()||typeof v.captureMethod!=='string'||!['HTML_ARTICLE','HTML_MAIN','PLAIN_TEXT','METADATA_ONLY'].includes(v.captureMethod)||typeof v.parserVersion!=='number'||!Number.isSafeInteger(v.parserVersion)||v.parserVersion<1||!date(v.capturedAt)||!date(v.retentionUntil)||Date.parse(v.retentionUntil)<=Date.now()||Date.parse(v.capturedAt)>=Date.parse(v.retentionUntil)||(v.coverage!=='PARTIAL'&&v.coverage!=='NONE')||v.contentTrust!=='UNTRUSTED_SOURCE'||typeof v.truncated!=='boolean')return fail('unavailable');
 return Object.freeze({snapshotId:v.snapshotId,captureMethod:v.captureMethod,parserVersion:v.parserVersion,capturedAt:v.capturedAt,retentionUntil:v.retentionUntil,coverage:v.coverage,contentTrust:v.contentTrust,truncated:v.truncated});
}
function sourceText(v:unknown,max:number):string|null{
 if(v===null)return null;
 if(typeof v!=='string'||!v||[...v].length>max||v.includes('\0'))return fail('unavailable');
 return v;
}
function sourceTask(raw:unknown,operation:SourceOperation,expected?:{bookmarkId:string;jobId:string}):SourceTask{
 const v=object(raw);
 if(!uuid(v.jobId)||v.jobId!==v.jobId.toLowerCase()||typeof v.status!=='string'||!SOURCE_STATUSES.includes(v.status)||!date(v.expiresAt)||v.networkEnabled!==false)return fail('unavailable');
 if(expected){
  if(v.jobId!==expected.jobId||v.bookmarkId!==expected.bookmarkId||v.operation!==operation||typeof v.attemptCount!=='number'||!Number.isInteger(v.attemptCount)||v.attemptCount<0||v.attemptCount>3)return fail('unavailable');
  return Object.freeze({jobId:v.jobId,status:v.status as SourceStatus,expiresAt:v.expiresAt,operation,attemptCount:v.attemptCount});
 }
 if(typeof v.created!=='boolean')return fail('unavailable');
 return Object.freeze({jobId:v.jobId,status:v.status as SourceStatus,expiresAt:v.expiresAt,operation});
}
export function authOrigin(value:string,allowLoopback=false):string {
 let u:URL;
 try{u=new URL(value.trim());}catch{return fail('configuration');}
 if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||!u.hostname)return fail('configuration');
 if(u.protocol!=='https:'&&!(allowLoopback&&u.protocol==='http:'&&['127.0.0.1','localhost','10.0.2.2','[::1]'].includes(u.hostname)))return fail('configuration');
 return u.origin;
}
const opaque32=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v);
/** Only use a cryptographically secure native byte source; no random fallback. */
export function googleBinding(bytes:Uint8Array):string{
 if(!(bytes instanceof Uint8Array)||bytes.length!==32)return fail('configuration');
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';let out='',acc=0,bits=0;
 for(const b of bytes){acc=(acc<<8)|b;bits+=8;while(bits>=6){bits-=6;out+=alphabet[(acc>>>bits)&63];}acc&=(1<<bits)-1;}
 if(bits)out+=alphabet[(acc<<(6-bits))&63];return out;
}
function googleAttempt(value:unknown,origin:string,callback='/api/v1/auth/google/callback'){
 const v=object(value);if(typeof v.authorizationUrl!=='string'||v.authorizationUrl.length>8192||!date(v.expiresAt))return fail('unavailable');
 let u:URL;try{u=new URL(v.authorizationUrl);}catch{return fail('unavailable');}
 if(u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||u.username||u.password||u.hash)return fail('unavailable');
 const one=(key:string)=>{const a=u.searchParams.getAll(key);return a.length===1?a[0]:null;};
 const state=one('state');
 if(!opaque32(state)||!opaque32(one('nonce'))||!opaque32(one('code_challenge'))||one('code_challenge_method')!=='S256'||one('response_type')!=='code'||one('redirect_uri')!==origin+callback||!one('client_id'))return fail('unavailable');
 return Object.freeze({authorizationUrl:u.href,state,expiresAt:v.expiresAt});
}
export function createAuthClient(baseUrl:string,{http=fetch,allowLoopback=false,timeoutMs=15000}:{http?:typeof fetch;allowLoopback?:boolean;timeoutMs?:number}={}){
 const origin=authOrigin(baseUrl,allowLoopback);
 if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>60000)return fail('configuration');
 async function call(path:string,body?:object,token?:string,allowPending=false):Promise<unknown>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const res=await http(origin+'/api/v1/'+path,{method:body===undefined?'GET':'POST',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:'omit',redirect:'error',signal:controller.signal});
   if(res.redirected||(res.url&&new URL(res.url).origin!==origin))return fail('unavailable');
   if(res.status===401)return fail('invalid');
   if(res.status===409&&allowPending)return fail('pending');
   if(!res.ok)return fail('unavailable');
   const raw=await res.text();if(raw.length>16384)return fail('unavailable');
   return JSON.parse(raw) as unknown;
  }catch(e){if(e instanceof AuthClientError)throw e;return fail('unavailable');}
  finally{clearTimeout(timer);}
 }
 async function sourceCall(path:string,p:TokenPair,body?:object,max=65536):Promise<Record<string,unknown>>{
  if(!origin.startsWith('https://'))return fail('configuration');
  const url=origin+'/api/v1/'+path,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const res=await http(url,{method:body===undefined?'GET':'POST',headers:{Accept:'application/json',Authorization:'Bearer '+p.accessToken,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal});
   if(res.redirected||(res.url&&res.url!==url))return fail('unavailable');
   if(res.status===401)return fail('signed_out');
   if(res.status===404)return fail('not_found');
   if(res.status!== (body===undefined?200:202))return fail('unavailable');
   if(!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type')??''))return fail('unavailable');
   const length=res.headers.get('content-length');
   if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max))return fail('unavailable');
   // RN fetch may buffer the response internally. Bound parsing, not native allocation.
   const raw=await res.text();if(raw.length>max)return fail('unavailable');
   return object(JSON.parse(raw));
  }catch(e){if(e instanceof AuthClientError)throw e;return fail('unavailable');}
  finally{clearTimeout(timer);}
 }
 async function accepted(path:string,body:object){const v=object(await call(path,body));if(v.accepted!==true)return fail('unavailable');}
 return Object.freeze({origin,
  createSourceTask:async(p:TokenPair,bookmarkId:string,requestId:string,operation:SourceOperation)=>{
   sourceId(bookmarkId);sourceId(requestId);
   if(operation!=='INITIAL_CAPTURE'&&operation!=='REFRESH_SOURCE')return fail('configuration');
   return sourceTask(await sourceCall('source/tasks',p,{bookmarkId,requestId,operation,consent:operation==='INITIAL_CAPTURE'?'INITIAL_CAPTURE_PERMISSION':'EXPLICIT_REFRESH_PERMISSION'}),operation);
  },
  getSourceTask:async(p:TokenPair,bookmarkId:string,task:SourceTask)=>{
   sourceId(bookmarkId);sourceId(task.jobId);
   return sourceTask(await sourceCall('source/task?bookmarkId='+bookmarkId+'&jobId='+task.jobId,p),task.operation,{bookmarkId,jobId:task.jobId});
  },
  listSourceSnapshots:async(p:TokenPair,bookmarkId:string,after:string|null):Promise<SourcePage>=>{
   sourceId(bookmarkId);if(after!==null)sourceId(after);
   const v=await sourceCall('source/snapshots?bookmarkId='+bookmarkId+'&limit=20'+(after?'&after='+after:''),p);
   sourcePrivacy(v);
   if(v.bookmarkId!==bookmarkId||!Array.isArray(v.data)||v.data.length>20)return fail('unavailable');
   const data=v.data.map(sourceVersion),ids=new Set(data.map(r=>r.snapshotId));
   if(ids.size!==data.length||(after!==null&&ids.has(after))||(v.nextCursor!==null&&(!uuid(v.nextCursor)||data.length!==20||v.nextCursor!==data.at(-1)?.snapshotId)))return fail('unavailable');
   return Object.freeze({data:Object.freeze(data),nextCursor:v.nextCursor as string|null});
  },
  createSourceAiJob:async(p:TokenPair,bookmarkId:string,snapshotId:string,requestId:string,model:string,consent:boolean,resultConsent:boolean):Promise<SourceAiJob>=>{
   sourceId(bookmarkId);sourceId(snapshotId);sourceId(requestId);
   if(!validSourceAiModel(model)||consent!==true||resultConsent!==true)return fail('configuration');
   const input={bookmarkId,snapshotId,requestId,provider:'local-openai',model,consent:'EXPLICIT_AI_ANALYSIS_PERMISSION',resultConsent:'EXPLICIT_AI_RESULT_STORAGE_PERMISSION'};
   return aiJobRow(await sourceCall('source/analysis-jobs',p,input),input,true);
  },
  getSourceAiJob:async(p:TokenPair,job:SourceAiJob):Promise<SourceAiJob>=>{
   sourceId(job.bookmarkId);sourceId(job.snapshotId);sourceId(job.jobId);
   if(job.provider!=='local-openai'||!validSourceAiModel(job.model))return fail('configuration');
   return aiJobRow(await sourceCall('source/analysis-job?bookmarkId='+job.bookmarkId+'&snapshotId='+job.snapshotId+'&jobId='+job.jobId,p),job,false);
  },
  listSourceAnalyses:async(p:TokenPair,bookmarkId:string,snapshotId:string):Promise<readonly SourceAnalysis[]>=>{
   sourceId(bookmarkId);sourceId(snapshotId);
   const v=await sourceCall('source/analyses?bookmarkId='+bookmarkId+'&snapshotId='+snapshotId,p,undefined,1048576);
   if(v.bookmarkId!==bookmarkId||v.snapshotId!==snapshotId||v.accessScope!=='PRIVATE'||v.sharingAuthorized!==false||!Array.isArray(v.data)||v.data.length>20)return fail('unavailable');
   const data=v.data.map(analysisRow);if(new Set(data.map(r=>r.analysisId)).size!==data.length)return fail('unavailable');
   return Object.freeze(data);
  },
  readSourceSnapshot:async(p:TokenPair,bookmarkId:string,snapshotId:string):Promise<SourceArticle>=>{
   sourceId(bookmarkId);sourceId(snapshotId);
   const v=await sourceCall('source/snapshot?bookmarkId='+bookmarkId+'&snapshotId='+snapshotId,p,undefined,524288);
   sourcePrivacy(v);const base=sourceVersion(v),m=object(v.metadata),articleText=sourceText(v.articleText,64000);
   if(v.bookmarkId!==bookmarkId||base.snapshotId!==snapshotId||(base.coverage==='PARTIAL'&&(articleText===null||base.captureMethod==='METADATA_ONLY'))||(base.coverage==='NONE'&&(articleText!==null||base.captureMethod!=='METADATA_ONLY'||base.truncated)))return fail('unavailable');
   return Object.freeze({...base,bookmarkId,metadata:Object.freeze({title:sourceText(m.title,512),description:sourceText(m.description,2048),author:sourceText(m.author,256),publishedAt:sourceText(m.publishedAt,64)}),articleText});
  },
  googleBegin:async(clientBinding:string)=>{if(!opaque32(clientBinding))return fail('configuration');return googleAttempt(await call('auth/google/begin',{clientBinding}),origin);},
  googleComplete:async(state:string,clientBinding:string,invitationToken?:string)=>{if(!opaque32(state)||!opaque32(clientBinding)||(invitationToken!==undefined&&!opaque32(invitationToken)))return fail('configuration');return pair(await call('auth/google/complete',{state,clientBinding,...(invitationToken===undefined?{}:{invitationToken})},undefined,true));},
  googleLinkReauth:async(p:TokenPair,password:string)=>{
   if(!password||password.length>512)return fail('invalid');
   const v=object(await call('auth/link/google/reauth',{password},p.accessToken));
   if(!opaque32(v.grant)||!date(v.expiresAt))return fail('unavailable');
   return Object.freeze({grant:v.grant,expiresAt:v.expiresAt});
  },
  googleLinkBegin:async(p:TokenPair,grant:string,clientBinding:string)=>{
   if(!opaque32(grant)||!opaque32(clientBinding))return fail('configuration');
   return googleAttempt(await call('auth/link/google/begin',{grant,clientBinding},p.accessToken),origin,'/api/v1/auth/link/google/callback');
  },
  googleLinkComplete:async(p:TokenPair,grant:string,state:string,clientBinding:string)=>{
   if(!opaque32(grant)||!opaque32(state)||!opaque32(clientBinding))return fail('configuration');
   const v=object(await call('auth/link/google/complete',{grant,state,clientBinding},p.accessToken,true));
   if(v.userId!==p.userId||v.provider!=='GOOGLE'||v.requiresLogin!==true)return fail('unavailable');
  },
  emailLinkBegin:async(p:TokenPair,email:string,clientBinding:string)=>{
   if(!email||email.length>254||!opaque32(clientBinding))return fail('invalid');
   return googleAttempt(await call('auth/link/email/begin',{email,clientBinding},p.accessToken),origin,'/api/v1/auth/link/email/callback');
  },
  emailLinkRequest:async(p:TokenPair,email:string,state:string,clientBinding:string)=>{
   if(!opaque32(state)||!opaque32(clientBinding))return fail('configuration');
   const v=object(await call('auth/link/email/request',{email,state,clientBinding},p.accessToken,true));
   if(v.accepted!==true)return fail('unavailable');
  },
  emailLinkActivate:async(p:TokenPair,email:string,verificationToken:string,password:string)=>{
   if(!opaque32(verificationToken)||!password||password.length>512)return fail('invalid');
   const v=object(await call('auth/link/email/activate',{email,verificationToken,password},p.accessToken));
   if(v.userId!==p.userId||v.provider!=='EMAIL'||v.requiresLogin!==true)return fail('unavailable');
  },
  unlinkGoogle:async(p:TokenPair,password:string)=>{
   if(!password||password.length>512)return fail('invalid');
   const v=object(await call('auth/unlink/google',{password},p.accessToken));
   if(v.userId!==p.userId||v.provider!=='GOOGLE'||v.requiresLogin!==true)return fail('unavailable');
  },
  emailUnlinkBegin:async(p:TokenPair,clientBinding:string)=>{
   if(!opaque32(clientBinding))return fail('configuration');
   return googleAttempt(await call('auth/unlink/email/begin',{clientBinding},p.accessToken),origin,'/api/v1/auth/unlink/email/callback');
  },
  emailUnlinkComplete:async(p:TokenPair,state:string,clientBinding:string)=>{
   if(!opaque32(state)||!opaque32(clientBinding))return fail('configuration');
   const v=object(await call('auth/unlink/email/complete',{state,clientBinding},p.accessToken,true));
   if(v.userId!==p.userId||v.provider!=='EMAIL'||v.requiresLogin!==true)return fail('unavailable');
  },
  changePassword:async(p:TokenPair,currentPassword:string,newPassword:string)=>{
   if(!currentPassword||!newPassword||currentPassword.length>512||newPassword.length>512||currentPassword===newPassword)return fail('invalid');
   const v=object(await call('auth/password/change',{currentPassword,newPassword},p.accessToken));
   if(v.accepted!==true||v.requiresLogin!==true)return fail('unavailable');
  },
  downloadAccountBookmarks:async(p:TokenPair,after:string|null=null):Promise<AccountDownloadResult>=>{
   if(!origin.startsWith('https://')||p.userId.toLowerCase()==='00000000-0000-4000-8000-000000000001')return fail('configuration');
   if(after!==null&&!uuid(after))return fail('configuration');
   const url=origin+'/api/v1/bookmarks?limit=100'+(after===null?'':'&after='+encodeURIComponent(after));
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
   try{
    let res:Response;
    try{res=await http(url,{method:'GET',headers:{Accept:'application/json',Authorization:'Bearer '+p.accessToken},credentials:'omit',redirect:'error',signal:controller.signal});}
    catch{return {ok:false,error:'NETWORK'};}
    if(res.redirected||(res.url&&res.url!==url))return {ok:false,error:'UNAVAILABLE'};
    if(res.status===401)return {ok:false,error:'UNAUTHORIZED'};
    if(res.status!==200)return {ok:false,error:'UNAVAILABLE'};
    const raw=await res.text();if(raw.length>4000000)return {ok:false,error:'UNAVAILABLE'};
    const v=object(JSON.parse(raw));
    if(!Array.isArray(v.data)||v.data.length>100)return {ok:false,error:'UNAVAILABLE'};
    const rows:RemoteBookmark[]=[],ids=new Set<string>(),urls=new Set<string>();
    for(const value of v.data){
     const row=object(value);
     if(!uuid(row.id)||typeof row.originalUrl!=='string'||typeof row.canonicalUrl!=='string'||normalizeSharedUrl(row.originalUrl)!==row.canonicalUrl||!date(row.createdAt))return {ok:false,error:'UNAVAILABLE'};
     const id=row.id.toLowerCase();
     if(ids.has(id)||urls.has(row.canonicalUrl))return {ok:false,error:'UNAVAILABLE'};
     ids.add(id);urls.add(row.canonicalUrl);
     rows.push(Object.freeze({id,originalUrl:row.originalUrl,canonicalUrl:row.canonicalUrl,createdAt:new Date(row.createdAt).toISOString()}));
    }
    // The cursor must be the final returned ID and cannot repeat the input.
    if(v.nextCursor!==null&&(!uuid(v.nextCursor)||rows.length!==100||v.nextCursor!==rows[rows.length-1].id||v.nextCursor===after))return {ok:false,error:'UNAVAILABLE'};
    if(after!==null&&ids.has(after.toLowerCase()))return {ok:false,error:'UNAVAILABLE'};
    return {ok:true,rows:Object.freeze(rows),nextCursor:v.nextCursor};
   }catch{return {ok:false,error:'UNAVAILABLE'};}
   finally{clearTimeout(timer);}
  },
  uploadAccountBookmark:async(p:TokenPair,row:AccountUploadRow):Promise<AccountUploadResult>=>{
   if(!origin.startsWith('https://')||p.userId==='00000000-0000-4000-8000-000000000001'||!opaque32(row.id)||typeof row.originalUrl!=='string'||row.originalUrl.length>2048||typeof row.canonicalUrl!=='string'||row.canonicalUrl.length>4096)return fail('configuration');
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
   try{
    let res:Response;
    try{res=await http(origin+'/api/v1/bookmarks',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json',Authorization:'Bearer '+p.accessToken},body:JSON.stringify({url:row.originalUrl,clientRequestId:row.id}),credentials:'omit',redirect:'error',signal:controller.signal});}
    catch{return {ok:false,error:'NETWORK'};}
    if(res.redirected||(res.url&&res.url!==origin+'/api/v1/bookmarks'))return {ok:false,error:'UNAVAILABLE'};
    if(res.status===401)return {ok:false,error:'UNAUTHORIZED'};
    if(res.status===409)return {ok:false,error:'CONFLICT'};
    if(res.status!==201)return {ok:false,error:'UNAVAILABLE'};
    const raw=await res.text();if(raw.length>16384)return {ok:false,error:'UNAVAILABLE'};
    const v=object(JSON.parse(raw)),data=object(v.data);
    if(typeof v.alreadySaved!=='boolean'||!uuid(data.id)||data.canonicalUrl!==row.canonicalUrl)return {ok:false,error:'UNAVAILABLE'};
    return {ok:true,remoteId:data.id};
   }catch{return {ok:false,error:'UNAVAILABLE'};}
   finally{clearTimeout(timer);}
  },
  requestInvitation:(email:string,invitationToken:string)=>accepted('auth/invite/email/request',{email,invitationToken}),
  activateInvitation:async(email:string,invitationToken:string,verificationToken:string,username:string,password:string)=>{const v=object(await call('auth/invite/email/activate',{email,invitationToken,verificationToken,username,password}));if(!uuid(v.userId)||typeof v.email!=='string'||v.requiresVerification!==false)return fail('unavailable');},
  forgotPassword:(email:string)=>accepted('auth/password/forgot',{email}),
  resetPassword:(resetToken:string,password:string)=>accepted('auth/password/reset',{resetToken,password}),
  login:async(email:string,password:string,deviceLabel?:string)=>pair(await call('auth/login',{email,password,...(deviceLabel===undefined?{}:{deviceLabel})})),
  refresh:async(refreshToken:string)=>pair(await call('auth/refresh',{refreshToken})),
  devices:async(p:TokenPair,after:string|null=null,limit=20)=>{
   if(!Number.isInteger(limit)||limit<1||limit>100||(after!==null&&!uuid(after)))return fail('configuration');
   return devicePage(await call('auth/sessions?limit='+limit+(after===null?'':'&after='+encodeURIComponent(after)),undefined,p.accessToken),p,after,limit);
  },
  revokeDevice:async(p:TokenPair,familyId:string)=>{
   if(!uuid(familyId)||familyId===p.refreshFamilyId)return fail('invalid');
   const v=object(await call('auth/sessions/revoke',{familyId},p.accessToken));if(v.accepted!==true)return fail('unavailable');
  },
  me:async(p:TokenPair)=>profile(await call('me',undefined,p.accessToken),p.userId),
  logout:async(p:TokenPair)=>{const v=object(await call('auth/logout',{},p.accessToken));if(v.accepted!==true)return fail('unavailable');}
 });
}
export type AuthClient=ReturnType<typeof createAuthClient>;
/** One manager per process; serialize all operations on its credential record. */
export function createSessionManager(client:AuthClient,store:CredentialStore,now:()=>number=Date.now){
 let current:TokenPair|null=null,view:SessionView|null=null;
 let google:Readonly<{state:string;clientBinding:string;expiresAt:string;invitationToken?:string}>|null=null;
 let link:Readonly<{userId:string;sessionId:string;grant:string;state:string;clientBinding:string;expiresAt:number}>|null=null;
 type EmailLinkBase={userId:string;sessionId:string;email:string;expiresAt:number};
 type EmailLink=Readonly<EmailLinkBase&({phase:'google';state:string;clientBinding:string}|{phase:'mail'})>;
 let emailLink:EmailLink|null=null;
 let emailUnlink:Readonly<{userId:string;sessionId:string;state:string;clientBinding:string;expiresAt:number}>|null=null;
 let tail:Promise<unknown>=Promise.resolve();
 function serial<T>(fn:()=>Promise<T>):Promise<T>{const next=tail.then(fn,fn);tail=next.then(()=>{},()=>{});return next;}
 async function storage<T>(fn:()=>Promise<T>):Promise<T>{try{return await fn();}catch{return fail('storage');}}
 async function clear(){emailUnlink=null;emailLink=null;link=null;current=null;view=null;await storage(()=>store.clear());}
 async function load():Promise<TokenPair|null>{
  const raw=await storage(()=>store.read());if(raw===null)return null;
  try{
   const record=object(JSON.parse(raw));
   if(record.version!==1||record.origin!==client.origin)return fail('configuration');
   return pair(record.pair);
  }catch(e){
   if(e instanceof AuthClientError&&e.kind==='configuration')throw e;
   await clear();return null;
  }
 }
 async function persist(p:TokenPair){await storage(()=>store.write(JSON.stringify({version:1,origin:client.origin,pair:p})));}
 async function confirm(p:TokenPair):Promise<SessionView>{
  try{
   const info=await client.me(p);
   current=p;view=Object.freeze({userId:p.userId,sessionId:p.sessionId,profile:info,accessExpiresAt:p.accessExpiresAt});return view;
  }catch(e){emailUnlink=null;emailLink=null;link=null;current=null;view=null;if(e instanceof AuthClientError&&e.kind==='invalid')await clear();throw e;}
 }
 async function rotate(p:TokenPair):Promise<SessionView>{
  // Remove old pair durably BEFORE dispatching the one-use refresh token.
  await clear();
  const n=await client.refresh(p.refreshToken);
  if(n.userId!==p.userId||n.refreshFamilyId!==p.refreshFamilyId||n.sessionId===p.sessionId||n.refreshToken===p.refreshToken)return fail('unavailable');
  await persist(n);return confirm(n);
 }
 async function restoreInternal():Promise<SessionView|null>{
  const p=current??await load();
  if(!p)return null;
  if(Date.parse(p.expiresAt)<=now()){await clear();return null;}
  if(Date.parse(p.accessExpiresAt)<=now()+30000)return rotate(p);
  return confirm(p);
 }
 async function activePair(expectedUserId?:string):Promise<TokenPair>{
  if(link&&link.expiresAt<=now())link=null;
  if(emailLink&&emailLink.expiresAt<=now())emailLink=null;
  if(emailUnlink&&emailUnlink.expiresAt<=now())emailUnlink=null;
  if(link||emailLink||emailUnlink)return fail('session_exists');
  if(!current||!view)return fail('signed_out');
  if(expectedUserId!==undefined&&current.userId!==expectedUserId)return fail('signed_out');
  if(Date.parse(current.expiresAt)<=now()){await clear();return fail('signed_out');}
  if(Date.parse(current.accessExpiresAt)<=now()+30000)await rotate(current);
  const p=current as TokenPair|null;
  if(!p||(expectedUserId!==undefined&&p.userId!==expectedUserId))return fail('signed_out');
  return p;
 }
 async function accountActor(expected:AccountSessionKey):Promise<SessionView>{
  if(!current||!view||current.userId!==expected.userId||current.sessionId!==expected.sessionId)return fail('signed_out');
  if(Date.parse(current.expiresAt)<=now()){await clear();return fail('signed_out');}
  if(link&&link.expiresAt<=now())link=null;
  if(emailLink&&emailLink.expiresAt<=now())emailLink=null;
  if(emailUnlink&&emailUnlink.expiresAt<=now())emailUnlink=null;
  if(link||emailLink||emailUnlink)return fail('session_exists');
  if(!client.origin.startsWith('https://')||current.userId==='00000000-0000-4000-8000-000000000001')return fail('configuration');
  return view;
 }
 // Source jobs belong to an exact session: do not rotate or replay automatically.
 async function sourceForSession<T>(expected:AccountSessionKey,work:(p:TokenPair)=>Promise<T>):Promise<T>{
  return serial(async()=>{
   await accountActor(expected);
   const p=current;if(!p||Date.parse(p.accessExpiresAt)<=now()+30000)return fail('invalid');
   try{
    const data=await work(p);
    if(current!==p||Date.parse(p.accessExpiresAt)<=now()||Date.parse(p.expiresAt)<=now())return fail('invalid');
    return data;
   }catch(e){if(e instanceof AuthClientError&&e.kind==='signed_out')await clear();throw e;}
  });
 }
 return Object.freeze({
  createSourceTask:(expected:AccountSessionKey,bookmarkId:string,requestId:string,operation:SourceOperation)=>sourceForSession(expected,p=>client.createSourceTask(p,bookmarkId,requestId,operation)),
  getSourceTask:(expected:AccountSessionKey,bookmarkId:string,task:SourceTask)=>sourceForSession(expected,p=>client.getSourceTask(p,bookmarkId,task)),
  listSourceSnapshots:(expected:AccountSessionKey,bookmarkId:string,after:string|null=null)=>sourceForSession(expected,p=>client.listSourceSnapshots(p,bookmarkId,after)),
  createSourceAiJob:(expected:AccountSessionKey,bookmarkId:string,snapshotId:string,requestId:string,model:string,consent:boolean,resultConsent:boolean)=>sourceForSession(expected,p=>client.createSourceAiJob(p,bookmarkId,snapshotId,requestId,model,consent,resultConsent)),
  getSourceAiJob:(expected:AccountSessionKey,job:SourceAiJob)=>sourceForSession(expected,p=>client.getSourceAiJob(p,job)),
  listSourceAnalyses:(expected:AccountSessionKey,bookmarkId:string,snapshotId:string)=>sourceForSession(expected,p=>client.listSourceAnalyses(p,bookmarkId,snapshotId)),
  readSourceSnapshot:(expected:AccountSessionKey,bookmarkId:string,snapshotId:string)=>sourceForSession(expected,p=>client.readSourceSnapshot(p,bookmarkId,snapshotId)),
  /** Local work is scoped to a previously confirmed session, including offline.
   * Never expose its result after a session switch. No network refresh here. */
  accountLocal:<T>(expected:AccountSessionKey,work:(origin:string,session:SessionView)=>Promise<T>)=>serial(async()=>{
   const session=await accountActor(expected);
   return work(client.origin,session);
  }),
  /** One row per serialized step; logout can interleave between steps. */
  accountUpload:(expected:AccountSessionKey,prepare:(origin:string,session:SessionView)=>Promise<AccountUploadRow|null>,finish:(result:AccountUploadResult)=>Promise<void>):Promise<{session:SessionView|null;result:AccountUploadResult|null}>=>serial(async()=>{
   await accountActor(expected);
   const p=await activePair(expected.userId);
   const session=view;if(!session)return fail('signed_out');
   const row=await prepare(client.origin,session);
   if(!row)return {session,result:null};
   if(Date.parse(p.accessExpiresAt)<=now()||Date.parse(p.expiresAt)<=now())return fail('signed_out');
   const result=await client.uploadAccountBookmark(p,row);
   if(!result.ok&&result.error==='UNAUTHORIZED')await clear();
   await finish(result);
   return {session:view,result};
  }),
  /** Download and persist within the same serialized account operation. */
  accountDownload:<T>(expected:AccountSessionKey,merge:(origin:string,session:SessionView,rows:readonly RemoteBookmark[])=>Promise<T>,after:string|null=null):Promise<{session:SessionView|null;result:AccountDownloadResult;merged:T|null}>=>serial(async()=>{
   await accountActor(expected);
   const p=await activePair(expected.userId),session=view;
   if(!session)return fail('signed_out');
   const result=await client.downloadAccountBookmarks(p,after);
   if(!result.ok){
    if(result.error==='UNAUTHORIZED')await clear();
    return {session:view,result,merged:null};
   }
   if(Date.parse(p.expiresAt)<=now()){await clear();return fail('signed_out');}
   const merged=await merge(client.origin,session,result.rows);
   return {session:view,result,merged};
  }),
  restore:()=>serial(restoreInternal),
  signIn:(email:string,password:string,deviceLabel?:string)=>serial(async()=>{
   if(google&&Date.parse(google.expiresAt)<=now())google=null;
   if(google||current||await load())return fail('session_exists');
   const p=await client.login(email,password,deviceLabel);
   await persist(p);return confirm(p);
  }),
  beginGoogleSignIn:(secureBytes:()=>Promise<Uint8Array>,invitationToken?:string)=>serial(async()=>{
   if(current||await load())return fail('session_exists');
   if(google&&Date.parse(google.expiresAt)>now())return fail('session_exists');
   google=null;
   if(invitationToken!==undefined&&!opaque32(invitationToken))return fail('invalid');
   let bytes:Uint8Array;try{bytes=await secureBytes();}catch{return fail('configuration');}
   const clientBinding=googleBinding(bytes);const a=await client.googleBegin(clientBinding);
   if(Date.parse(a.expiresAt)<=now()||Date.parse(a.expiresAt)>now()+6*60*1000)return fail('unavailable');
   google=Object.freeze({state:a.state,clientBinding,expiresAt:a.expiresAt,...(invitationToken===undefined?{}:{invitationToken})});
   return Object.freeze({authorizationUrl:a.authorizationUrl,expiresAt:a.expiresAt});
  }),
  completeGoogleSignIn:()=>serial(async()=>{
   const attempt=google;google=null;
   if(!attempt||Date.parse(attempt.expiresAt)<=now())return fail('invalid');
   if(current||await load())return fail('session_exists');
   let p:TokenPair;
   try{p=await client.googleComplete(attempt.state,attempt.clientBinding,attempt.invitationToken);}
   catch(e){if(e instanceof AuthClientError&&e.kind==='pending'&&Date.parse(attempt.expiresAt)>now())google=attempt;throw e;}
   await persist(p);return confirm(p);
  }),
  cancelGoogleSignIn:()=>serial(async()=>{google=null;}),
  googlePending:()=>google&&Date.parse(google.expiresAt)>now()?Object.freeze({expiresAt:google.expiresAt}):null,
  beginGoogleLink:(expectedUserId:string,password:string,secureBytes:()=>Promise<Uint8Array>)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   if(view?.profile.providers.length!==1||view.profile.providers[0]!=='EMAIL')return fail('invalid');
   let bytes:Uint8Array;try{bytes=await secureBytes();}catch{return fail('configuration');}
   const clientBinding=googleBinding(bytes);
   const grant=await client.googleLinkReauth(p,password);
   const grantEnd=Date.parse(grant.expiresAt);
   if(grantEnd<=now()||grantEnd>now()+6*60*1000)return fail('unavailable');
   const attempt=await client.googleLinkBegin(p,grant.grant,clientBinding);
   const end=Math.min(grantEnd,Date.parse(attempt.expiresAt),Date.parse(p.accessExpiresAt),Date.parse(p.expiresAt));
   if(end<=now()||Date.parse(attempt.expiresAt)>now()+6*60*1000)return fail('invalid');
   link=Object.freeze({userId:p.userId,sessionId:p.sessionId,grant:grant.grant,state:attempt.state,clientBinding,expiresAt:end});
   return Object.freeze({authorizationUrl:attempt.authorizationUrl,expiresAt:new Date(end).toISOString()});
  }),
  completeGoogleLink:(expectedUserId:string)=>serial(async()=>{
   const attempt=link;
   if(!attempt||attempt.userId!==expectedUserId)return fail('invalid');
   link=null;
   const p=current;
   if(!p||!view||p.userId!==attempt.userId||p.sessionId!==attempt.sessionId||attempt.expiresAt<=now())return fail('invalid');
   try{await client.googleLinkComplete(p,attempt.grant,attempt.state,attempt.clientBinding);}
   catch(e){
    if(e instanceof AuthClientError&&e.kind==='pending'){
     if(attempt.expiresAt>now())link=attempt;
     throw e;
    }
    // The response may have been lost after all server sessions were revoked.
    // Never automatically retry a mutation or retain a potentially revoked local pair.
    await clear();throw e;
   }
   await clear();
  }),
  cancelGoogleLink:()=>serial(async()=>{link=null;}),
  googleLinkPending:()=>link&&link.expiresAt>now()&&current?.sessionId===link.sessionId?Object.freeze({expiresAt:new Date(link.expiresAt).toISOString()}):null,
  beginEmailLink:(expectedUserId:string,email:string,secureBytes:()=>Promise<Uint8Array>)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   if(view?.profile.providers.length!==1||view.profile.providers[0]!=='GOOGLE')return fail('invalid');
   if(!email||email!==email.trim()||email.length>254)return fail('invalid');
   let bytes:Uint8Array;try{bytes=await secureBytes();}catch{return fail('configuration');}
   const clientBinding=googleBinding(bytes),a=await client.emailLinkBegin(p,email,clientBinding);
   const end=Math.min(Date.parse(a.expiresAt),Date.parse(p.accessExpiresAt),Date.parse(p.expiresAt));
   if(end<=now()||Date.parse(a.expiresAt)>now()+6*60*1000)return fail('invalid');
   emailLink=Object.freeze({phase:'google',userId:p.userId,sessionId:p.sessionId,email,state:a.state,clientBinding,expiresAt:end});
   return Object.freeze({authorizationUrl:a.authorizationUrl,expiresAt:new Date(end).toISOString()});
  }),
  requestEmailLinkProof:(expectedUserId:string)=>serial(async()=>{
   const a=emailLink;
   if(!a||a.phase!=='google'||a.userId!==expectedUserId)return fail('invalid');
   emailLink=null;
   const p=current;
   if(!p||!view||p.userId!==a.userId||p.sessionId!==a.sessionId||a.expiresAt<=now())return fail('invalid');
   const requestedAt=now();
   try{await client.emailLinkRequest(p,a.email,a.state,a.clientBinding);}
   catch(e){if(e instanceof AuthClientError&&e.kind==='pending'&&a.expiresAt>now())emailLink=a;throw e;}
   const end=Math.min(requestedAt+10*60*1000,Date.parse(p.accessExpiresAt),Date.parse(p.expiresAt));
   if(end<=now())return fail('invalid');
   emailLink=Object.freeze({phase:'mail',userId:p.userId,sessionId:p.sessionId,email:a.email,expiresAt:end});
  }),
  activateEmailLink:(expectedUserId:string,verificationToken:string,password:string)=>serial(async()=>{
   const a=emailLink;
   if(!a||a.phase!=='mail'||a.userId!==expectedUserId)return fail('invalid');
   const p=current;
   if(!p||!view||p.userId!==a.userId||p.sessionId!==a.sessionId||a.expiresAt<=now()){emailLink=null;return fail('invalid');}
   if(!opaque32(verificationToken)||!password||password.length>512)return fail('invalid');
   emailLink=null;
   try{await client.emailLinkActivate(p,a.email,verificationToken,password);}
   catch(e){
    // Explicit denial may permit a new manual submission; ambiguous delivery must not replay.
    if(e instanceof AuthClientError&&e.kind==='invalid'&&a.expiresAt>now()){emailLink=a;throw e;}
    await clear();throw e;
   }
   await clear();
  }),
  cancelEmailLink:()=>serial(async()=>{emailLink=null;}),
  emailLinkPending:()=>emailLink&&emailLink.expiresAt>now()&&current?.sessionId===emailLink.sessionId?Object.freeze({phase:emailLink.phase,email:emailLink.email,expiresAt:new Date(emailLink.expiresAt).toISOString()}):null,
  unlinkGoogle:(expectedUserId:string,password:string)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   if(!view?.profile.providers.includes('EMAIL')||!view.profile.providers.includes('GOOGLE')||!password||password.length>512)return fail('invalid');
   try{await client.unlinkGoogle(p,password);}
   catch(e){
    // Explicit rejection is not success; unknown mutation outcome requires recovery.
    if(e instanceof AuthClientError&&e.kind==='invalid')throw e;
    await clear();throw e;
   }
   await clear();
  }),
  beginEmailUnlink:(expectedUserId:string,secureBytes:()=>Promise<Uint8Array>)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   if(!view?.profile.providers.includes('EMAIL')||!view.profile.providers.includes('GOOGLE'))return fail('invalid');
   let bytes:Uint8Array;try{bytes=await secureBytes();}catch{return fail('configuration');}
   const clientBinding=googleBinding(bytes),a=await client.emailUnlinkBegin(p,clientBinding);
   const end=Math.min(Date.parse(a.expiresAt),Date.parse(p.accessExpiresAt),Date.parse(p.expiresAt));
   if(end<=now()||Date.parse(a.expiresAt)>now()+6*60*1000)return fail('invalid');
   emailUnlink=Object.freeze({userId:p.userId,sessionId:p.sessionId,state:a.state,clientBinding,expiresAt:end});
   return Object.freeze({authorizationUrl:a.authorizationUrl,expiresAt:new Date(end).toISOString()});
  }),
  completeEmailUnlink:(expectedUserId:string)=>serial(async()=>{
   const a=emailUnlink;
   if(!a||a.userId!==expectedUserId)return fail('invalid');
   emailUnlink=null;
   const p=current;
   if(!p||!view||p.userId!==a.userId||p.sessionId!==a.sessionId||a.expiresAt<=now()||!view.profile.providers.includes('EMAIL')||!view.profile.providers.includes('GOOGLE'))return fail('invalid');
   try{await client.emailUnlinkComplete(p,a.state,a.clientBinding);}
   catch(e){
    if(e instanceof AuthClientError&&e.kind==='pending'){
     if(a.expiresAt>now())emailUnlink=a;
     throw e;
    }
    // No replay after a definitive rejection or ambiguous mutation outcome.
    await clear();throw e;
   }
   await clear();
  }),
  cancelEmailUnlink:()=>serial(async()=>{emailUnlink=null;}),
  emailUnlinkPending:()=>emailUnlink&&emailUnlink.expiresAt>now()&&current?.sessionId===emailUnlink.sessionId?Object.freeze({expiresAt:new Date(emailUnlink.expiresAt).toISOString()}):null,
  changePassword:(expectedUserId:string,currentPassword:string,newPassword:string)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   if(!view?.profile.providers.includes('EMAIL')||!currentPassword||!newPassword||currentPassword.length>512||newPassword.length>512||currentPassword===newPassword)return fail('invalid');
   try{await client.changePassword(p,currentPassword,newPassword);}
   catch(e){
    if(e instanceof AuthClientError&&e.kind==='invalid')throw e;
    // The server may already have committed the change. Never replay.
    await clear();throw e;
   }
   await clear();
  }),
  devicesForSession:(expected:AccountSessionKey,after:string|null=null)=>serial(async()=>{
   await accountActor(expected);
   const p=await activePair(expected.userId),session=view;
   if(!session)return fail('signed_out');
   const page=await client.devices(p,after);
   return {session,page};
  }),
  revokeDeviceForSession:(expected:AccountSessionKey,familyId:string)=>serial(async()=>{
   await accountActor(expected);
   const p=await activePair(expected.userId),session=view;
   if(!session)return fail('signed_out');
   await client.revokeDevice(p,familyId);
   return session;
  }),
  devices:(expectedUserId:string,after:string|null=null)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   return client.devices(p,after);
  }),
  revokeDevice:(expectedUserId:string,familyId:string)=>serial(async()=>{
   const p=await activePair(expectedUserId);
   await client.revokeDevice(p,familyId);
  }),
  credential:()=>serial(async()=>{
   const p=await activePair();
   return Object.freeze({userId:p.userId,sessionId:p.sessionId,accessToken:p.accessToken});
  }),
  logout:()=>serial(async()=>{
   google=null;const p=current??await load();await clear();
   if(!p)return {remoteRevoked:false};
   try{await client.logout(p);return {remoteRevoked:true};}catch{return {remoteRevoked:false};}
  }),
  invalidate:(sessionId:string)=>serial(async()=>{
   const p=current??await load();if(p?.sessionId===sessionId)await clear();
  }),
  snapshot:()=>current&&Date.parse(current.expiresAt)>now()?view:null
 });
}

/** Browser launch is not proof of authentication; redeem explicitly. */
export async function launchGoogleBrowser(manager:ReturnType<typeof createSessionManager>,secureBytes:()=>Promise<Uint8Array>,openUrl:(url:string)=>Promise<unknown>,invitationToken?:string){
 const attempt=await manager.beginGoogleSignIn(secureBytes,invitationToken);
 try{await openUrl(attempt.authorizationUrl);}catch{await manager.cancelGoogleSignIn();return fail('unavailable');}
}

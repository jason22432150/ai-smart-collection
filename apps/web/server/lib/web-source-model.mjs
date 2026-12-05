import {WebAuthError} from './web-auth-policy.mjs';
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export const sourceId=v=>{if(!uuid(v))throw new WebAuthError(400);return v;};
const fail=()=>{throw new WebAuthError(503);};
const time=v=>{if(typeof v!=='string'||!Number.isFinite(Date.parse(v)))fail();return new Date(v).toISOString();};
const text=(v,max)=>{if(v===null)return null;if(typeof v!=='string'||v.length===0||[...v].length>max||v.includes('\0'))fail();return v;};
const statuses=['AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','POLICY_DENIED','CANCELLED','RETRY_WAIT','VALIDATED','FAILED','CAPTURED'];
const operations=['INITIAL_CAPTURE','REFRESH_SOURCE'];
export const PAGE_SIZE=20;
export function captureInput(v){
 const bookmarkId=sourceId(v.bookmarkId),requestId=sourceId(v.requestId);
 if(!((v.operation==='INITIAL_CAPTURE'&&v.consent==='INITIAL_CAPTURE_PERMISSION')||(v.operation==='REFRESH_SOURCE'&&v.consent==='EXPLICIT_REFRESH_PERMISSION')))throw new WebAuthError(400);
 return {bookmarkId,requestId,operation:v.operation,consent:v.consent};
}
export function taskCreated(v){
 if(!uuid(v?.jobId)||!statuses.includes(v.status)||typeof v.created!=='boolean'||v.networkEnabled!==false)fail();
 return {jobId:v.jobId,status:v.status,expiresAt:time(v.expiresAt),created:v.created,networkEnabled:false};
}
export function taskStatus(v,bookmarkId,jobId){
 if(v?.jobId!==jobId||v.bookmarkId!==bookmarkId||!operations.includes(v.operation)||!statuses.includes(v.status)||!Number.isInteger(v.attemptCount)||v.attemptCount<0||v.attemptCount>3||v.networkEnabled!==false||
 ![null,'VALIDATED','HTTP_429','HTTP_503','HTTP_PERMANENT','SNAPSHOT_STORED'].includes(v.resultCode))fail();
 return {jobId,bookmarkId,operation:v.operation,status:v.status,attemptCount:v.attemptCount,nextAttemptAt:v.nextAttemptAt===null?null:time(v.nextAttemptAt),resultCode:v.resultCode,createdAt:time(v.createdAt),expiresAt:time(v.expiresAt),networkEnabled:false};
}
function privateOnly(v){if(v?.accessScope!=='PRIVATE'||v.sharingAuthorized!==false||v.aiProcessingAuthorized!==false)fail();}
function row(v,now){
 if(!uuid(v?.snapshotId)||!['HTML_ARTICLE','HTML_MAIN','PLAIN_TEXT','METADATA_ONLY'].includes(v.captureMethod)||!Number.isSafeInteger(v.parserVersion)||v.parserVersion<1||!['PARTIAL','NONE'].includes(v.coverage)||v.contentTrust!=='UNTRUSTED_SOURCE'||typeof v.truncated!=='boolean')fail();
 const capturedAt=time(v.capturedAt),retentionUntil=time(v.retentionUntil);
 if(Date.parse(retentionUntil)<=now||Date.parse(capturedAt)>=Date.parse(retentionUntil))fail();
 return {snapshotId:v.snapshotId,captureMethod:v.captureMethod,parserVersion:v.parserVersion,capturedAt,retentionUntil,coverage:v.coverage,contentTrust:v.contentTrust,truncated:v.truncated};
}
export function snapshotPage(v,bookmarkId,after,now){
 privateOnly(v);
 if(v.bookmarkId!==bookmarkId||!Array.isArray(v.data)||v.data.length>PAGE_SIZE)fail();
 const data=v.data.map(x=>row(x,now)),ids=new Set(data.map(x=>x.snapshotId));
 if(ids.size!==data.length||ids.has(after)||(v.nextCursor!==null&&(!uuid(v.nextCursor)||data.length!==PAGE_SIZE||v.nextCursor!==data.at(-1).snapshotId)))fail();
 return {bookmarkId,data,nextCursor:v.nextCursor,accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false};
}
export function snapshotDetail(v,bookmarkId,snapshotId,now){
 privateOnly(v);
 const base=row(v,now);
 if(v.bookmarkId!==bookmarkId||base.snapshotId!==snapshotId||!v.metadata||typeof v.metadata!=='object')fail();
 const articleText=text(v.articleText,64000);
 if((base.coverage==='PARTIAL'&&(articleText===null||base.captureMethod==='METADATA_ONLY'))||(base.coverage==='NONE'&&(articleText!==null||base.captureMethod!=='METADATA_ONLY'||base.truncated)))fail();
 return {...base,bookmarkId,metadata:{title:text(v.metadata.title,512),description:text(v.metadata.description,2048),author:text(v.metadata.author,256),publishedAt:text(v.metadata.publishedAt,64)},articleText,accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false};
}

const aiCategories=['TECHNOLOGY','SCIENCE','BUSINESS','HEALTH','EDUCATION','CULTURE','LIFESTYLE','OTHER'];
function aiText(v,max){if(typeof v!=='string'||!v.trim()||[...v].length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))fail();return v;}
export function analysisPage(v,bookmarkId,snapshotId,now){
 if(v?.accessScope!=='PRIVATE'||v.sharingAuthorized!==false||v.bookmarkId!==bookmarkId||v.snapshotId!==snapshotId||!Array.isArray(v.data)||v.data.length>20)fail();
 const ids=new Set();
 const data=v.data.map(a=>{
  if(!uuid(a?.analysisId)||ids.has(a.analysisId)||typeof a.provider!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(a.provider)||typeof a.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(a.model)||a.promptVersion!==1||a.analysisTrust!=='UNVERIFIED_AI_OUTPUT'||a.coverage!=='PARTIAL')fail();
  ids.add(a.analysisId);
  const createdAt=time(a.createdAt),retentionUntil=time(a.retentionUntil);
  if(Date.parse(retentionUntil)<=now||Date.parse(createdAt)>=Date.parse(retentionUntil))fail();
  const r=a.result;
  if(!r||!aiCategories.includes(r.category)||!Array.isArray(r.keyPoints)||r.keyPoints.length<1||r.keyPoints.length>5||!Array.isArray(r.tags)||r.tags.length>8)fail();
  const tags=r.tags.map(t=>aiText(t,40));
  if(tags.some(t=>t!==t.trim())||new Set(tags.map(t=>t.toLowerCase())).size!==tags.length)fail();
  return {analysisId:a.analysisId,provider:a.provider,model:a.model,promptVersion:1,createdAt,retentionUntil,analysisTrust:'UNVERIFIED_AI_OUTPUT',coverage:'PARTIAL',result:{summary:aiText(r.summary,1200),keyPoints:r.keyPoints.map(p=>({text:aiText(p?.text,300),evidence:aiText(p?.evidence,500)})),category:r.category,tags}};
 });
 return {bookmarkId,snapshotId,data,accessScope:'PRIVATE',sharingAuthorized:false};
}

const aiJobStatuses=['AWAITING_APPROVAL','APPROVED','RUNNING','COMPLETED','FAILED','EXPIRED','REVOKED'];
const modelId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(v)&&!/[\r\n]/.test(v);
export function aiJobInput(v){
 const bookmarkId=sourceId(v.bookmarkId),snapshotId=sourceId(v.snapshotId),requestId=sourceId(v.requestId);
 if(v.provider!=='local-openai'||!modelId(v.model)||v.consent!=='EXPLICIT_AI_ANALYSIS_PERMISSION'||v.resultConsent!=='EXPLICIT_AI_RESULT_STORAGE_PERMISSION')throw new WebAuthError(400);
 return {bookmarkId,snapshotId,requestId,provider:v.provider,model:v.model,consent:v.consent,resultConsent:v.resultConsent};
}
export function aiJobReceipt(v,expected,created=false){
 if(!uuid(v?.jobId)||v.bookmarkId!==expected.bookmarkId||v.snapshotId!==expected.snapshotId||v.provider!=='local-openai'||!modelId(v.model)||!aiJobStatuses.includes(v.status)||(created?(typeof v.created!=='boolean'||v.model!==expected.model):v.jobId!==expected.jobId))fail();
 const createdAt=time(v.createdAt),expiresAt=time(v.expiresAt);
 if(Date.parse(expiresAt)<=Date.parse(createdAt)||Date.parse(expiresAt)-Date.parse(createdAt)>300000)fail();
 return {jobId:v.jobId,bookmarkId:v.bookmarkId,snapshotId:v.snapshotId,provider:v.provider,model:v.model,status:v.status,createdAt,expiresAt,...(created?{created:v.created}:{})};
}

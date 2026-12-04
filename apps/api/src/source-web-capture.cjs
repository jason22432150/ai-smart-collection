'use strict';
// Trusted internal orchestration. No production wiring and no default transport or rights provider.
const {extractArticle}=require('./source-article.cjs');
const {createHash}=require('node:crypto');
const hash=v=>createHash('sha256').update(v).digest('hex');
const {classifySource}=require('./source-resolver.cjs');
class WebCaptureError extends Error{constructor(code){super(code);this.name='WebCaptureError';}}
const fail=code=>{throw new WebCaptureError(code);};
const MAX_RETENTION_MS=30*24*60*60*1000;
const RIGHTS_BASES=new Set(['OWNER_AUTHORIZED','LICENSE_PERMITS_STORAGE']);
function buildWebArticleCapture({grants,transport,rightsPolicy},snapshotPolicy=null,now=Date.now,write=null){
 if(typeof grants?.consumeForArticle!=='function'||typeof transport!=='function'||typeof rightsPolicy!=='function')throw TypeError('invalid_web_capture_configuration');
 const claim=grants.consumeForArticle.bind(grants);
 return async function capture(input){
  let proof;
  try{proof=await claim(input);}catch{fail('web_capture_rejected');}
  if(proof?.decision?.stage!=='ARTICLE'||proof.decision.route!=='PUBLIC_WEB'||typeof proof.url!=='string'||typeof proof.recheck!=='function')fail('web_capture_rejected');
  const origin=new URL(proof.url).origin;
  let lastApproved=null;
  // The policy is server-owned, not caller-supplied; true means transient reading
  // only. It does not authorize durable storage, sharing, or AI processing.
  async function authorize(value){
   try{
    if(typeof value!=='string'||new URL(value).origin!==origin)return false;
    const classification=classifySource(value);
    if(!classification.eligible||classification.platform!=='WEB')return false;
    if(await proof.recheck()!==proof.url)return false;
    if(await rightsPolicy(Object.freeze({userId:proof.decision.userId,bookmarkId:proof.decision.bookmarkId,operation:proof.decision.operation,stage:'ARTICLE',sourceUrl:value}))!==true)return false;
    if(await proof.recheck()!==proof.url)return false;
    lastApproved=value;return true;
   }catch{return false;}
  }
  if(!await authorize(proof.url))fail('web_capture_rejected');
  let fetched,authorizationDenied=false;
  // Authorization can fail inside transport (before/after DNS or response).
  // Preserve the authorization rejection without exposing transport errors.
  async function authorizeTransport(value){
   if(authorizationDenied)return false;
   const allowed=await authorize(value);
   if(!allowed)authorizationDenied=true;
   return allowed;
  }
  try{fetched=await transport(proof.url,{beforeRequest:authorizeTransport});}
  catch{fail(authorizationDenied?'web_capture_rejected':'web_capture_transport_failed');}
  if(authorizationDenied)fail('web_capture_rejected');
  if(!fetched||typeof fetched.finalUrl!=='string'||fetched.finalUrl!==lastApproved||!await authorize(fetched.finalUrl))fail('web_capture_rejected');
  let parsed;
  try{parsed=extractArticle(fetched);}catch{fail('web_capture_parse_failed');}
  if(!await authorize(fetched.finalUrl))fail('web_capture_rejected');
  const result=Object.freeze({
   bookmarkId:proof.decision.bookmarkId,operation:proof.decision.operation,
   stage:'ARTICLE',metadata:parsed.metadata,article:parsed.article,method:parsed.method,
   coverage:parsed.coverage,truncated:parsed.truncated,contentTrust:parsed.contentTrust,
   rightsStatus:'UNKNOWN',rawContentSha256:hash(fetched.body),
   persistentStorageAuthorized:false,aiProcessingAuthorized:false
  });
  if(snapshotPolicy===null)return result;
  // This is a private, in-memory draft, never permission to write or read a DB.
  // Source and identity are derived only from the consumed grant and transport.
  const capturedAt=now();
  if(!Number.isSafeInteger(capturedAt)||capturedAt<=0||capturedAt>8640000000000000-MAX_RETENTION_MS||
     proof.url.length>2048||(!result.article&&(result.truncated||!Object.values(result.metadata).some(Boolean))))fail('snapshot_draft_rejected');
  let approved;
  try{
   const decision=await snapshotPolicy(Object.freeze({
    userId:proof.decision.userId,bookmarkId:proof.decision.bookmarkId,
    operation:proof.decision.operation,canonicalUrl:proof.url,finalUrl:fetched.finalUrl,
    rawContentSha256:result.rawContentSha256,capturedAt:new Date(capturedAt).toISOString()
   }));
   if(decision?.status!=='STORAGE_APPROVED')fail('snapshot_draft_rejected');
   approved={basis:decision.basis,reference:decision.reference,retentionUntil:decision.retentionUntil};
   if(!RIGHTS_BASES.has(approved.basis)||typeof approved.reference!=='string'||
      approved.reference.trim()!==approved.reference||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(approved.reference)||
      !Number.isSafeInteger(approved.retentionUntil)||approved.retentionUntil<=capturedAt||
      approved.retentionUntil>capturedAt+MAX_RETENTION_MS)fail('snapshot_draft_rejected');
  }catch{fail('snapshot_draft_rejected');}
  if(!await authorize(fetched.finalUrl))fail('web_capture_rejected');
  const checkedAt=now();
  if(!Number.isSafeInteger(checkedAt)||checkedAt<capturedAt||checkedAt>=approved.retentionUntil)fail('snapshot_draft_rejected');
  const draft=Object.freeze({
   draftOnly:true,persistentStorageAuthorized:false,aiProcessingAuthorized:false,
   ownerId:proof.decision.userId,bookmarkId:result.bookmarkId,canonicalUrl:proof.url,
   operation:result.operation,captureMethod:result.method??'METADATA_ONLY',parserVersion:1,
   rawContentSha256:result.rawContentSha256,capturedAt:new Date(capturedAt).toISOString(),
   retentionUntil:new Date(approved.retentionUntil).toISOString(),
   rightsStatus:'STORAGE_APPROVED',rightsBasis:approved.basis,rightsReference:approved.reference,
   accessScope:'PRIVATE',contentTrust:result.contentTrust,coverage:result.coverage,
   title:result.metadata.title,description:result.metadata.description,author:result.metadata.author,
   sourcePublishedAt:result.metadata.publishedAt,articleText:result.article,truncated:result.truncated
  });
  // Private call chain; callers cannot submit a draft, proof or writer through input.
  return write===null?draft:write(draft,Object.freeze({proof,finalUrl:fetched.finalUrl}));
 };
}
function createWebArticleCapture(config={}){return buildWebArticleCapture(config);}
function createWebArticleSnapshotDraft({snapshotPolicy,now=Date.now,...config}={}){
 if(typeof snapshotPolicy!=='function'||typeof now!=='function')throw TypeError('invalid_snapshot_draft_configuration');
 return buildWebArticleCapture(config,snapshotPolicy,now);
}
// Disabled in production; requires a transaction-bound trusted storage policy.
function createWebArticleSnapshotWriter({pool,transactionRightsPolicy,snapshotPolicy,now=Date.now,...config}={}){
 if(typeof snapshotPolicy!=='function'||typeof now!=='function')throw TypeError('invalid_snapshot_draft_configuration');
 const {createTransactionalSnapshotWriter}=require('./source-snapshot-writer.cjs');
 const write=createTransactionalSnapshotWriter({pool,transactionRightsPolicy});
 return buildWebArticleCapture(config,snapshotPolicy,now,write);
}
module.exports={createWebArticleCapture,createWebArticleSnapshotDraft,createWebArticleSnapshotWriter,WebCaptureError};

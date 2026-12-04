'use strict';
// Trusted internal policy adapters. No issuance, revocation endpoint or default allow.
// Read permission here means private reading within the stored rights window only.
const {createHash}=require('node:crypto');
const {classifySource}=require('./source-resolver.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH=/^[0-9a-f]{64}$/;
const BASIS=new Set(['OWNER_AUTHORIZED','LICENSE_PERMITS_STORAGE']);
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
const denied=Object.freeze({status:'READ_DENIED'});
const SELECT="SELECT rights_basis,rights_reference,valid_until,final_url_sha256 FROM source_storage_rights WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3 AND revoked_at IS NULL AND issued_at<=$4::timestamptz AND valid_until>clock_timestamp() AND valid_until>$4::timestamptz";
function safeUrl(v){
 if(typeof v!=='string'||v.length>2048)return false;
 try{const u=new URL(v),s=classifySource(v);return s.eligible&&s.platform==='WEB'&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash;}catch{return false;}
}
function stamp(v){
 if(typeof v!=='string')return NaN;
 const t=Date.parse(v);return Number.isSafeInteger(t)&&new Date(t).toISOString()===v?t:NaN;
}
function key(p){
 if(typeof p?.userId!=='string'||!UUID.test(p.userId)||typeof p.rawContentSha256!=='string'||!HASH.test(p.rawContentSha256)||!safeUrl(p.canonicalUrl)||!Number.isFinite(stamp(p.capturedAt)))return null;
 return [p.userId,digest(p.canonicalUrl),p.rawContentSha256,p.capturedAt];
}
function validFinal(p){
 return safeUrl(p.finalUrl)&&new URL(p.finalUrl).origin===new URL(p.canonicalUrl).origin;
}
async function lookup(db,p,lock){
 const params=key(p);if(!params)return null;
 const result=await db.query(SELECT+(lock?' FOR UPDATE':''),params);
 if(result?.rowCount===0)return null;
 if(result?.rowCount!==1)throw Error('storage_rights_unavailable');
 const r=result.rows[0],until=new Date(r.valid_until).getTime();
 if(!BASIS.has(r.rights_basis)||typeof r.rights_reference!=='string'||r.rights_reference.trim()!==r.rights_reference||! /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(r.rights_reference)||!HASH.test(r.final_url_sha256)||!Number.isSafeInteger(until))throw Error('storage_rights_unavailable');
 if(until<=Date.now()||until<=stamp(p.capturedAt))return null;
 return {basis:r.rights_basis,reference:r.rights_reference,until,finalHash:r.final_url_sha256};
}
const matches=(r,p)=>r.basis===p.rightsBasis&&r.reference===p.rightsReference;
const approved=r=>Object.freeze({status:'STORAGE_APPROVED',basis:r.basis,reference:r.reference,retentionUntil:r.until});
function createDatabaseSourceRights({pool}={}){
 if(typeof pool?.query!=='function')throw TypeError('invalid_storage_rights_configuration');
 async function snapshotPolicy(p){
  if(!key(p)||!validFinal(p))return null;
  const r=await lookup(pool,p,false);
  return r&&r.finalHash===digest(p.finalUrl)?approved(r):null;
 }
 async function transactionRightsPolicy(client,p){
  if(typeof client?.query!=='function'||!key(p)||!validFinal(p))return null;
  const r=await lookup(client,p,true);
  return r&&matches(r,p)&&r.finalHash===digest(p.finalUrl)?approved(r):null;
 }
 async function transactionReadPolicy(client,p){
  if(typeof client?.query!=='function'||!key(p))return denied;
  const retention=stamp(p.retentionUntil);
  if(!Number.isFinite(retention)||retention<=Date.now()||retention<=stamp(p.capturedAt))return denied;
  const r=await lookup(client,p,true);
  if(!r||!matches(r,p)||retention>r.until)return denied;
  return Object.freeze({status:'READ_APPROVED',basis:r.basis,reference:r.reference,expiresAt:Math.min(retention,r.until)});
 }
 return Object.freeze({snapshotPolicy,transactionRightsPolicy,transactionReadPolicy});
}
// Opt-in internal composition. Transient source access still needs a separate
// explicit policy before any network request; a storage row is not that policy.
function createDatabaseAuthorizedSnapshots({pool,accessTokens,grants,transport,rightsPolicy}={}){
 const rights=createDatabaseSourceRights({pool});
 const {createWebArticleSnapshotWriter}=require('./source-web-capture.cjs');
 const {createPrivateSnapshotReader,createPrivateSnapshotLister}=require('./source-snapshot-reader.cjs');
 return Object.freeze({
  capture:createWebArticleSnapshotWriter({pool,grants,transport,rightsPolicy,snapshotPolicy:rights.snapshotPolicy,transactionRightsPolicy:rights.transactionRightsPolicy}),
  read:createPrivateSnapshotReader({pool,accessTokens,transactionReadPolicy:rights.transactionReadPolicy}),
  list:createPrivateSnapshotLister({pool,accessTokens,transactionReadPolicy:rights.transactionReadPolicy})
 });
}
module.exports={createDatabaseSourceRights,createDatabaseAuthorizedSnapshots};

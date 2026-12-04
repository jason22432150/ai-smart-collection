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
// Lock the singleton in transaction-bound policies through COMMIT. An
// isolated restore closes this guard before any API process is allowed access.
// Missing or malformed state never authorizes storage.
async function storageOpen(db,lock){
 const r=await db.query("SELECT singleton FROM source_storage_restore_guard WHERE singleton=true AND quarantined_at IS NULL"+(lock?' FOR SHARE':''));
 return r?.rowCount===1&&r.rows?.[0]?.singleton===true;
}
async function lookup(db,p,lock){
 const params=key(p);if(!params||!await storageOpen(db,lock))return null;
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
  if(typeof client?.query!=='function'||!key(p)||typeof p.finalUrlSha256!=='string'||!HASH.test(p.finalUrlSha256))return denied;
  const retention=stamp(p.retentionUntil);
  if(!Number.isFinite(retention)||retention<=Date.now()||retention<=stamp(p.capturedAt))return denied;
  const r=await lookup(client,p,true);
  if(!r||!matches(r,p)||r.finalHash!==p.finalUrlSha256||retention>r.until)return denied;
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
// Internal trusted administration only. The injected authorizer MUST verify
// operator authority and actual rights evidence, not merely caller consent.
// No request/HTTP binding. Approval and revocation are serialized by owner lock.
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
const MAX_WINDOW=30*86400000;
class StorageRightsMutationError extends Error{
 constructor(){super('storage_rights_mutation_rejected');this.name='StorageRightsMutationError';}
}
const rejectMutation=()=>{throw new StorageRightsMutationError();};
const LOCK_RECORD="SELECT rights_basis,rights_reference,final_url_sha256,valid_until,revoked_at FROM source_storage_rights WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3 FOR UPDATE";
const ISSUE="WITH stamp AS MATERIALIZED (SELECT date_trunc('milliseconds',clock_timestamp()) AS t) INSERT INTO source_storage_rights(owner_id,canonical_url_sha256,raw_content_sha256,final_url_sha256,rights_basis,rights_reference,issued_at,valid_until) SELECT $1,$2,$3,$4,$5,$6,stamp.t,$7::timestamptz FROM stamp WHERE $7::timestamptz>clock_timestamp() AND $7::timestamptz<=stamp.t+interval '720 hours' ON CONFLICT DO NOTHING";
const REVOKE="UPDATE source_storage_rights SET revoked_at=clock_timestamp() WHERE owner_id=$1 AND canonical_url_sha256=$2 AND raw_content_sha256=$3 AND revoked_at IS NULL";
function createSourceRightsAdministration({pool,authorizeMutation}={}){
 if(typeof pool?.connect!=='function'||typeof authorizeMutation!=='function')throw TypeError('invalid_storage_rights_administration_configuration');
 async function mutate(input,action){
  let client,started=false,committing=false;
  try{
   const {userId,canonicalUrl,rawContentSha256}=input??{};
   if(typeof userId!=='string'||!UUID.test(userId)||typeof rawContentSha256!=='string'||!HASH.test(rawContentSha256)||!safeUrl(canonicalUrl))rejectMutation();
   const p={action,userId,canonicalUrl,rawContentSha256};
   if(action==='APPROVE'){
    const {finalUrl,rightsBasis,rightsReference,validUntil}=input;
    if(!validFinal({canonicalUrl,finalUrl})||!BASIS.has(rightsBasis)||typeof rightsReference!=='string'||rightsReference.trim()!==rightsReference||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(rightsReference)||!Number.isSafeInteger(validUntil)||validUntil<=Date.now()||validUntil>Date.now()+MAX_WINDOW)rejectMutation();
    Object.assign(p,{finalUrl,rightsBasis,rightsReference,validUntil});
   }
   Object.freeze(p);
   // Authorizer is server-owned. No caller-supplied approved flag is trusted.
   if(await authorizeMutation(p)!==true)rejectMutation();
   const params=[userId,digest(canonicalUrl),rawContentSha256];
   client=await pool.connect();await client.query('BEGIN');started=true;
   await client.query("SET LOCAL lock_timeout='2s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   if((await client.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[userId])).rowCount!==1)rejectMutation();
   let result;
   if(action==='APPROVE'){
    if(!await storageOpen(client,true))rejectMutation();
    if((await client.query('SELECT u.id FROM auth_users u WHERE u.id=$1 AND '+ACTIVE_APPROVED_SQL,[userId])).rowCount!==1)rejectMutation();
    if(p.validUntil<=Date.now())rejectMutation();
    const issued=await client.query(ISSUE,[...params,digest(p.finalUrl),p.rightsBasis,p.rightsReference,new Date(p.validUntil).toISOString()]);
    if(issued.rowCount===1)result={outcome:'APPROVED'};
    else if(issued.rowCount===0){
     const q=await client.query(LOCK_RECORD,params),r=q.rows?.[0];
     if(q.rowCount!==1||r.revoked_at!==null||r.rights_basis!==p.rightsBasis||r.rights_reference!==p.rightsReference||r.final_url_sha256!==digest(p.finalUrl)||new Date(r.valid_until).getTime()!==p.validUntil||p.validUntil<=Date.now())rejectMutation();
     result={outcome:'UNCHANGED'};
    }else rejectMutation();
   }else{
    // Revocation is allowed even for suspended accounts, but only for existing
    // rights. Commit the tombstone independently of physical cleanup. The
    // durable rights policy immediately denies access; maintenance retries purge.
    const q=await client.query(LOCK_RECORD,params);
    if(q.rowCount!==1)rejectMutation();
    const changed=await client.query(REVOKE,params);
    if(changed.rowCount!==(q.rows[0].revoked_at===null?1:0))rejectMutation();
    result={outcome:changed.rowCount===1?'REVOKED':'ALREADY_REVOKED',cleanupRequired:true};
   }
   committing=true;await client.query('COMMIT');committing=false;started=false;
   return Object.freeze(result);
  }catch{
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   if(committing&&client){try{client.release(true);}catch{}client=null;}
   rejectMutation();
  }finally{if(client)client.release();}
 }
 return Object.freeze({approve:input=>mutate(input,'APPROVE'),revoke:input=>mutate(input,'REVOKE')});
}
module.exports={createDatabaseSourceRights,createDatabaseAuthorizedSnapshots,createSourceRightsAdministration,StorageRightsMutationError};

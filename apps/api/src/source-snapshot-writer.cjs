'use strict';
// Internal only. Never wire to HTTP, queue or production before lifecycle gates.
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
const {createHash}=require('node:crypto');
class SnapshotWriteError extends Error{constructor(){super('snapshot_write_rejected');this.name='SnapshotWriteError';}}
const reject=()=>{throw new SnapshotWriteError();};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId=v=>typeof v==='string'&&UUID.test(v);
const LOCK_AUTHORITY="SELECT b.id FROM bookmarks b JOIN auth_users u ON u.id=b.owner_id JOIN auth_sessions s ON s.user_id=u.id WHERE b.id=$1 AND b.owner_id=$2 AND b.canonical_url=$3 AND s.id=$4 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL) AND $5::timestamptz>clock_timestamp() AND $6::timestamptz>clock_timestamp() AND "+ACTIVE_APPROVED_SQL+" FOR UPDATE OF u,s,b";
const INSERT="INSERT INTO content_snapshots(owner_id,bookmark_id,canonical_url,operation,capture_method,parser_version,raw_content_sha256,captured_at,retention_until,rights_status,rights_basis,rights_reference,access_scope,content_trust,coverage,title,description,author,source_published_at,article_text,truncated,final_url_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'STORAGE_APPROVED',$10,$11,'PRIVATE','UNTRUSTED_SOURCE',$12,$13,$14,$15,$16,$17,$18,$19) ON CONFLICT(owner_id,bookmark_id,raw_content_sha256,parser_version) DO NOTHING RETURNING id";
const EXISTING="SELECT id FROM content_snapshots WHERE owner_id=$1 AND bookmark_id=$2 AND raw_content_sha256=$3 AND parser_version=$4 AND canonical_url=$5 AND rights_basis=$6 AND rights_reference=$7 AND retention_until>clock_timestamp() AND retention_until<=$8::timestamptz AND final_url_sha256=$9 FOR UPDATE";
function createTransactionalSnapshotWriter({pool,transactionRightsPolicy}={}){
 if(typeof pool?.connect!=='function'||typeof transactionRightsPolicy!=='function')throw TypeError('invalid_snapshot_writer_configuration');
 return async function write(draft,context){
  let client,started=false;
  try{
   const {proof,finalUrl}=context??{};
   // Only a live capture path supplies this context, never request JSON.
   const a=proof?.decision;
   if(draft?.draftOnly!==true||draft.persistentStorageAuthorized!==false||
      draft.rightsStatus!=='STORAGE_APPROVED'||draft.ownerId!==a?.userId||
      draft.bookmarkId!==a?.bookmarkId||draft.canonicalUrl!==proof?.url||
      draft.operation!==a?.operation||a?.stage!=='ARTICLE'||a?.route!=='PUBLIC_WEB'||
      !isId(a.userId)||!isId(a.bookmarkId)||!isId(a.sessionId)||
      typeof finalUrl!=='string'||typeof proof.recheck!=='function'||
      !Number.isSafeInteger(proof.expiresAt)||proof.expiresAt<=0||
      await proof.recheck()!==proof.url)reject();
   const deadline=new Date(proof.expiresAt).toISOString();
   const finalHash=createHash('sha256').update(finalUrl,'utf8').digest('hex');
   client=await pool.connect();
   await client.query('BEGIN');started=true;
   // This policy must use the supplied transaction, lock authoritative rights
   // records through commit, and never perform network I/O or use a second pool.
   const lock=async retention=>{
    const r=await client.query(LOCK_AUTHORITY,[a.bookmarkId,a.userId,proof.url,a.sessionId,deadline,retention]);
    if(r?.rowCount!==1)reject();
   };
   await lock(draft.retentionUntil);
   const rights=await transactionRightsPolicy(client,Object.freeze({
    userId:a.userId,sessionId:a.sessionId,bookmarkId:a.bookmarkId,operation:a.operation,
    canonicalUrl:proof.url,finalUrl,rawContentSha256:draft.rawContentSha256,
    capturedAt:draft.capturedAt,rightsBasis:draft.rightsBasis,rightsReference:draft.rightsReference
   }));
   if(rights?.status!=='STORAGE_APPROVED'||rights.basis!==draft.rightsBasis||
      rights.reference!==draft.rightsReference||!Number.isSafeInteger(rights.retentionUntil))reject();
   const limit=Math.min(Date.parse(draft.retentionUntil),rights.retentionUntil);
   if(!Number.isFinite(limit)||limit<=Date.parse(draft.capturedAt))reject();
   const retention=new Date(limit).toISOString();
   await lock(retention);
   const r=await client.query(INSERT,[a.userId,a.bookmarkId,proof.url,a.operation,draft.captureMethod,draft.parserVersion,draft.rawContentSha256,draft.capturedAt,retention,draft.rightsBasis,draft.rightsReference,draft.coverage,draft.title,draft.description,draft.author,draft.sourcePublishedAt,draft.articleText,draft.truncated,finalHash]);
   let id,status;
   if(r?.rowCount===1){id=r.rows?.[0]?.id;status='CREATED';}
   else if(r?.rowCount===0){
    const existing=await client.query(EXISTING,[a.userId,a.bookmarkId,draft.rawContentSha256,draft.parserVersion,proof.url,draft.rightsBasis,draft.rightsReference,retention,finalHash]);
    if(existing?.rowCount!==1)reject();
    id=existing.rows?.[0]?.id;status='UNCHANGED';
   }else reject();
   if(!isId(id))reject();
   await lock(retention);
   await client.query('COMMIT');started=false;
   return Object.freeze({snapshotId:id,status,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
  }catch{
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   reject();
  }finally{if(client)client.release();}
 };
}
module.exports={createTransactionalSnapshotWriter,SnapshotWriteError};

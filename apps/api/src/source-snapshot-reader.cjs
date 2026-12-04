'use strict';
// Internal single-snapshot reader. No HTTP route, sharing, cache or AI permission.
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
class SnapshotReadError extends Error{constructor(){super('snapshot_read_rejected');this.name='SnapshotReadError';}}
const reject=()=>{throw new SnapshotReadError();};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId=v=>typeof v==='string'&&UUID.test(v);
const OWNER_LOCK="SELECT id FROM auth_users WHERE id=$1 FOR UPDATE";
const LIVE="SELECT s.id FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id WHERE u.id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL) AND $3::timestamptz>clock_timestamp() AND "+ACTIVE_APPROVED_SQL+" FOR UPDATE OF s";
const FILTER=" FROM content_snapshots c JOIN bookmarks b ON b.id=c.bookmark_id AND b.owner_id=c.owner_id AND b.canonical_url=c.canonical_url WHERE c.id=$1 AND c.bookmark_id=$2 AND c.owner_id=$3 AND c.access_scope='PRIVATE' AND c.rights_status='STORAGE_APPROVED' AND c.retention_until>clock_timestamp()";
const METADATA="SELECT c.id,c.canonical_url,c.operation,c.raw_content_sha256,c.final_url_sha256,c.parser_version,c.captured_at,c.retention_until,c.rights_basis,c.rights_reference"+FILTER+" FOR UPDATE OF b,c";
const CONTENT="SELECT c.id,c.bookmark_id,c.capture_method,c.parser_version,c.captured_at,c.retention_until,c.coverage,c.content_trust,c.title,c.description,c.author,c.source_published_at,c.article_text,c.truncated"+FILTER+" AND $4::timestamptz>clock_timestamp()";
function createPrivateSnapshotReader({pool,accessTokens,transactionReadPolicy}={}){
 if(typeof pool?.connect!=='function'||typeof accessTokens?.verifyDetailed!=='function'||typeof transactionReadPolicy!=='function')throw TypeError('invalid_snapshot_reader_configuration');
 return async function read(input){
  let client,started=false;
  try{
   const {accessToken,bookmarkId,snapshotId}=input??{};
   if(!isId(bookmarkId)||!isId(snapshotId))reject();
   const a=await accessTokens.verifyDetailed(accessToken);
   if(!isId(a?.userId)||!isId(a?.sessionId)||!Number.isSafeInteger(a?.expiresAt)||a.expiresAt*1000<=Date.now())reject();
   const expires=a.expiresAt*1000,deadline=new Date(expires).toISOString();
   client=await pool.connect();
   await client.query('BEGIN');started=true;
   await client.query("SET LOCAL lock_timeout='2s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   // Lock the account first, matching the auth mutation protocol. Fresh statements
   // after lock acquisition re-read eligibility rather than reuse a stale join.
   if((await client.query(OWNER_LOCK,[a.userId])).rowCount!==1)reject();
   const live=async()=>{if((await client.query(LIVE,[a.userId,a.sessionId,deadline])).rowCount!==1)reject();};
   await live();
   const params=[snapshotId,bookmarkId,a.userId];
   const m=await client.query(METADATA,params);
   if(m.rowCount!==1)reject();
   const r=m.rows[0],retention=new Date(r.retention_until).getTime();
   // No article text is supplied to the trusted policy. It must check and lock
   // authoritative rights in this transaction, with no network I/O.
   const rights=await transactionReadPolicy(client,Object.freeze({
    userId:a.userId,sessionId:a.sessionId,bookmarkId,snapshotId,canonicalUrl:r.canonical_url,
    operation:r.operation,rawContentSha256:r.raw_content_sha256,finalUrlSha256:r.final_url_sha256,parserVersion:r.parser_version,
    capturedAt:new Date(r.captured_at).toISOString(),rightsBasis:r.rights_basis,
    rightsReference:r.rights_reference,retentionUntil:new Date(retention).toISOString()
   }));
   if(rights?.status!=='READ_APPROVED'||rights.basis!==r.rights_basis||
      rights.reference!==r.rights_reference||!Number.isSafeInteger(rights.expiresAt))reject();
   const limit=Math.min(retention,expires,rights.expiresAt);
   if(!Number.isFinite(limit)||limit<=Date.now())reject();
   await live();
   const content=await client.query(CONTENT,[...params,new Date(limit).toISOString()]);
   if(content.rowCount!==1)reject();
   const c=content.rows[0];
   await live();
   if(Date.now()>=limit)reject();
   await client.query('COMMIT');started=false;
   if(Date.now()>=limit)reject();
   return Object.freeze({
    snapshotId:c.id,bookmarkId:c.bookmark_id,captureMethod:c.capture_method,parserVersion:c.parser_version,
    capturedAt:new Date(c.captured_at).toISOString(),retentionUntil:new Date(c.retention_until).toISOString(),
    coverage:c.coverage,contentTrust:c.content_trust,
    metadata:Object.freeze({title:c.title,description:c.description,author:c.author,publishedAt:c.source_published_at}),
    articleText:c.article_text,truncated:c.truncated,accessScope:'PRIVATE',aiProcessingAuthorized:false,sharingAuthorized:false
   });
  }catch{
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   reject();
  }finally{if(client)client.release();}
 };
}
// Cursor is the last visible snapshot ID, never an unapproved row or raw timestamp.
// Re-authorize the cursor and recover its exact PostgreSQL timestamp on each call.
const BOOKMARK_LOCK="SELECT id FROM bookmarks WHERE id=$1 AND owner_id=$2 FOR UPDATE";
const LIST_FILTER=" FROM content_snapshots c JOIN bookmarks b ON b.id=c.bookmark_id AND b.owner_id=c.owner_id AND b.canonical_url=c.canonical_url WHERE c.bookmark_id=$1 AND c.owner_id=$2 AND c.access_scope='PRIVATE' AND c.rights_status='STORAGE_APPROVED' AND c.retention_until>clock_timestamp()";
const LIST_FIELDS="SELECT c.id,c.canonical_url,c.operation,c.raw_content_sha256,c.final_url_sha256,c.parser_version,c.captured_at,c.captured_at::text AS cursor_stamp,c.retention_until,c.rights_basis,c.rights_reference,c.capture_method,c.coverage,c.content_trust,c.truncated";
const ANCHOR=LIST_FIELDS+LIST_FILTER+" AND c.id=$3 FOR UPDATE OF c";
const CANDIDATES=LIST_FIELDS+LIST_FILTER+" AND ($3::timestamptz IS NULL OR (c.captured_at,c.id)<($3::timestamptz,$4::uuid)) ORDER BY c.captured_at DESC,c.id DESC LIMIT 101 FOR UPDATE OF c";
const FINAL_IDS="SELECT c.id FROM content_snapshots c JOIN bookmarks b ON b.id=c.bookmark_id AND b.owner_id=c.owner_id AND b.canonical_url=c.canonical_url WHERE c.bookmark_id=$1 AND c.owner_id=$2 AND c.id=ANY($3::uuid[]) AND c.access_scope='PRIVATE' AND c.rights_status='STORAGE_APPROVED' AND c.retention_until>clock_timestamp() AND $4::timestamptz>clock_timestamp()";
function createPrivateSnapshotLister({pool,accessTokens,transactionReadPolicy}={}){
 if(typeof pool?.connect!=='function'||typeof accessTokens?.verifyDetailed!=='function'||typeof transactionReadPolicy!=='function')throw TypeError('invalid_snapshot_lister_configuration');
 return async function list(input){
  let client,started=false;
  try{
   const {accessToken,bookmarkId,after=null,limit=20}=input??{};
   if(!isId(bookmarkId)||(after!==null&&!isId(after))||!Number.isInteger(limit)||limit<1||limit>50)reject();
   const a=await accessTokens.verifyDetailed(accessToken);
   if(!isId(a?.userId)||!isId(a?.sessionId)||!Number.isSafeInteger(a?.expiresAt)||a.expiresAt*1000<=Date.now())reject();
   const expires=a.expiresAt*1000,deadline=new Date(expires).toISOString();
   client=await pool.connect();await client.query('BEGIN');started=true;
   await client.query("SET LOCAL lock_timeout='2s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   if((await client.query(OWNER_LOCK,[a.userId])).rowCount!==1)reject();
   const live=async()=>{if((await client.query(LIVE,[a.userId,a.sessionId,deadline])).rowCount!==1)reject();};
   await live();
   if((await client.query(BOOKMARK_LOCK,[bookmarkId,a.userId])).rowCount!==1)reject();
   let releaseDeadline=expires;
   const checkedIds=new Set();
   // Only explicit READ_DENIED is a normal omission. Malformed decisions and
   // provider errors fail the page. Policies must be read-only and lock rights.
   async function allowed(r){
    const retention=new Date(r.retention_until).getTime();
    const rights=await transactionReadPolicy(client,Object.freeze({
     userId:a.userId,sessionId:a.sessionId,bookmarkId,snapshotId:r.id,canonicalUrl:r.canonical_url,
     operation:r.operation,rawContentSha256:r.raw_content_sha256,finalUrlSha256:r.final_url_sha256,parserVersion:r.parser_version,
     capturedAt:new Date(r.captured_at).toISOString(),rightsBasis:r.rights_basis,
     rightsReference:r.rights_reference,retentionUntil:new Date(retention).toISOString()
    }));
    if(rights?.status==='READ_DENIED')return false;
    if(rights?.status!=='READ_APPROVED'||rights.basis!==r.rights_basis||
       rights.reference!==r.rights_reference||!Number.isSafeInteger(rights.expiresAt))reject();
    const until=Math.min(retention,expires,rights.expiresAt);
    if(!Number.isFinite(until)||until<=Date.now())reject();
    releaseDeadline=Math.min(releaseDeadline,until);checkedIds.add(r.id);return true;
   }
   let stamp=null;
   if(after!==null){
    const anchor=await client.query(ANCHOR,[bookmarkId,a.userId,after]);
    if(anchor.rowCount!==1||!await allowed(anchor.rows[0]))reject();
    stamp=anchor.rows[0].cursor_stamp;
   }
   const candidates=await client.query(CANDIDATES,[bookmarkId,a.userId,stamp,after]);
   const data=[];let more=false;
   for(const r of candidates.rows.slice(0,100)){
    if(!await allowed(r))continue;
    if(data.length===limit){more=true;break;}
    data.push(Object.freeze({
     snapshotId:r.id,captureMethod:r.capture_method,parserVersion:r.parser_version,
     capturedAt:new Date(r.captured_at).toISOString(),retentionUntil:new Date(r.retention_until).toISOString(),
     coverage:r.coverage,contentTrust:r.content_trust,truncated:r.truncated
    }));
   }
   // A bounded scan must not falsely claim end of history or expose denied
   // rows as a cursor. Restart/future policy-aware indexing is required.
   if(!more&&candidates.rows.length>100)reject();
   await live();
   if(checkedIds.size){
    const final=await client.query(FINAL_IDS,[bookmarkId,a.userId,[...checkedIds],new Date(releaseDeadline).toISOString()]);
    if(final.rowCount!==checkedIds.size)reject();
   }
   if(Date.now()>=releaseDeadline)reject();
   await client.query('COMMIT');started=false;
   if(Date.now()>=releaseDeadline)reject();
   return Object.freeze({bookmarkId,data:Object.freeze(data),nextCursor:more?data.at(-1).snapshotId:null,
    accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false});
  }catch{
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   reject();
  }finally{if(client)client.release();}
 };
}
module.exports={createPrivateSnapshotReader,createPrivateSnapshotLister,SnapshotReadError};

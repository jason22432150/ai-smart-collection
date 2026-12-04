'use strict';
// Trusted local maintenance only. No scheduler, HTTP route or caller-provided cutoff.
const POLICY=Object.freeze({defaultBatch:250,maxBatch:1000});
class SnapshotRetentionUnavailableError extends Error{
 constructor(){super('snapshot_retention_unavailable');this.name='SnapshotRetentionUnavailableError';}
}
const DELETE_EXPIRED="WITH candidate AS (SELECT id FROM content_snapshots WHERE retention_until<=transaction_timestamp() ORDER BY retention_until,id LIMIT $1 FOR UPDATE SKIP LOCKED) DELETE FROM content_snapshots s USING candidate c WHERE s.id=c.id AND s.retention_until<=transaction_timestamp()";
// Revoked rights are immutable. Match owner, exact canonical URL UTF-8 digest
// and content hash, irrespective of parser version or final URL provenance.
// No rights/parent row locks acquired by maintenance after snapshot locks.
const REVOKED_MATCH="EXISTS (SELECT 1 FROM source_storage_rights r WHERE r.owner_id=s.owner_id AND r.canonical_url_sha256=encode(sha256(convert_to(s.canonical_url,'UTF8')),'hex') AND r.raw_content_sha256=s.raw_content_sha256 AND r.revoked_at IS NOT NULL)";
const DELETE_REVOKED="WITH candidate AS (SELECT s.id FROM content_snapshots s WHERE "+REVOKED_MATCH+" ORDER BY s.id LIMIT $1 FOR UPDATE OF s SKIP LOCKED) DELETE FROM content_snapshots s USING candidate c WHERE s.id=c.id AND "+REVOKED_MATCH;
async function prune(pool,sql,{batchSize=POLICY.defaultBatch}={}){
 if(typeof pool?.connect!=='function'||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>POLICY.maxBatch)throw TypeError('invalid_snapshot_retention_configuration');
 let client,started=false,committing=false;
 try{
  client=await pool.connect();
  await client.query('BEGIN');started=true;
  await client.query("SET LOCAL lock_timeout='1s'");
  await client.query("SET LOCAL statement_timeout='5s'");
  // Dedicated lock namespace, separate from auth retention (304/305).
  const lock=await client.query('SELECT pg_try_advisory_xact_lock(245819,306) AS acquired');
  if(lock?.rowCount!==1||typeof lock.rows?.[0]?.acquired!=='boolean')throw Error('invalid lock result');
  if(!lock.rows[0].acquired){
   await client.query('ROLLBACK');started=false;
   return Object.freeze({outcome:'busy',deleted:0});
  }
  // Only snapshot rows are locked/deleted. Never acquire parent account or
  // bookmark locks after these locks; readers/writers may already hold them.
  const result=await client.query(sql,[batchSize]);
  if(!Number.isSafeInteger(result?.rowCount)||result.rowCount<0||result.rowCount>batchSize)throw Error('invalid deletion count');
  committing=true;await client.query('COMMIT');committing=false;started=false;
  return Object.freeze({outcome:'completed',deleted:result.rowCount});
 }catch{
  if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
  // A failed COMMIT can leave outcome unknown; discard the connection and do
  // not claim a deletion count. A subsequent bounded purge is safe to retry.
  if(committing&&client){try{client.release(true);}catch{}client=null;}
  throw new SnapshotRetentionUnavailableError();
 }finally{if(client)client.release();}
}
const pruneExpiredSnapshots=(pool,options)=>prune(pool,DELETE_EXPIRED,options);
const pruneRevokedSnapshots=(pool,options)=>prune(pool,DELETE_REVOKED,options);
module.exports={pruneExpiredSnapshots,pruneRevokedSnapshots,SnapshotRetentionUnavailableError,SNAPSHOT_RETENTION_POLICY:POLICY};

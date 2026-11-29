'use strict';
// Internal maintenance core. No public endpoint or automatic scheduler.
// Only remove sessions after the entire family is past absolute expiry + grace.
const POLICY=Object.freeze({sessionGraceDays:7,auditRetentionDays:90,defaultBatch:250,maxBatch:1000});
class AuthRetentionUnavailableError extends Error{
  constructor(){super('auth_retention_unavailable');this.name='AuthRetentionUnavailableError';}
}
async function pruneAuthRetention(pool,{batchSize=POLICY.defaultBatch}={}){
  if(!pool||typeof pool.connect!=='function'||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>POLICY.maxBatch)
    throw TypeError('invalid_auth_retention_configuration');
  let client;
  try{
    client=await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='5s'");
    await client.query("SET LOCAL lock_timeout='1s'");
    // Single maintenance transaction across all workers. Never wait for a
    // second maintenance job, and never take an account lock after a row lock.
    const lock=await client.query('SELECT pg_try_advisory_xact_lock(245819,304) AS acquired');
    if(lock.rows[0].acquired!==true){
      await client.query('ROLLBACK');
      return Object.freeze({outcome:'busy',sessionsDeleted:0,auditDeleted:0});
    }
    const sessions=await client.query(
      "WITH candidate AS ("+
      " SELECT s.id FROM auth_sessions s"+
      " WHERE s.expires_at<=transaction_timestamp()-interval '7 days'"+
      " AND NOT EXISTS (SELECT 1 FROM auth_sessions newer WHERE newer.user_id=s.user_id"+
      " AND newer.refresh_family_id=s.refresh_family_id AND newer.expires_at>transaction_timestamp()-interval '7 days')"+
      " ORDER BY s.expires_at,s.id LIMIT $1 FOR UPDATE OF s SKIP LOCKED"+
      ") DELETE FROM auth_sessions s USING candidate c WHERE s.id=c.id",
      [batchSize]);
    // Audit records intentionally have no FK to session/family rows.
    const audit=await client.query(
      "WITH candidate AS (SELECT id FROM auth_security_events"+
      " WHERE occurred_at<=transaction_timestamp()-interval '90 days'"+
      " ORDER BY occurred_at,id LIMIT $1 FOR UPDATE SKIP LOCKED)"+
      " DELETE FROM auth_security_events e USING candidate c WHERE e.id=c.id",
      [batchSize]);
    await client.query('COMMIT');
    return Object.freeze({outcome:'completed',sessionsDeleted:sessions.rowCount,auditDeleted:audit.rowCount});
  }catch{
    if(client){try{await client.query('ROLLBACK');}catch{}}
    throw new AuthRetentionUnavailableError();
  }finally{if(client)client.release();}
}
module.exports={pruneAuthRetention,AuthRetentionUnavailableError,AUTH_RETENTION_POLICY:POLICY};

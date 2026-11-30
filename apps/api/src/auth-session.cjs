'use strict';
/**
 * AUTH-03 internal refresh-session engine.
 * Not an API controller: userId must come from a verified identity.
 */
const {createHash, randomBytes, randomUUID} = require('node:crypto');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class InvalidRefreshSessionError extends Error {
  constructor(){super('invalid_refresh_session');this.name='InvalidRefreshSessionError';}
}
function issueSecret(){return randomBytes(32).toString('base64url');}
function hashRefreshToken(token) {
  if(typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new InvalidRefreshSessionError();
  return createHash('sha256').update(token,'utf8').digest('hex');
}
function validateIssueInput(userId, options){
  if(typeof userId!=='string' || !UUID_PATTERN.test(userId)) throw new InvalidRefreshSessionError();
  const ttlMs=options.ttlMs ?? DEFAULT_TTL_MS;
  const deviceLabel=options.deviceLabel ?? null;
  if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>DEFAULT_TTL_MS)throw new Error('session_ttl_out_of_range');
  if(deviceLabel!==null&&(typeof deviceLabel!=='string'||deviceLabel.length>120))throw new Error('invalid_session_device_label');
  return {ttlMs,deviceLabel};
}
function publicSession(row,token){
  return Object.freeze({
    refreshToken:token, // Only returned once. Never log or persist plaintext.
    sessionId:row.id,
    refreshFamilyId:row.refresh_family_id,
    expiresAt:new Date(row.expires_at).toISOString(),
  });
}
/** Caller MUST first authenticate the user. No public HTTP route uses this. */
async function issueRefreshSession(pool,userId,options={}){
  validateIssueInput(userId,options);
  const c=await pool.connect();
  try{await c.query('BEGIN');const out=await issueRefreshSessionInTransaction(c,userId,options);await c.query('COMMIT');return out;}
  catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}
  finally{c.release();}
}
// Explicit transaction-only entry for credential verification/finalization.
// Obtain account lock first, then use a fresh statement for identity eligibility.
async function issueRefreshSessionInTransaction(pool,userId,options={}){
  const {ttlMs,deviceLabel}=validateIssueInput(userId,options);
  const owner=await pool.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[userId]);
  if(owner.rowCount!==1)throw new InvalidRefreshSessionError();
  const token=issueSecret();
  const result=await pool.query(
    "INSERT INTO auth_sessions (user_id,refresh_token_hash,refresh_family_id,expires_at,device_label) "+
    "SELECT u.id,$2,$3,$4,$5 FROM auth_users u WHERE u.id=$1 AND "+ACTIVE_APPROVED_SQL+" "+
    "RETURNING id,refresh_family_id,expires_at",
    [userId,hashRefreshToken(token),randomUUID(),new Date(Date.now()+ttlMs),deviceLabel]
  );
  if(result.rowCount!==1)throw new InvalidRefreshSessionError();
  return publicSession(result.rows[0],token);
}
// All session mutation paths lock the user before any session row. This
// serializes distinct refresh tokens, logout and password-reset revocation.
async function lockSessionOwner(client,hash){
  const owner=await client.query("SELECT user_id FROM auth_sessions WHERE refresh_token_hash=$1",[hash]);
  if(owner.rowCount!==1)throw new InvalidRefreshSessionError();
  const locked=await client.query("SELECT id FROM auth_users WHERE id=$1 FOR UPDATE",[owner.rows[0].user_id]);
  if(locked.rowCount!==1)throw new InvalidRefreshSessionError();
}
/**
 * One-time 256-bit token rotation.
 * A consumed-token replay revokes the entire family, including successors.
 * Client refresh operations MUST be coalesced to avoid self-revocation.
 */
async function rotateRefreshSession(pool,oldToken,finalize=null){
  // Trusted internal finalizer runs before commit; no external side effects.
  if(finalize!==null&&typeof finalize!=='function')throw TypeError('invalid_session_finalizer');
  const oldHash=hashRefreshToken(oldToken);
  const client=await pool.connect();
  let committed=false;
  try{
    await client.query('BEGIN');
    await lockSessionOwner(client,oldHash);
    const found=await client.query(
      "SELECT s.id,s.user_id,s.refresh_family_id,s.expires_at,s.revoked_at,s.device_label,("+ACTIVE_APPROVED_SQL+") AS eligible,(s.expires_at<=clock_timestamp() OR (s.delivery_deadline IS NOT NULL AND s.delivery_confirmed_at IS NULL AND s.delivery_deadline<=clock_timestamp())) AS expired "+
      "FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id "+
      "WHERE s.refresh_token_hash=$1 FOR UPDATE OF s",
      [oldHash]
    );
    if(found.rowCount!==1)throw new InvalidRefreshSessionError();
    const row=found.rows[0];
    const expired=row.expired;
    if(row.revoked_at||expired||row.eligible!==true){
      await client.query(
        "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,NOW()) WHERE refresh_family_id=$1 AND user_id=$2",
        [row.refresh_family_id,row.user_id]
      );
      // Revocation is security-critical. A failed audit insert must not undo it.
      // A savepoint also clears PostgreSQL's aborted-transaction state.
      await client.query('SAVEPOINT refresh_rejected_audit');
      let auditFailed=false;
      try{await recordSecurityEvent(client,'REFRESH_REJECTED',row.user_id,row.refresh_family_id);}
      catch{await client.query('ROLLBACK TO SAVEPOINT refresh_rejected_audit');auditFailed=true;}
      await client.query('RELEASE SAVEPOINT refresh_rejected_audit');
      await client.query('COMMIT');
      committed=true; // Rejection must not roll back the family revocation.
      if(auditFailed)process.emitWarning('refresh_rejection_audit_unavailable',{code:'AUTH_AUDIT_UNAVAILABLE'});
      throw new InvalidRefreshSessionError();
    }
    const newToken=issueSecret();
    const updated=await client.query(
      "UPDATE auth_sessions SET revoked_at=NOW(),last_used_at=NOW() "+
      "WHERE id=$1 AND revoked_at IS NULL",
      [row.id]
    );
    if(updated.rowCount!==1)throw new InvalidRefreshSessionError();
    const next=await client.query(
      "INSERT INTO auth_sessions (user_id,refresh_token_hash,refresh_family_id,expires_at,device_label) "+
      "VALUES ($1,$2,$3,$4,$5) RETURNING id,refresh_family_id,expires_at",
      [row.user_id,hashRefreshToken(newToken),row.refresh_family_id,row.expires_at,row.device_label]
    );
    await recordSecurityEvent(client,'REFRESH_ROTATED',row.user_id,row.refresh_family_id);
    // Absolute expiry is fixed across rotations. Sign before committing so
    // a failed finalizer cannot strand a rotated refresh token.
    const issued=publicSession(next.rows[0],newToken);
    const result=finalize===null?issued:await finalize(client,issued);
    await client.query('COMMIT');
    committed=true;
    return result;
  }catch(error){
    if(!committed){try{await client.query('ROLLBACK');}catch{}}
    throw error;
  }finally{client.release();}
}
/** Internal family revocation; requires the opaque refresh token itself. */
async function revokeRefreshFamily(pool,token){
  const hash=hashRefreshToken(token);
  const client=await pool.connect();
  let committed=false;
  try{
    await client.query('BEGIN');
    await lockSessionOwner(client,hash);
    const result=await client.query(
      "SELECT refresh_family_id,user_id FROM auth_sessions WHERE refresh_token_hash=$1 FOR UPDATE",
      [hash]
    );
    if(result.rowCount!==1)throw new InvalidRefreshSessionError();
    await client.query(
      "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,NOW()) WHERE refresh_family_id=$1 AND user_id=$2",
      [result.rows[0].refresh_family_id,result.rows[0].user_id]
    );
    await recordSecurityEvent(client,'REFRESH_REVOKED',result.rows[0].user_id,result.rows[0].refresh_family_id);
    await client.query('COMMIT');
    committed=true;
  }catch(error){
    if(!committed){try{await client.query('ROLLBACK');}catch{}}
    throw error;
  }finally{client.release();}
}
module.exports={
  InvalidRefreshSessionError,issueRefreshSession,issueRefreshSessionInTransaction,rotateRefreshSession,
  revokeRefreshFamily,hashRefreshToken,
};

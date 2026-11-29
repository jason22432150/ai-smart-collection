'use strict';
/**
 * AUTH-03 internal refresh-session engine.
 * Not an API controller: userId must come from a verified identity.
 */
const {createHash, randomBytes, randomUUID} = require('node:crypto');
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
  const {ttlMs,deviceLabel}=validateIssueInput(userId,options);
  const token=issueSecret();
  const result=await pool.query(
    "INSERT INTO auth_sessions (user_id,refresh_token_hash,refresh_family_id,expires_at,device_label) "+
    "SELECT id,$2,$3,$4,$5 FROM auth_users WHERE id=$1 AND status='ACTIVE' "+
    "RETURNING id,refresh_family_id,expires_at",
    [userId,hashRefreshToken(token),randomUUID(),new Date(Date.now()+ttlMs),deviceLabel]
  );
  if(result.rowCount!==1)throw new InvalidRefreshSessionError();
  return publicSession(result.rows[0],token);
}
/**
 * One-time 256-bit token rotation.
 * A consumed-token replay revokes the entire family, including successors.
 * Client refresh operations MUST be coalesced to avoid self-revocation.
 */
async function rotateRefreshSession(pool,oldToken){
  const oldHash=hashRefreshToken(oldToken);
  const client=await pool.connect();
  let committed=false;
  try{
    await client.query('BEGIN');
    const found=await client.query(
      "SELECT s.id,s.user_id,s.refresh_family_id,s.expires_at,s.revoked_at,s.device_label,u.status AS user_status "+
      "FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id "+
      "WHERE s.refresh_token_hash=$1 FOR UPDATE OF s",
      [oldHash]
    );
    if(found.rowCount!==1)throw new InvalidRefreshSessionError();
    const row=found.rows[0];
    const expired=new Date(row.expires_at).getTime()<=Date.now();
    if(row.revoked_at||expired||row.user_status!=='ACTIVE'){
      await client.query(
        "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,NOW()) WHERE refresh_family_id=$1",
        [row.refresh_family_id]
      );
      await client.query('COMMIT');
      committed=true; // Rejection must not roll back the family revocation.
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
    await client.query('COMMIT');
    committed=true;
    // Absolute expiry is fixed across rotations.
    return publicSession(next.rows[0],newToken);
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
    const result=await client.query(
      "SELECT refresh_family_id FROM auth_sessions WHERE refresh_token_hash=$1 FOR UPDATE",
      [hash]
    );
    if(result.rowCount!==1)throw new InvalidRefreshSessionError();
    await client.query(
      "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,NOW()) WHERE refresh_family_id=$1",
      [result.rows[0].refresh_family_id]
    );
    await client.query('COMMIT');
    committed=true;
  }catch(error){
    if(!committed){try{await client.query('ROLLBACK');}catch{}}
    throw error;
  }finally{client.release();}
}
module.exports={
  InvalidRefreshSessionError,issueRefreshSession,rotateRefreshSession,
  revokeRefreshFamily,hashRefreshToken,
};

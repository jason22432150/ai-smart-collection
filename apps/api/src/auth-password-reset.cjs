'use strict';
// AUTH-02d internal only. Public routes must rate-limit and never return tokens.
const {createHash,randomBytes}=require('node:crypto');
const {normalizeEmail,hashPassword,InvalidEmailCredentialsError}=require('./auth-email-password.cjs');
const {acceptableNewPassword}=require('./auth-password-policy.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
const DEFAULT_TTL_MS=15*60*1000;
const MAX_TTL_MS=60*60*1000;
class InvalidPasswordResetError extends Error {
  constructor(){super('invalid_password_reset');this.name='InvalidPasswordResetError';}
}
function hashResetToken(token){
  if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token))throw new InvalidPasswordResetError();
  return createHash('sha256').update(token,'utf8').digest('hex');
}
/**
 * Returns null for ineligible addresses or an INTERNAL mail-delivery envelope.
 * Never use the return value to distinguish HTTP responses. No provider linking.
 * Issuing another link does not revoke existing links (unauthenticated DoS).
 */
async function issuePasswordResetToken(pool,input,options={}){
  const ttlMs=options.ttlMs??DEFAULT_TTL_MS;
  if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>MAX_TTL_MS)throw Error('password_reset_ttl_out_of_range');
  let email;
  try{email=normalizeEmail(input);}catch(e){if(e instanceof InvalidEmailCredentialsError)return null;throw e;}
  const token=randomBytes(32).toString('base64url');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const user=await client.query(
      "SELECT u.id FROM auth_users u JOIN auth_identities i ON i.user_id=u.id "+
      "WHERE i.provider='EMAIL' AND i.provider_subject=$1 AND u.primary_email=$1 "+
      "AND u.status='ACTIVE' AND u.email_verified_at IS NOT NULL FOR UPDATE OF u",[email]);
    if(user.rowCount!==1){await client.query('COMMIT');return null;}
    const id=user.rows[0].id;
    const identity=await client.query(
      "SELECT id FROM auth_identities WHERE user_id=$1 AND provider='EMAIL' AND provider_subject=$2 FOR UPDATE",[id,email]);
    if(identity.rowCount!==1){await client.query('COMMIT');return null;}
    const issued=await client.query(
      "INSERT INTO auth_one_time_tokens(user_id,purpose,token_hash,email_snapshot,expires_at) "+
      "VALUES($1,'PASSWORD_RESET',$2,$3,clock_timestamp()+($4::bigint*interval '1 millisecond')) RETURNING expires_at",
      [id,hashResetToken(token),email,ttlMs]);
    await client.query('COMMIT');
    return Object.freeze({token,targetEmail:email,expiresAt:new Date(issued.rows[0].expires_at).toISOString()});
  }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}finally{client.release();}
}
/**
 * Single-use mailbox proof for an existing verified EMAIL identity.
 * No session issuance, no automatic account linking or recovery of OIDC-only users.
 */
async function resetEmailPassword(pool,token,newPassword){
  const tokenHash=hashResetToken(token);
  if(!acceptableNewPassword(newPassword))throw new InvalidPasswordResetError();
  // Cheap preflight: never spend Argon2 memory on nonexistent or expired tokens.
  const preflight=await pool.query(
    "SELECT id FROM auth_one_time_tokens WHERE token_hash=$1 AND purpose='PASSWORD_RESET' "+
    "AND consumed_at IS NULL AND email_snapshot IS NOT NULL AND expires_at>clock_timestamp()",[tokenHash]);
  if(preflight.rowCount!==1)throw new InvalidPasswordResetError();
  const newHash=await hashPassword(newPassword);
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const owner=await client.query("SELECT user_id FROM auth_one_time_tokens WHERE token_hash=$1 AND purpose='PASSWORD_RESET'",[tokenHash]);
    if(owner.rowCount!==1)throw new InvalidPasswordResetError();
    const id=owner.rows[0].user_id;
    const user=await client.query(
      "SELECT id,primary_email,username FROM auth_users WHERE id=$1 AND status='ACTIVE' AND email_verified_at IS NOT NULL FOR UPDATE",[id]);
    if(user.rowCount!==1)throw new InvalidPasswordResetError();
    if(!acceptableNewPassword(newPassword,{email:user.rows[0].primary_email,username:user.rows[0].username}))throw new InvalidPasswordResetError();
    const target=await client.query(
      "SELECT id,email_snapshot FROM auth_one_time_tokens WHERE user_id=$1 AND token_hash=$2 AND purpose='PASSWORD_RESET' "+
      "AND email_snapshot IS NOT NULL AND email_snapshot=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE",
      [id,tokenHash,user.rows[0].primary_email]);
    if(target.rowCount!==1)throw new InvalidPasswordResetError();
    const identity=await client.query(
      "SELECT id FROM auth_identities WHERE user_id=$1 AND provider='EMAIL' AND provider_subject=$2 FOR UPDATE",
      [id,target.rows[0].email_snapshot.toLowerCase()]);
    if(identity.rowCount!==1)throw new InvalidPasswordResetError();
    const updated=await client.query("UPDATE auth_identities SET password_hash=$2 WHERE id=$1 AND provider='EMAIL'",[identity.rows[0].id,newHash]);
    if(updated.rowCount!==1)throw new InvalidPasswordResetError();
    const consumed=await client.query(
      "UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE id=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING id",
      [target.rows[0].id]);
    if(consumed.rowCount!==1)throw new InvalidPasswordResetError();
    // Account-first lock order is shared with refresh rotation and family revocation.
    await client.query("UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE user_id=$1 AND revoked_at IS NULL",[id]);
    await client.query("UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND consumed_at IS NULL",[id]);
    await client.query("UPDATE auth_users SET updated_at=clock_timestamp() WHERE id=$1",[id]);
    await recordSecurityEvent(client,'PASSWORD_RESET',id);
    await client.query('COMMIT');
    return Object.freeze({userId:id});
  }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}finally{client.release();}
}
module.exports={InvalidPasswordResetError,hashResetToken,issuePasswordResetToken,resetEmailPassword};

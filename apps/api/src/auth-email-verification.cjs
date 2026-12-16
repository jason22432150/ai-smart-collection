'use strict';
const {MANUAL_ADMISSION_SQL}=require('./auth-eligibility.cjs');
/**
 * AUTH-02a: internal, single-use email-verification token lifecycle.
 * No public endpoint or email transport is provided.
 * The caller must have ALREADY authenticated the account holder.
 */
const {createHash, randomBytes} = require('node:crypto');

const TOKEN_PATTERN=/^[A-Za-z0-9_-]{43}$/;
const USER_ID_PATTERN=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_TTL_MS=15*60*1000;
const MAX_TTL_MS=60*60*1000;

class InvalidEmailVerificationError extends Error {
  constructor(){super('invalid_email_verification');this.name='InvalidEmailVerificationError';}
}
function hashEmailToken(token){
  if(typeof token!=='string'||!TOKEN_PATTERN.test(token)){
    throw new InvalidEmailVerificationError();
  }
  return createHash('sha256').update(token,'utf8').digest('hex');
}
function createEmailToken(){
  return randomBytes(32).toString('base64url');
}
/**
 * Only call with a verified, authenticated user ID.
 * Returns plaintext token exactly once for an OUT-OF-BAND mailer.
 * Never send it to logs, mobile builds, or public API consumers.
 */
async function issueEmailVerificationToken(pool,userId,options={}){
  if(typeof userId!=='string'||!USER_ID_PATTERN.test(userId)){
    throw new InvalidEmailVerificationError();
  }
  const ttlMs=options.ttlMs ?? DEFAULT_TTL_MS;
  if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>MAX_TTL_MS){
    throw new Error('email_token_ttl_out_of_range');
  }
  const secret=createEmailToken();
  const result=await pool.query(
    "INSERT INTO auth_one_time_tokens (user_id,purpose,token_hash,email_snapshot,expires_at) "+
    "SELECT u.id,'EMAIL_VERIFY',$2,u.primary_email,$3 "+
    "FROM auth_users u WHERE u.id=$1 AND u.status='ACTIVE' "+
    "AND u.primary_email IS NOT NULL AND u.email_verified_at IS NULL AND NOT "+MANUAL_ADMISSION_SQL+" FOR UPDATE OF u "+
    "RETURNING id,expires_at,email_snapshot",
    [userId,hashEmailToken(secret),new Date(Date.now()+ttlMs)]
  );
  if(result.rowCount!==1)throw new InvalidEmailVerificationError();
  const row=result.rows[0];
  return Object.freeze({
    token:secret,
    expiresAt:new Date(row.expires_at).toISOString(),
    targetEmail:row.email_snapshot,
  });
}
/**
 * Private redemption transaction. Account lock precedes token/identity locks.
 * A token cannot verify a different/currently changed email address.
 */
async function redeemEmailVerification(pool,secret,newPasswordHash,newPassword){
  const hash=hashEmailToken(secret);
  const client=await pool.connect();
  let committed=false;
  try{
    await client.query('BEGIN');
    // All verification operations acquire the account lock before token locks.
    // Prevents two different links for one account deadlocking on bulk invalidation.
    const owner=await client.query(
      "SELECT user_id FROM auth_one_time_tokens WHERE token_hash=$1 AND purpose='EMAIL_VERIFY'",[hash]
    );
    if(owner.rowCount!==1)throw new InvalidEmailVerificationError();
    const locked=await client.query("SELECT id FROM auth_users WHERE id=$1 FOR UPDATE",[owner.rows[0].user_id]);
    if(locked.rowCount!==1)throw new InvalidEmailVerificationError();
    const found=await client.query(
      "SELECT t.id,t.user_id,t.email_snapshot,t.expires_at,t.consumed_at,"+
      "u.status,u.email_verified_at,"+MANUAL_ADMISSION_SQL+" AS manual,u.username,u.primary_email "+
      "FROM auth_one_time_tokens t JOIN auth_users u ON u.id=t.user_id "+
      "WHERE t.token_hash=$1 AND t.purpose='EMAIL_VERIFY' FOR UPDATE OF t",
      [hash]
    );
    if(found.rowCount!==1)throw new InvalidEmailVerificationError();
    const row=found.rows[0];
    if(row.manual||row.consumed_at||row.status!=='ACTIVE'||row.email_verified_at||
       !row.email_snapshot||new Date(row.expires_at).getTime()<=Date.now()){
      throw new InvalidEmailVerificationError();
    }
    // The account lock serializes credential changes and FK inserts. Never
    // activate an EMAIL identity with its untrusted pre-verification password.
    const identities=await client.query(
      "SELECT id,provider,provider_subject FROM auth_identities WHERE user_id=$1 FOR UPDATE",
      [row.user_id]
    );
    const emailIdentities=identities.rows.filter(i=>i.provider==='EMAIL');
    if(newPasswordHash===null){
      if(emailIdentities.length!==0)throw new InvalidEmailVerificationError();
    }else{
      // This is first-time EMAIL-only activation, not linking or password reset.
      if(identities.rowCount!==1||emailIdentities.length!==1||
         emailIdentities[0].provider_subject!==row.email_snapshot.toLowerCase()){
        throw new InvalidEmailVerificationError();
      }
      const {acceptableNewPassword}=require('./auth-password-policy.cjs');
      if(!acceptableNewPassword(newPassword,{email:row.primary_email,username:row.username}))throw new InvalidEmailVerificationError();
      const sessions=await client.query("SELECT id FROM auth_sessions WHERE user_id=$1 LIMIT 1",[row.user_id]);
      if(sessions.rowCount!==0)throw new InvalidEmailVerificationError();
      const replaced=await client.query(
        "UPDATE auth_identities SET password_hash=$2 WHERE id=$1 AND provider='EMAIL'",
        [emailIdentities[0].id,newPasswordHash]
      );
      if(replaced.rowCount!==1)throw new InvalidEmailVerificationError();
    }
    const verified=await client.query(
      "UPDATE auth_users SET email_verified_at=NOW(),updated_at=NOW() "+
      "WHERE id=$1 AND primary_email=$2 AND status='ACTIVE' "+
      "AND email_verified_at IS NULL AND EXISTS (SELECT 1 FROM auth_one_time_tokens WHERE id=$3 AND expires_at>clock_timestamp() AND consumed_at IS NULL) RETURNING id,primary_email,email_verified_at",
      [row.user_id,row.email_snapshot,row.id]
    );
    if(verified.rowCount!==1)throw new InvalidEmailVerificationError();
    // Invalidate ALL outstanding verification links for this account.
    await client.query(
      "UPDATE auth_one_time_tokens SET consumed_at=NOW() "+
      "WHERE user_id=$1 AND ($2::boolean OR purpose='EMAIL_VERIFY') AND consumed_at IS NULL",
      [row.user_id,newPasswordHash!==null]
    );
    await client.query('COMMIT');
    committed=true;
    return Object.freeze({
      userId:verified.rows[0].id,
      verifiedEmail:verified.rows[0].primary_email,
      verifiedAt:new Date(verified.rows[0].email_verified_at).toISOString(),
    });
  }catch(error){
    if(!committed){try{await client.query('ROLLBACK');}catch{}}
    throw error;
  }finally{client.release();}
}
/** Non-password identity verification only. Never activate a pending EMAIL credential. */
async function consumeEmailVerificationToken(pool,secret){
  return redeemEmailVerification(pool,secret,null);
}
/**
 * Mailbox holder explicitly chooses the final password. The provisional
 * credential is overwritten in the same transaction as token consumption.
 * No session is issued; rate limiting and trusted mail delivery are required
 * before this internal operation may be exposed.
 */
async function activateEmailAccount(pool,secret,newPassword){
  hashEmailToken(secret);
  // Lazy import keeps token-format-only baseline tests dependency-free.
  const {hashPassword}=require('./auth-email-password.cjs');
  const {acceptableNewPassword}=require('./auth-password-policy.cjs');
  if(!acceptableNewPassword(newPassword))throw new InvalidEmailVerificationError();
  const hash=await hashPassword(newPassword);
  return redeemEmailVerification(pool,secret,hash,newPassword);
}
module.exports={
  InvalidEmailVerificationError,hashEmailToken,
  issueEmailVerificationToken,consumeEmailVerificationToken,activateEmailAccount,
};

'use strict';
const {PASSWORD_ELIGIBLE_SQL}=require('./auth-eligibility.cjs');
// AUTH-03a internal Email sign-in. Do not expose before ACL and HTTP security gates.
const {normalizeEmail,validPassword,verifyPassword,InvalidEmailCredentialsError}=require('./auth-email-password.cjs');
const {issueRefreshSessionInTransaction,InvalidRefreshSessionError}=require('./auth-session.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
class EmailLoginUnavailableError extends Error{
  constructor(){super('email_login_unavailable');this.name='EmailLoginUnavailableError';}
}
/**
 * clientIp must be derived from the trusted transport, not an untrusted header.
 * Rate-limit before lookup or Argon2. Unknown, locked, unverified and wrong
 * credentials produce the same error. No caller-supplied userId is accepted.
 */
async function loginEmailSession(pool,limiter,input,options={},finalize=null){
  // Trusted internal callback only; never derive from HTTP input or options.
  if(finalize!==null&&typeof finalize!=='function')throw TypeError('invalid_session_finalizer');
  if(!limiter||typeof limiter.check!=='function')throw new EmailLoginUnavailableError();
  let email=null;
  try{email=normalizeEmail(input?.email);}catch(e){if(!(e instanceof InvalidEmailCredentialsError))throw e;}
  let admission;
  try{admission=await limiter.check('login',{clientIp:input?.clientIp,subject:email??'invalid-email'});}
  catch{throw new EmailLoginUnavailableError();}
  if(!admission||typeof admission.allowed!=='boolean')throw new EmailLoginUnavailableError();
  if(!admission.allowed||email===null||!validPassword(input?.password))throw new InvalidEmailCredentialsError();
  const password=input.password;
  // KDF outside the transaction, with the existing bounded-work and dummy-hash policy.
  const found=await pool.query(
    "SELECT id,user_id,password_hash FROM auth_identities WHERE provider='EMAIL' AND provider_subject=$1",[email]);
  const proof=found.rows[0];
  const matches=await verifyPassword(password,proof?.password_hash);
  if(!proof||!matches)throw new InvalidEmailCredentialsError();
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    // Account lock precedes all identity and session locks. Password reset
    // holds this same lock before changing the credential or revoking sessions.
    const user=await client.query(
      "SELECT id FROM auth_users u WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' AND "+PASSWORD_ELIGIBLE_SQL+" AND primary_email=$2 FOR UPDATE",
      [proof.user_id,email]);
    if(user.rowCount!==1)throw new InvalidEmailCredentialsError();
    const identity=await client.query(
      "SELECT id FROM auth_identities WHERE id=$1 AND user_id=$2 AND provider='EMAIL' AND provider_subject=$3 AND password_hash=$4 FOR UPDATE",
      [proof.id,proof.user_id,email,proof.password_hash]);
    if(identity.rowCount!==1)throw new InvalidEmailCredentialsError();
    // Same client/transaction, never issue a session using a detached user ID.
    let session;
    try{session=await issueRefreshSessionInTransaction(client,proof.user_id,options);}catch(e){if(e instanceof InvalidRefreshSessionError)throw new InvalidEmailCredentialsError();throw e;}
    await client.query("UPDATE auth_identities SET last_used_at=clock_timestamp() WHERE id=$1",[proof.id]);
    await recordSecurityEvent(client,'EMAIL_LOGIN',proof.user_id,session.refreshFamilyId);
    const issued=Object.freeze({userId:proof.user_id,...session});
    const result=finalize===null?issued:await finalize(client,issued);
    await client.query('COMMIT');
    return result;
  }catch(error){try{await client.query('ROLLBACK');}catch{}throw error;}
  finally{client.release();}
}
module.exports={loginEmailSession,EmailLoginUnavailableError};

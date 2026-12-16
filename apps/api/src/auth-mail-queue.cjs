'use strict';
const {MANUAL_ADMISSION_SQL}=require('./auth-eligibility.cjs');
// Internal only: no HTTP routes, no automatically running worker.
const {randomBytes,randomUUID,createCipheriv,createDecipheriv}=require('node:crypto');
const {normalizeEmail,InvalidEmailCredentialsError}=require('./auth-email-password.cjs');
const {hashEmailToken}=require('./auth-email-verification.cjs');
const {issuePasswordResetToken}=require('./auth-password-reset.cjs');
const ACTIONS=Object.freeze({EMAIL_VERIFY:'verifyResend',PASSWORD_RESET:'passwordForgot'});
const ACK=Object.freeze({accepted:true});
const LIMIT=1000;
class AuthMailQueueUnavailableError extends Error{
  constructor(){super('auth_mail_queue_unavailable');this.name='AuthMailQueueUnavailableError';}
}
function createAuthMailQueue({pool,limiter,mailer,encryptionKey}={}){
  if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||
     !limiter||typeof limiter.check!=='function'||!mailer||typeof mailer.send!=='function'||
     !Buffer.isBuffer(encryptionKey)||encryptionKey.length!==32)throw TypeError('invalid_auth_mail_queue_configuration');
  const key=Buffer.from(encryptionKey);
  const aad=(id,purpose)=>Buffer.from('auth-mail-request:v1:'+id+':'+purpose,'utf8');
  function encrypt(id,purpose,email){
    const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(aad(id,purpose));
    const ciphertext=Buffer.concat([cipher.update(email,'utf8'),cipher.final()]);
    return Buffer.concat([nonce,cipher.getAuthTag(),ciphertext]);
  }
  function decrypt(row){
    const data=row.encrypted_email;
    const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
    decipher.setAAD(aad(row.id,row.purpose));decipher.setAuthTag(data.subarray(12,28));
    return normalizeEmail(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8'));
  }
  // Known and unknown valid emails take exactly the same enqueue path.
  // No account query, token generation, or SMTP operation in the requester.
  async function request(purpose,{email,clientIp}={}){
    if(!Object.hasOwn(ACTIONS,purpose))throw TypeError('invalid_auth_mail_purpose');
    let normalized=null;
    try{normalized=normalizeEmail(email);}catch(e){if(!(e instanceof InvalidEmailCredentialsError))throw e;}
    try{
      const result=await limiter.check(ACTIONS[purpose],{clientIp,subject:normalized??'invalid-email'});
      if(!result||typeof result.allowed!=='boolean')throw new AuthMailQueueUnavailableError();
      if(!result.allowed||normalized===null)return ACK;
      const id=randomUUID(),payload=encrypt(id,purpose,normalized);
      const client=await pool.connect();
      try{
        await client.query('BEGIN');
        // Serialize enqueue admission across workers; never let overload grow the table unbounded.
        await client.query('SELECT pg_advisory_xact_lock(245819,203)');
        await client.query('DELETE FROM auth_mail_requests WHERE expires_at<=clock_timestamp()');
        const count=await client.query('SELECT count(*)::int AS n FROM auth_mail_requests');
        if(count.rows[0].n>=LIMIT)throw new AuthMailQueueUnavailableError();
        await client.query('INSERT INTO auth_mail_requests(id,purpose,encrypted_email) VALUES($1,$2,$3)',[id,purpose,payload]);
        await client.query('COMMIT');
      }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}finally{client.release();}
      return ACK;
    }catch{throw new AuthMailQueueUnavailableError();}
  }
  async function issueVerificationForEmail(email){
    const token=randomBytes(32).toString('base64url');
    // Bind identity and recipient in the same statement under the account lock.
    // Unverified EMAIL-only accounts without sessions are eligible.
    const result=await pool.query(
      "INSERT INTO auth_one_time_tokens(user_id,purpose,token_hash,email_snapshot,expires_at) "+
      "SELECT u.id,'EMAIL_VERIFY',$2,u.primary_email,clock_timestamp()+interval '15 minutes' "+
      "FROM auth_users u JOIN auth_identities i ON i.user_id=u.id "+
      "WHERE u.status='ACTIVE' AND u.email_verified_at IS NULL AND NOT "+MANUAL_ADMISSION_SQL+" AND u.primary_email=$1 "+
      "AND i.provider='EMAIL' AND i.provider_subject=$1 "+
      "AND NOT EXISTS(SELECT 1 FROM auth_identities other WHERE other.user_id=u.id AND other.id<>i.id) "+
      "AND NOT EXISTS(SELECT 1 FROM auth_sessions s WHERE s.user_id=u.id) FOR UPDATE OF u "+
      "RETURNING email_snapshot,expires_at",[email,hashEmailToken(token)]);
    if(result.rowCount!==1)return null;
    return {token,targetEmail:result.rows[0].email_snapshot,expiresAt:new Date(result.rows[0].expires_at).toISOString()};
  }
  let running=false;
  // Claim by atomic DELETE before issuing token or sending. At-most-once
  // processing: a crash/ambiguous SMTP result is not retried automatically.
  async function runOnce(purpose=null){
    if(purpose!==null&&!Object.hasOwn(ACTIONS,purpose))throw TypeError('invalid_auth_mail_purpose');
    if(running)return Object.freeze({outcome:'busy'});
    running=true;
    try{
      await pool.query('DELETE FROM auth_mail_requests WHERE expires_at<=clock_timestamp()');
      const claim=await pool.query(
        "WITH candidate AS (SELECT id FROM auth_mail_requests WHERE expires_at>clock_timestamp() AND ($1::text IS NULL OR purpose=$1) "+
        "ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) "+
        "DELETE FROM auth_mail_requests q USING candidate c WHERE q.id=c.id RETURNING q.id,q.purpose,q.encrypted_email,q.expires_at",[purpose]);
      if(claim.rowCount===0)return Object.freeze({outcome:'empty'});
      const row=claim.rows[0];
      if(new Date(row.expires_at).getTime()<=Date.now())return Object.freeze({outcome:'discarded'});
      let email;
      try{email=decrypt(row);}catch{return Object.freeze({outcome:'discarded'});}
      const envelope=row.purpose==='EMAIL_VERIFY'?await issueVerificationForEmail(email):await issuePasswordResetToken(pool,email);
      if(!envelope)return Object.freeze({outcome:'ineligible'});
      // Never expose raw token, recipient, SMTP response or backend exception.
      try{
        const result=await mailer.send(row.purpose,envelope);
        return Object.freeze({outcome:result?.accepted===true?'accepted':'unconfirmed'});
      }catch{return Object.freeze({outcome:'unconfirmed'});}
    }catch{throw new AuthMailQueueUnavailableError();}
    finally{running=false;}
  }
  return Object.freeze({request,runOnce});
}
module.exports={createAuthMailQueue,AuthMailQueueUnavailableError};

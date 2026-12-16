'use strict';
const {PASSWORD_ELIGIBLE_SQL}=require('./auth-eligibility.cjs');
// Authenticated password change. Never perform a slow KDF under account locks.
const {verifyPassword,hashPassword}=require('./auth-email-password.cjs');
const {validPassword,acceptableNewPassword}=require('./auth-password-policy.cjs');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
class PasswordChangeRejectedError extends Error{constructor(){super('password_change_rejected');this.name='PasswordChangeRejectedError';}}
class PasswordChangeUnavailableError extends Error{constructor(){super('password_change_unavailable');this.name='PasswordChangeUnavailableError';}}
const reject=()=>{throw new PasswordChangeRejectedError();};
const unavailable=()=>{throw new PasswordChangeUnavailableError();};
function createPasswordChangeService({pool,accessTokens,limiter}={}){
 if(typeof pool?.query!=='function'||typeof pool?.connect!=='function'||typeof accessTokens?.verifyDetailed!=='function'||typeof limiter?.check!=='function')throw TypeError('invalid_password_change_configuration');
 async function actor(token){
  try{
   const p=await accessTokens.verifyDetailed(token);
   if(!p?.userId||!p.sessionId||!Number.isSafeInteger(p.expiresAt))return reject();
   return p;
  }catch(e){if(e instanceof InvalidAccessTokenError||e instanceof PasswordChangeRejectedError)return reject();return unavailable();}
 }
 async function change(input){
  const p=await actor(input?.accessToken);
  let budget;
  try{budget=await limiter.check('passwordChange',{clientIp:input?.clientIp,subject:p.userId});}catch{return unavailable();}
  if(typeof budget?.allowed!=='boolean')return unavailable();
  if(!budget.allowed||!validPassword(input?.currentPassword)||!acceptableNewPassword(input?.newPassword)||input.currentPassword===input.newPassword)return reject();
  let candidate,matched,newHash;
  try{
   const q=await pool.query("SELECT i.id,i.password_hash,u.primary_email,u.username FROM auth_identities i JOIN auth_users u ON u.id=i.user_id WHERE i.user_id=$1 AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text AND "+PASSWORD_ELIGIBLE_SQL+" AND u.status='ACTIVE' AND u.admission_status='APPROVED'",[p.userId]);
   candidate=q.rowCount===1?q.rows[0]:null;
   matched=await verifyPassword(input.currentPassword,candidate?.password_hash);
   if(!candidate||!matched||!acceptableNewPassword(input.newPassword,{email:candidate.primary_email,username:candidate.username}))return reject();
   newHash=await hashPassword(input.newPassword);
  }catch(e){if(e instanceof PasswordChangeRejectedError)throw e;return unavailable();}
  const fresh=await actor(input.accessToken);
  if(fresh.userId!==p.userId||fresh.sessionId!==p.sessionId)return reject();
  let c;
  try{
   c=await pool.connect();await c.query('BEGIN');
   await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
   const u=await c.query("SELECT id,primary_email,username FROM auth_users u WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' AND "+PASSWORD_ELIGIBLE_SQL+" FOR UPDATE",[p.userId]);
   if(u.rowCount!==1||!u.rows[0].primary_email||!acceptableNewPassword(input.newPassword,{email:u.rows[0].primary_email,username:u.rows[0].username}))return reject();
   const s=await c.query("SELECT refresh_family_id FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND to_timestamp($3)>clock_timestamp() AND (delivery_deadline IS NULL OR delivery_confirmed_at IS NOT NULL) FOR UPDATE",[p.sessionId,p.userId,fresh.expiresAt]);
   if(s.rowCount!==1)return reject();
   const updated=await c.query("UPDATE auth_identities SET password_hash=$5 WHERE id=$1 AND user_id=$2 AND provider='EMAIL' AND provider_subject=$3 AND password_hash=$4 RETURNING id",[candidate.id,p.userId,u.rows[0].primary_email,candidate.password_hash,newHash]);
   if(updated.rowCount!==1)return reject();
   await c.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",[p.userId]);
   await c.query("UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND consumed_at IS NULL",[p.userId]);
   await c.query("DELETE FROM auth_reauth_grants WHERE user_id=$1",[p.userId]);
   await c.query("DELETE FROM auth_email_link_challenges WHERE user_id=$1",[p.userId]);
   await c.query("UPDATE auth_users SET updated_at=clock_timestamp() WHERE id=$1",[p.userId]);
   await recordSecurityEvent(c,'PASSWORD_CHANGED',p.userId,s.rows[0].refresh_family_id);
   await c.query('COMMIT');
   return Object.freeze({accepted:true,requiresLogin:true});
  }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof PasswordChangeRejectedError)throw e;return unavailable();}
  finally{if(c)c.release();}
 }
 return Object.freeze({change});
}
module.exports={createPasswordChangeService,PasswordChangeRejectedError,PasswordChangeUnavailableError};

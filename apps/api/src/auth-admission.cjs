'use strict';
// Trusted operator primitives only, not an authenticated HTTP admin interface.
const {IDENTITY_ELIGIBILITY_SQL}=require('./auth-eligibility.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class AdmissionRejectedError extends Error{constructor(){super('admission_rejected');this.name='AdmissionRejectedError';}}
class AdmissionUnavailableError extends Error{constructor(){super('admission_unavailable');this.name='AdmissionUnavailableError';}}
async function changeAdmission(pool,userId,next){
  if(typeof userId!=='string'||!UUID.test(userId)||!['APPROVED','SUSPENDED'].includes(next))throw new AdmissionRejectedError();
  let c;
  try{
    c=await pool.connect();await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
    const owner=await c.query("SELECT id,status,admission_status FROM auth_users WHERE id=$1 FOR UPDATE",[userId]);
    if(owner.rowCount!==1||owner.rows[0].status==='DELETION_PENDING')throw new AdmissionRejectedError();
    if(next==='APPROVED'){
      // Approval is not credential verification and cannot unlock a locked account.
      const eligible=await c.query("SELECT u.id FROM auth_users u WHERE u.id=$1 AND u.status='ACTIVE' AND "+IDENTITY_ELIGIBILITY_SQL,[userId]);
      if(eligible.rowCount!==1)throw new AdmissionRejectedError();
    }
    if(owner.rows[0].admission_status!==next){
      await c.query("UPDATE auth_users SET admission_status=$2,updated_at=clock_timestamp() WHERE id=$1",[userId,next]);
      // Revoke on both transitions. Resuming never resurrects old tokens.
      await c.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",[userId]);
      await recordSecurityEvent(c,next==='APPROVED'?'ADMISSION_APPROVED':'ADMISSION_SUSPENDED',userId);
    }
    await c.query('COMMIT');return Object.freeze({userId,admissionStatus:next});
  }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof AdmissionRejectedError)throw e;throw new AdmissionUnavailableError();}
  finally{if(c)c.release();}
}
const approveAccount=(pool,userId)=>changeAdmission(pool,userId,'APPROVED');
const suspendAccount=(pool,userId)=>changeAdmission(pool,userId,'SUSPENDED');
// Operator-only security operation. The account lock precedes every session
// update, matching login, refresh, password changes and admission transitions.
async function revokeAccountSessions(pool,userId){
 if(typeof userId!=='string'||!UUID.test(userId))throw new AdmissionRejectedError();
 let c;
 try{
  c=await pool.connect();await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
  const owner=await c.query("SELECT id FROM auth_users WHERE id=$1 AND status<>'DELETION_PENDING' FOR UPDATE",[userId]);
  if(owner.rowCount!==1)throw new AdmissionRejectedError();
  const changed=await c.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL',[userId]);
  if(changed.rowCount>0)await recordSecurityEvent(c,'OPERATOR_SESSIONS_REVOKED',userId);
  await c.query('COMMIT');return Object.freeze({userId,revokedSessions:changed.rowCount});
 }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof AdmissionRejectedError)throw e;throw new AdmissionUnavailableError();}
 finally{if(c)c.release();}
}
module.exports={approveAccount,suspendAccount,revokeAccountSessions,AdmissionRejectedError,AdmissionUnavailableError};

'use strict';
// Internal operator and trusted admission primitives. No HTTP/admin API.
// Manual invitations have separate redemption logic, never a verified mailbox.
const {randomBytes,createHash}=require('node:crypto');
const {normalizeEmail}=require('./auth-email-password.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_TTL=86400,MAX_TTL=604800;
class InvitationRejectedError extends Error{
  constructor(){super('invitation_rejected');this.name='InvitationRejectedError';}
}
class InvitationUnavailableError extends Error{
  constructor(){super('invitation_unavailable');this.name='InvitationUnavailableError';}
}
function target(input){
  if(!['EMAIL','GOOGLE'].includes(input?.provider))throw new InvitationRejectedError();
  let email;try{email=normalizeEmail(input.email);}catch{throw new InvitationRejectedError();}
  return {email,provider:input.provider};
}
function tokenHash(token){
  if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)throw new InvitationRejectedError();
  return createHash('sha256').update(token,'ascii').digest('hex');
}
// Operator only. Deliver the secret privately exactly once. No logs.
async function issueInvitation(pool,input,{ttlSeconds=DEFAULT_TTL}={}){
  const manual=input?.provider==='MANUAL';
  const {email}=target(manual?{...input,provider:'EMAIL'}:input),provider=input.provider;
  if(!Number.isSafeInteger(ttlSeconds)||ttlSeconds<60||ttlSeconds>(manual?3600:MAX_TTL))throw new InvitationRejectedError();
  const token=randomBytes(32).toString('base64url');
  try{
    const result=await pool.query(
      "INSERT INTO auth_invitations(token_hash,target_email,provider,created_at,expires_at) VALUES($1,$2,$3,statement_timestamp(),statement_timestamp()+($4::int*interval '1 second')) RETURNING id,expires_at",
      [tokenHash(token),email,provider,ttlSeconds]);
    return Object.freeze({id:result.rows[0].id,token,provider,email,expiresAt:new Date(result.rows[0].expires_at).toISOString()});
  }catch{throw new InvitationUnavailableError();}
}
// Operator only. Idempotent; cannot revoke consumed invitations or accounts.
async function revokeInvitation(pool,id){
  if(typeof id!=='string'||!UUID.test(id))throw new InvitationRejectedError();
  try{await pool.query("UPDATE auth_invitations SET revoked_at=clock_timestamp() WHERE id=$1 AND consumed_at IS NULL AND revoked_at IS NULL",[id]);}
  catch{throw new InvitationUnavailableError();}
  return Object.freeze({accepted:true});
}
// Preflight is NOT authority; it is only an admission hint before expensive work.
async function checkInvitation(pool,token,input){
  const hash=tokenHash(token),{email,provider}=target(input);
  try{
    const found=await pool.query("SELECT id FROM auth_invitations WHERE token_hash=$1 AND target_email=$2 AND provider=$3 AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at>clock_timestamp()",[hash,email,provider]);
    return found.rowCount===1;
  }catch{throw new InvitationUnavailableError();}
}
// Trusted caller holds account lock, or just created account in SAME transaction.
// verifiedEmail must come from completed mailbox proof or validated Google ID token;
// never from callback JSON. Caller must roll back account creation if this rejects.
async function redeemInvitation(client,token,{provider,verifiedEmail,userId}={}){
  const hash=tokenHash(token),{email}=target({provider,email:verifiedEmail});
  if(typeof userId!=='string'||!UUID.test(userId))throw new InvitationRejectedError();
  let result;
  try{
    result=await client.query(
      "UPDATE auth_invitations SET consumed_at=clock_timestamp(),redeemed_user_id=$4 "+
      "WHERE token_hash=$1 AND target_email=$2 AND provider=$3 AND revoked_at IS NULL AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING id",
      [hash,email,provider,userId]);
  }catch{throw new InvitationUnavailableError();}
  if(result.rowCount!==1)throw new InvitationRejectedError();
  const admitted=await client.query("UPDATE auth_users SET admission_status='APPROVED',updated_at=clock_timestamp() WHERE id=$1 AND status='ACTIVE' AND admission_status='PENDING' RETURNING id",[userId]);
  if(admitted.rowCount!==1)throw new InvitationRejectedError();
  return Object.freeze({invitationId:result.rows[0].id});
}
module.exports={issueInvitation,revokeInvitation,checkInvitation,redeemInvitation,InvitationRejectedError,InvitationUnavailableError};

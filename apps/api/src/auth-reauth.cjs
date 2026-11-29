'use strict';
// Internal Email reauthentication for a future explicit Google link operation.
// No public route and no identity mutation. Callers are trusted server services.
const {randomBytes,createHash}=require('node:crypto');
const {validPassword,verifyPassword}=require('./auth-email-password.cjs');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class ReauthRejectedError extends Error{constructor(){super('reauth_rejected');this.name='ReauthRejectedError';}}
class ReauthUnavailableError extends Error{constructor(){super('reauth_unavailable');this.name='ReauthUnavailableError';}}
const validId=id=>typeof id==='string'&&UUID.test(id);
function hashGrant(token){
  if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)throw new ReauthRejectedError();
  return createHash('sha256').update(token,'ascii').digest('hex');
}
function checkProof(proof){
  if(!validId(proof?.userId)||!validId(proof?.sessionId))throw new ReauthRejectedError();
}
async function lockActor(c,proof){
  checkProof(proof);
  const owner=await c.query("SELECT id,primary_email FROM auth_users WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' AND email_verified_at IS NOT NULL FOR UPDATE",[proof.userId]);
  if(owner.rowCount!==1||!owner.rows[0].primary_email)throw new ReauthRejectedError();
  const session=await c.query("SELECT id,expires_at FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND (delivery_deadline IS NULL OR delivery_confirmed_at IS NOT NULL) FOR UPDATE",[proof.sessionId,proof.userId]);
  if(session.rowCount!==1)throw new ReauthRejectedError();
  return {email:owner.rows[0].primary_email,expiresAt:session.rows[0].expires_at};
}
function createEmailReauthService({pool,accessTokens,limiter}={}){
  if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||!accessTokens||typeof accessTokens.verify!=='function'||!limiter||typeof limiter.check!=='function')throw TypeError('invalid_reauth_configuration');
  const verify=accessTokens.verify.bind(accessTokens);
  async function issueLinkGoogle(input){
    let proof;
    try{proof=await verify(input?.accessToken);}
    catch(e){if(e instanceof InvalidAccessTokenError)throw new ReauthRejectedError();throw new ReauthUnavailableError();}
    checkProof(proof);
    let allowed;
    try{allowed=await limiter.check('reauthEmail',{clientIp:input?.clientIp,subject:proof.userId});}
    catch{throw new ReauthUnavailableError();}
    if(!allowed||typeof allowed.allowed!=='boolean')throw new ReauthUnavailableError();
    if(!allowed.allowed||!validPassword(input?.password))throw new ReauthRejectedError();
    let candidate,matched;
    try{
      const found=await pool.query("SELECT i.id,i.password_hash FROM auth_identities i JOIN auth_users u ON u.id=i.user_id WHERE i.user_id=$1 AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text AND u.email_verified_at IS NOT NULL AND u.status='ACTIVE' AND u.admission_status='APPROVED'",[proof.userId]);
      candidate=found.rowCount===1?found.rows[0]:null;
      matched=await verifyPassword(input.password,candidate?.password_hash);
    }catch{throw new ReauthUnavailableError();}
    if(!candidate||!matched)throw new ReauthRejectedError();
    const token=randomBytes(32).toString('base64url');
    let c;
    try{
      c=await pool.connect();await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
      const actor=await lockActor(c,proof);
      const current=await c.query("SELECT id FROM auth_identities WHERE id=$1 AND user_id=$2 AND provider='EMAIL' AND provider_subject=$3 AND password_hash=$4 FOR UPDATE",[candidate.id,proof.userId,actor.email,candidate.password_hash]);
      if(current.rowCount!==1)throw new ReauthRejectedError();
      // Replace only the same session/purpose grant. Other devices are isolated.
      const row=await c.query("WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS t) INSERT INTO auth_reauth_grants(session_id,purpose,user_id,identity_id,token_hash,created_at,expires_at) SELECT $1,'LINK_GOOGLE',$2,$3,$4,stamp.t,LEAST($5::timestamptz,stamp.t+interval '5 minutes') FROM stamp WHERE $5::timestamptz>stamp.t ON CONFLICT(session_id,purpose) DO UPDATE SET user_id=EXCLUDED.user_id,identity_id=EXCLUDED.identity_id,token_hash=EXCLUDED.token_hash,created_at=EXCLUDED.created_at,expires_at=EXCLUDED.expires_at RETURNING expires_at",[proof.sessionId,proof.userId,candidate.id,hashGrant(token),actor.expiresAt]);
      if(row.rowCount!==1)throw new ReauthRejectedError();
      await c.query('COMMIT');
      return Object.freeze({grant:token,expiresAt:new Date(row.rows[0].expires_at).toISOString()});
    }catch(e){
      if(c){try{await c.query('ROLLBACK');}catch{}}
      if(e instanceof ReauthRejectedError)throw e;throw new ReauthUnavailableError();
    }finally{if(c)c.release();}
  }
  return Object.freeze({issueLinkGoogle});
}
// Must be invoked within the SAME transaction as the eventual link mutation.
// proof MUST originate from accessTokens.verify, not request JSON. Future
// linking takes target subject advisory lock BEFORE calling this function.
async function consumeLinkGoogleGrant(c,proof,grant){
  const hash=hashGrant(grant);
  const actor=await lockActor(c,proof);
  const found=await c.query("DELETE FROM auth_reauth_grants g USING auth_identities i WHERE g.session_id=$1 AND g.user_id=$2 AND g.purpose='LINK_GOOGLE' AND g.token_hash=$3 AND g.expires_at>clock_timestamp() AND i.id=g.identity_id AND i.user_id=g.user_id AND i.provider='EMAIL' AND i.provider_subject=$4 RETURNING g.identity_id",[proof.sessionId,proof.userId,hash,actor.email]);
  if(found.rowCount!==1)throw new ReauthRejectedError();
  return Object.freeze({userId:proof.userId,sessionId:proof.sessionId,identityId:found.rows[0].identity_id});
}
module.exports={createEmailReauthService,consumeLinkGoogleGrant,ReauthRejectedError,ReauthUnavailableError};

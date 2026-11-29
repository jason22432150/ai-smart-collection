'use strict';
// Only called with a trusted provider service that consumes an actual OIDC attempt.
// Never expose a raw provider/subject -> session issuance endpoint.
const {randomBytes}=require('node:crypto');
const {issueRefreshSession}=require('./auth-session.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
const {redeemInvitation,InvitationRejectedError}=require('./auth-invitations.cjs');
const {normalizeEmail}=require('./auth-email-password.cjs');
class OidcLoginRejectedError extends Error{
  constructor(){super('oidc_login_rejected');this.name='OidcLoginRejectedError';}
}
class OidcLoginUnavailableError extends Error{
  constructor(){super('oidc_login_unavailable');this.name='OidcLoginUnavailableError';}
}
const validSubject=value=>typeof value==='string'&&value.length>=1&&value.length<=255&&/^[\x21-\x7e]+$/.test(value);
async function loginOidcSession(pool,provider,service,input,options,finalize){
  if(provider!=='GOOGLE'||!service||typeof service.complete!=='function'||typeof finalize!=='function')throw new OidcLoginRejectedError();
  // Provider HTTP and signature validation outside transaction; do not accept
  // subject, email, userId, or a preconstructed proof from caller input.
  const proof=await service.complete({code:input?.code,state:input?.state,clientBinding:input?.clientBinding,clientIp:input?.clientIp});
  if(proof?.provider!==provider||!validSubject(proof.subject))throw new OidcLoginRejectedError();
  const subject=proof.subject;
  let client;
  try{
    client=await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL statement_timeout='5s'");
    // Subject advisory lock BEFORE account lock. All future provider-link
    // operations must share this order; unique constraint is final backstop.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 404))",['oidc:'+provider+':'+subject]);
    const found=await client.query('SELECT id,user_id FROM auth_identities WHERE provider=$1 AND provider_subject=$2',[provider,subject]);
    let userId,identityId;
    if(found.rowCount===0){
      // New Google accounts require an invitation AND authoritative verified email.
      if(typeof proof.verifiedEmail!=='string'||typeof input?.invitationToken!=='string')throw new OidcLoginRejectedError();
      let verifiedEmail;try{verifiedEmail=normalizeEmail(proof.verifiedEmail);}catch{throw new OidcLoginRejectedError();}
      // Independent account. No email matching, demo ownership or data migration.
      const user=await client.query("INSERT INTO auth_users(username) VALUES($1) RETURNING id",['user_'+randomBytes(12).toString('hex')]);
      userId=user.rows[0].id;
      const identity=await client.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,$2,$3) RETURNING id",[userId,provider,subject]);
      identityId=identity.rows[0].id;
      await redeemInvitation(client,input.invitationToken,{provider,verifiedEmail,userId});
    }else if(found.rowCount===1){
      userId=found.rows[0].user_id;identityId=found.rows[0].id;
      const owner=await client.query("SELECT id FROM auth_users WHERE id=$1 AND status='ACTIVE' FOR UPDATE",[userId]);
      if(owner.rowCount!==1)throw new OidcLoginRejectedError();
      const identity=await client.query("SELECT id FROM auth_identities WHERE id=$1 AND user_id=$2 AND provider=$3 AND provider_subject=$4 FOR UPDATE",[identityId,userId,provider,subject]);
      if(identity.rowCount!==1)throw new OidcLoginRejectedError();
      // Legacy rows are not automatically admitted. Explicit operator approval
      // is a future separate gate; invitation evidence is the current rule.
      const admitted=await client.query('SELECT id FROM auth_invitations WHERE redeemed_user_id=$1 AND consumed_at IS NOT NULL LIMIT 1',[userId]);
      if(admitted.rowCount!==1)throw new OidcLoginRejectedError();
    }else throw new OidcLoginUnavailableError();
    const session=await issueRefreshSession(client,userId,options);
    await client.query("UPDATE auth_identities SET last_used_at=clock_timestamp() WHERE id=$1",[identityId]);
    await recordSecurityEvent(client,provider+'_LOGIN',userId,session.refreshFamilyId);
    const result=await finalize(client,Object.freeze({userId,...session}));
    await client.query('COMMIT');
    return result;
  }catch(e){
    if(client){try{await client.query('ROLLBACK');}catch{}}
    if(e instanceof OidcLoginRejectedError||e instanceof InvitationRejectedError)throw new OidcLoginRejectedError();
    throw new OidcLoginUnavailableError();
  }finally{if(client)client.release();}
}
module.exports={loginOidcSession,OidcLoginRejectedError,OidcLoginUnavailableError};

'use strict';
// Internal private enrollment only. No HTTP, no raw verification code returned.
const {randomBytes,createHash}=require('node:crypto');
const {normalizeEmail,hashPassword}=require('./auth-email-password.cjs');
const {acceptableNewPassword}=require('./auth-password-policy.cjs');
const {redeemInvitation,InvitationRejectedError}=require('./auth-invitations.cjs');
class InvitedEmailRejectedError extends Error{
  constructor(){super('invited_email_rejected');this.name='InvitedEmailRejectedError';}
}
class InvitedEmailUnavailableError extends Error{
  constructor(){super('invited_email_unavailable');this.name='InvitedEmailUnavailableError';}
}
function digest(token){
  if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)return null;
  return createHash('sha256').update(token,'ascii').digest('hex');
}
const validInvite="i.token_hash=$1 AND i.target_email=$2 AND i.provider='EMAIL' AND i.revoked_at IS NULL AND i.consumed_at IS NULL AND i.expires_at>clock_timestamp()";
const validManual="i.token_hash=$1 AND i.target_email=$2 AND i.provider='MANUAL' AND i.revoked_at IS NULL AND i.consumed_at IS NULL AND i.expires_at>clock_timestamp()";
function createInvitedEmailService({pool,limiter,mailer,manual=false}={}){
  if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||!limiter||typeof limiter.check!=='function'||(manual===true?mailer!=null:manual!==false||typeof mailer?.send!=='function'))throw TypeError('invalid_invited_email_configuration');
  async function admission(action,input){
    let email=null;try{email=normalizeEmail(input?.email);}catch{}
    let admitted;
    try{admitted=await limiter.check(action,{clientIp:input?.clientIp,subject:email??'invalid-email'});}
    catch{throw new InvitedEmailUnavailableError();}
    if(!admitted||typeof admitted.allowed!=='boolean')throw new InvitedEmailUnavailableError();
    const hash=digest(input?.invitationToken);
    if(!admitted.allowed||!email||!hash)throw new InvitedEmailRejectedError();
    return {email,hash};
  }
  async function transaction(fn){
    let c;
    try{
      c=await pool.connect();await c.query('BEGIN');
      await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
      const result=await fn(c);await c.query('COMMIT');return result;
    }catch(e){
      if(c){try{await c.query('ROLLBACK');}catch{}}
      if(e instanceof InvitedEmailRejectedError||e instanceof InvitationRejectedError||e.code==='23505')throw new InvitedEmailRejectedError();
      throw new InvitedEmailUnavailableError();
    }finally{if(c)c.release();}
  }
  async function lockInvite(c,hash,email){
    const row=await c.query("SELECT i.id,i.expires_at FROM auth_invitations i WHERE "+validInvite+" FOR UPDATE OF i",[hash,email]);
    if(row.rowCount!==1)throw new InvitedEmailRejectedError();
    return row.rows[0];
  }
  async function requestVerification(input){
    if(manual)throw new InvitedEmailRejectedError();
    const {email,hash}=await admission('inviteEmailRequest',input);
    const token=randomBytes(32).toString('base64url');
    const expiry=await transaction(async c=>{
      const invite=await lockInvite(c,hash,email);
      await c.query("DELETE FROM auth_invitation_email_challenges WHERE invitation_id=$1 AND expires_at<=clock_timestamp()",[invite.id]);
      const n=await c.query("SELECT count(*)::int AS n FROM auth_invitation_email_challenges WHERE invitation_id=$1",[invite.id]);
      if(n.rows[0].n>=5)throw new InvitedEmailRejectedError();
      const row=await c.query("INSERT INTO auth_invitation_email_challenges(invitation_id,token_hash,expires_at) VALUES($1,$2,LEAST($3::timestamptz,clock_timestamp()+interval '15 minutes')) RETURNING expires_at",[invite.id,digest(token),invite.expires_at]);
      return new Date(row.rows[0].expires_at).toISOString();
    });
    // SMTP after commit, never hold transaction over external transport.
    // A failed/ambiguous send leaves an expiring challenge; invite stays valid.
    try{const sent=await mailer.send('INVITE_VERIFY',{targetEmail:email,token,expiresAt:expiry});if(sent?.accepted!==true)throw Error('unconfirmed');}
    catch{throw new InvitedEmailUnavailableError();}
    return Object.freeze({accepted:true});
  }
  // The operator-issued bearer link admits only a new password identity.
  // Never attach to existing users, replace credentials or mark email verified.
  async function activateManual(input){
    const {email,hash}=await admission('inviteEmailActivate',input);
    const {username,password}=input;
    if(input.verificationToken!==undefined||typeof username!=='string'||!(/^[A-Za-z0-9_]{3,40}$/).test(username)||!acceptableNewPassword(password,{email,username}))throw new InvitedEmailRejectedError();
    let proof;
    try{proof=await pool.query("SELECT i.id FROM auth_invitations i WHERE "+validManual,[hash,email]);}
    catch{throw new InvitedEmailUnavailableError();}
    if(proof.rowCount!==1)throw new InvitedEmailRejectedError();
    let passwordHash;
    try{passwordHash=await hashPassword(password);}catch{throw new InvitedEmailUnavailableError();}
    return transaction(async c=>{
      const invite=await c.query("SELECT i.id FROM auth_invitations i WHERE "+validManual+" FOR UPDATE OF i",[hash,email]);
      if(invite.rowCount!==1)throw new InvitedEmailRejectedError();
      const user=await c.query("INSERT INTO auth_users(username,primary_email,admission_status) VALUES($1,$2,'APPROVED') RETURNING id",[username,email]);
      const userId=user.rows[0].id;
      await c.query("INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash) VALUES($1,'EMAIL',$2,$3)",[userId,email,passwordHash]);
      const consumed=await c.query("UPDATE auth_invitations i SET consumed_at=clock_timestamp(),redeemed_user_id=$3 WHERE "+validManual+" RETURNING id",[hash,email,userId]);
      if(consumed.rowCount!==1)throw new InvitedEmailRejectedError();
      return Object.freeze({userId,email,requiresVerification:false});
    });
  }
  async function activate(input){
    const {email,hash}=await admission('inviteEmailActivate',input);
    const codeHash=digest(input?.verificationToken),username=input?.username,password=input?.password;
    if(!codeHash||typeof username!=='string'||!(/^[A-Za-z0-9_]{3,40}$/).test(username)||!acceptableNewPassword(password,{email,username}))throw new InvitedEmailRejectedError();
    // Cheap proof check before Argon2. Recheck everything after KDF.
    let preflight;
    try{preflight=await pool.query("SELECT ch.id FROM auth_invitations i JOIN auth_invitation_email_challenges ch ON ch.invitation_id=i.id WHERE "+validInvite+" AND ch.token_hash=$3 AND ch.expires_at>clock_timestamp()",[hash,email,codeHash]);}
    catch{throw new InvitedEmailUnavailableError();}
    if(preflight.rowCount!==1)throw new InvitedEmailRejectedError();
    let passwordHash;
    try{passwordHash=await hashPassword(password);}catch{throw new InvitedEmailUnavailableError();}
    return transaction(async c=>{
      // Invitation lock first, no existing account lock; all enrollment paths
      // for this challenge serialize here. No pre-created accounts or linking.
      const invite=await lockInvite(c,hash,email);
      const code=await c.query("SELECT id FROM auth_invitation_email_challenges WHERE invitation_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE",[invite.id,codeHash]);
      if(code.rowCount!==1)throw new InvitedEmailRejectedError();
      const user=await c.query("INSERT INTO auth_users(username,primary_email,email_verified_at) VALUES($1,$2,clock_timestamp()) RETURNING id",[username,email]);
      const userId=user.rows[0].id;
      await c.query("INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash) VALUES($1,'EMAIL',$2,$3)",[userId,email,passwordHash]);
      await redeemInvitation(c,input.invitationToken,{provider:'EMAIL',verifiedEmail:email,userId});
      const consumed=await c.query("DELETE FROM auth_invitation_email_challenges WHERE id=$1 AND expires_at>clock_timestamp() RETURNING id",[code.rows[0].id]);
      if(consumed.rowCount!==1)throw new InvitedEmailRejectedError();
      await c.query("DELETE FROM auth_invitation_email_challenges WHERE invitation_id=$1",[invite.id]);
      return Object.freeze({userId,email,requiresVerification:false});
    });
  }
  return Object.freeze({requestVerification,activate:manual?activateManual:activate});
}
module.exports={createInvitedEmailService,InvitedEmailRejectedError,InvitedEmailUnavailableError};

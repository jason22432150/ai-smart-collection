'use strict';
// Trusted internal service. Existing admitted Google-only account + mailbox proof.
const {randomBytes,createHash}=require('node:crypto');
const {normalizeEmail,hashPassword}=require('./auth-email-password.cjs');
const {acceptableNewPassword}=require('./auth-password-policy.cjs');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {OidcAttemptRejectedError,OidcAttemptPendingError}=require('./auth-oidc-attempt.cjs');
const {GoogleOidcRejectedError}=require('./auth-google-oidc.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
class EmailLinkRejectedError extends Error{constructor(){super('email_link_rejected');this.name='EmailLinkRejectedError';}}
class EmailLinkUnavailableError extends Error{constructor(){super('email_link_unavailable');this.name='EmailLinkUnavailableError';}}
const uuid=t=>typeof t==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t);
const validToken=t=>typeof t==='string'&&/^[A-Za-z0-9_-]{43}$/.test(t)&&Buffer.from(t,'base64url').toString('base64url')===t;
const hash=t=>createHash('sha256').update(t,'ascii').digest('hex');
function createEmailLinkService({pool,accessTokens,google,limiter,mailer}={}){
 if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||typeof accessTokens?.verify!=='function'||google?.purpose!=='LINK_EMAIL'||typeof google.begin!=='function'||typeof google.complete!=='function'||typeof limiter?.check!=='function'||typeof mailer?.send!=='function')throw TypeError('invalid_email_link_configuration');
 const verify=accessTokens.verify.bind(accessTokens),beginGoogle=google.begin.bind(google),completeGoogle=google.complete.bind(google);
 async function actor(token){
   let p;try{p=await verify(token);}catch(e){if(e instanceof InvalidAccessTokenError)throw new EmailLinkRejectedError();throw new EmailLinkUnavailableError();}
   if(!uuid(p?.userId)||!uuid(p?.sessionId))throw new EmailLinkRejectedError();return p;
 }
 async function prepare(input,action,needsBinding=true){
   const p=await actor(input?.accessToken);
   let email;try{email=normalizeEmail(input?.email);}catch{throw new EmailLinkRejectedError();}
   let limit;try{limit=await limiter.check(action,{clientIp:input?.clientIp,subject:p.userId});}catch{throw new EmailLinkUnavailableError();}
   if(typeof limit?.allowed!=='boolean')throw new EmailLinkUnavailableError();
   if(!limit.allowed||(needsBinding&&!validToken(input?.clientBinding)))throw new EmailLinkRejectedError();
   const binding=needsBinding?createHash('sha256').update(JSON.stringify(['link-email-v1',p.userId,p.sessionId,email,input.clientBinding])).digest('base64url'):null;
   return {p,email,binding};
 }
 async function tx(fn){
   let c;try{c=await pool.connect();await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
     const out=await fn(c);await c.query('COMMIT');return out;
   }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof EmailLinkRejectedError||e?.code==='23505')throw new EmailLinkRejectedError();throw new EmailLinkUnavailableError();}
   finally{if(c)c.release();}
 }
 async function lockActor(c,p){
   const u=await c.query("SELECT id,username FROM auth_users WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' AND primary_email IS NULL AND email_verified_at IS NULL FOR UPDATE",[p.userId]);
   if(u.rowCount!==1)throw new EmailLinkRejectedError();
   const s=await c.query("SELECT id,refresh_family_id,expires_at FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND (delivery_deadline IS NULL OR delivery_confirmed_at IS NOT NULL) FOR UPDATE",[p.sessionId,p.userId]);
   if(s.rowCount!==1)throw new EmailLinkRejectedError();
   const identities=await c.query("SELECT id,provider,provider_subject FROM auth_identities WHERE user_id=$1 FOR UPDATE",[p.userId]);
   if(identities.rowCount!==1||identities.rows[0].provider!=='GOOGLE')throw new EmailLinkRejectedError();
   return {user:u.rows[0],session:s.rows[0],identity:identities.rows[0]};
 }
 function providerError(e){if(e instanceof OidcAttemptPendingError)throw e;if(e instanceof OidcAttemptRejectedError||e instanceof GoogleOidcRejectedError)throw new EmailLinkRejectedError();throw new EmailLinkUnavailableError();}
 async function begin(input){
   const a=await prepare(input,'emailLinkBegin');
   await tx(c=>lockActor(c,a.p));
   try{return await beginGoogle({clientBinding:a.binding,clientIp:input.clientIp});}catch(e){providerError(e);}
 }
 async function requestVerification(input){
   const a=await prepare(input,'emailLinkRequest');
   let verified;
   try{verified=await completeGoogle({state:input?.state,code:input?.code,clientBinding:a.binding,clientIp:input.clientIp});}catch(e){providerError(e);}
   const p=await actor(input.accessToken);
   if(p.userId!==a.p.userId||p.sessionId!==a.p.sessionId||verified?.provider!=='GOOGLE'||typeof verified.subject!=='string')throw new EmailLinkRejectedError();
   // Pending/invalid callbacks spend the attempt budget, never the SMTP cooldown.
   // Check the retained identity before charging the separate send budget.
   await tx(async c=>{const current=await lockActor(c,p);if(current.identity.provider_subject!==verified.subject)throw new EmailLinkRejectedError();});
   let mailLimit;
   try{mailLimit=await limiter.check('emailLinkMail',{clientIp:input.clientIp,subject:p.userId});}catch{throw new EmailLinkUnavailableError();}
   if(typeof mailLimit?.allowed!=='boolean')throw new EmailLinkUnavailableError();
   if(!mailLimit.allowed)throw new EmailLinkRejectedError();
   // Recheck inside the challenge write transaction below; never hold DB locks during Redis or SMTP.
   const token=randomBytes(32).toString('base64url');
   const expiresAt=await tx(async c=>{
     const current=await lockActor(c,p);
     if(current.identity.provider_subject!==verified.subject)throw new EmailLinkRejectedError();
     // Bind verified Google subject and intended mailbox to exact session. No reservation of target identity.
     const row=await c.query("WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS t) INSERT INTO auth_email_link_challenges(session_id,user_id,identity_id,target_email,token_hash,created_at,expires_at) SELECT $1,$2,$3,$4,$5,stamp.t,LEAST($6::timestamptz,stamp.t+interval '10 minutes') FROM stamp WHERE $6::timestamptz>stamp.t ON CONFLICT(session_id) DO UPDATE SET user_id=EXCLUDED.user_id,identity_id=EXCLUDED.identity_id,target_email=EXCLUDED.target_email,token_hash=EXCLUDED.token_hash,created_at=EXCLUDED.created_at,expires_at=EXCLUDED.expires_at RETURNING expires_at",[p.sessionId,p.userId,current.identity.id,a.email,hash(token),current.session.expires_at]);
     if(row.rowCount!==1)throw new EmailLinkRejectedError();
     return new Date(row.rows[0].expires_at).toISOString();
   });
   try{const sent=await mailer.send('LINK_EMAIL_VERIFY',{targetEmail:a.email,token,expiresAt});if(sent?.accepted!==true)throw Error('unconfirmed');}
   catch{throw new EmailLinkUnavailableError();}
   return Object.freeze({accepted:true});
 }
 async function activate(input){
   const a=await prepare(input,'emailLinkActivate',false),code=input?.verificationToken,password=input?.password;
   if(!validToken(code)||!acceptableNewPassword(password,{email:a.email}))throw new EmailLinkRejectedError();
   let found;
   try{found=await pool.query("SELECT session_id FROM auth_email_link_challenges WHERE session_id=$1 AND user_id=$2 AND target_email=$3 AND token_hash=$4 AND expires_at>clock_timestamp()",[a.p.sessionId,a.p.userId,a.email,hash(code)]);}catch{throw new EmailLinkUnavailableError();}
   if(found.rowCount!==1)throw new EmailLinkRejectedError();
   let passwordHash;try{passwordHash=await hashPassword(password);}catch{throw new EmailLinkUnavailableError();}
   const p=await actor(input.accessToken);
   if(p.userId!==a.p.userId||p.sessionId!==a.p.sessionId)throw new EmailLinkRejectedError();
   return tx(async c=>{
     const current=await lockActor(c,p);
     if(!acceptableNewPassword(password,{email:a.email,username:current.user.username}))throw new EmailLinkRejectedError();
     const consumed=await c.query("DELETE FROM auth_email_link_challenges WHERE session_id=$1 AND user_id=$2 AND target_email=$3 AND token_hash=$4 AND identity_id=$5 AND expires_at>clock_timestamp() RETURNING session_id",[p.sessionId,p.userId,a.email,hash(code),current.identity.id]);
     if(consumed.rowCount!==1)throw new EmailLinkRejectedError();
     // Unique provider/subject constraint prevents any cross-account merge.
     await c.query("INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash) VALUES($1,'EMAIL',$2,$3)",[p.userId,a.email,passwordHash]);
     await c.query("UPDATE auth_users SET primary_email=$2,email_verified_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",[p.userId,a.email]);
     await c.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",[p.userId]);
     await c.query("UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND consumed_at IS NULL",[p.userId]);
     await c.query("DELETE FROM auth_email_link_challenges WHERE user_id=$1",[p.userId]);
     await recordSecurityEvent(c,'EMAIL_LINKED',p.userId,current.session.refresh_family_id);
     return Object.freeze({userId:p.userId,provider:'EMAIL',requiresLogin:true});
   });
 }
 return Object.freeze({begin,requestVerification,activate});
}
module.exports={createEmailLinkService,EmailLinkRejectedError,EmailLinkUnavailableError};

'use strict';
const {createHash}=require('node:crypto');
const {validPassword,verifyPassword}=require('./auth-email-password.cjs');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {OidcAttemptRejectedError,OidcAttemptPendingError}=require('./auth-oidc-attempt.cjs');
const {GoogleOidcRejectedError}=require('./auth-google-oidc.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
class UnlinkRejectedError extends Error{constructor(){super('unlink_rejected');this.name='UnlinkRejectedError';}}
class UnlinkUnavailableError extends Error{constructor(){super('unlink_unavailable');this.name='UnlinkUnavailableError';}}
const uuid=t=>typeof t==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t);
const validToken=t=>typeof t==='string'&&/^[A-Za-z0-9_-]{43}$/.test(t)&&Buffer.from(t,'base64url').toString('base64url')===t;
function createUnlinkService({pool,accessTokens,google,limiter,passwordOnly=false}={}){
 if(!pool||typeof pool.connect!=='function'||typeof pool.query!=='function'||typeof accessTokens?.verify!=='function'||typeof passwordOnly!=='boolean'||(passwordOnly?google!==undefined:(google?.purpose!=='UNLINK_EMAIL'||typeof google.begin!=='function'||typeof google.complete!=='function'))||typeof limiter?.check!=='function')throw TypeError('invalid_unlink_configuration');
 const verify=accessTokens.verify.bind(accessTokens),beginGoogle=passwordOnly?null:google.begin.bind(google),completeGoogle=passwordOnly?null:google.complete.bind(google);
 async function actor(token){
  let p;try{p=await verify(token);}catch(e){if(e instanceof InvalidAccessTokenError)throw new UnlinkRejectedError();throw new UnlinkUnavailableError();}
  if(!uuid(p?.userId)||!uuid(p?.sessionId))throw new UnlinkRejectedError();return p;
 }
 async function prepare(input,action){
  const p=await actor(input?.accessToken);let result;
  try{result=await limiter.check(action,{clientIp:input?.clientIp,subject:p.userId});}catch{throw new UnlinkUnavailableError();}
  if(typeof result?.allowed!=='boolean')throw new UnlinkUnavailableError();
  if(!result.allowed)throw new UnlinkRejectedError();return p;
 }
 async function tx(fn){
  let c;try{c=await pool.connect();await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
   const out=await fn(c);await c.query('COMMIT');return out;
  }catch(e){if(c){try{await c.query('ROLLBACK');}catch{}}if(e instanceof UnlinkRejectedError)throw e;throw new UnlinkUnavailableError();}
  finally{if(c)c.release();}
 }
 async function lockActor(c,p){
  const u=await c.query("SELECT id,primary_email FROM auth_users WHERE id=$1 AND status='ACTIVE' AND admission_status='APPROVED' AND email_verified_at IS NOT NULL FOR UPDATE",[p.userId]);
  if(u.rowCount!==1||!u.rows[0].primary_email)throw new UnlinkRejectedError();
  const s=await c.query("SELECT refresh_family_id FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp() AND (delivery_deadline IS NULL OR delivery_confirmed_at IS NOT NULL) FOR UPDATE",[p.sessionId,p.userId]);
  if(s.rowCount!==1)throw new UnlinkRejectedError();
  const i=await c.query("SELECT id,provider,provider_subject,password_hash FROM auth_identities WHERE user_id=$1 ORDER BY id FOR UPDATE",[p.userId]);
  const email=i.rows.find(v=>v.provider==='EMAIL'),google=i.rows.find(v=>v.provider==='GOOGLE');
  if(i.rowCount!==2||!email||!google||email.provider_subject!==u.rows[0].primary_email||!email.password_hash)throw new UnlinkRejectedError();
  return {email,google,family:s.rows[0].refresh_family_id};
 }
 async function finish(c,p,current,provider){
  const id=provider==='EMAIL'?current.email.id:current.google.id;
  const deleted=await c.query("DELETE FROM auth_identities WHERE id=$1 AND user_id=$2 AND provider=$3 RETURNING id",[id,p.userId,provider]);
  if(deleted.rowCount!==1)throw new UnlinkRejectedError();
  if(provider==='EMAIL')await c.query("UPDATE auth_users SET primary_email=NULL,email_verified_at=NULL,updated_at=clock_timestamp() WHERE id=$1",[p.userId]);
  else await c.query("UPDATE auth_users SET updated_at=clock_timestamp() WHERE id=$1",[p.userId]);
  await c.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",[p.userId]);
  await c.query("UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND consumed_at IS NULL",[p.userId]);
  await c.query("DELETE FROM auth_reauth_grants WHERE user_id=$1",[p.userId]);
  await c.query("DELETE FROM auth_email_link_challenges WHERE user_id=$1",[p.userId]);
  await recordSecurityEvent(c,provider+'_UNLINKED',p.userId,current.family);
  return Object.freeze({userId:p.userId,provider,requiresLogin:true});
 }
 async function unlinkGoogle(input){
  const p=await prepare(input,'unlinkGoogle');
  if(!validPassword(input?.password))throw new UnlinkRejectedError();
  let candidate,match;
  try{
   const i=await pool.query("SELECT i.id,i.password_hash FROM auth_identities i JOIN auth_users u ON u.id=i.user_id WHERE i.user_id=$1 AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text AND u.email_verified_at IS NOT NULL",[p.userId]);
   candidate=i.rowCount===1?i.rows[0]:null;match=await verifyPassword(input.password,candidate?.password_hash);
  }catch{throw new UnlinkUnavailableError();}
  if(!candidate||!match)throw new UnlinkRejectedError();
  const fresh=await actor(input.accessToken);if(fresh.userId!==p.userId||fresh.sessionId!==p.sessionId)throw new UnlinkRejectedError();
  // Read target subject before acquiring the shared Google advisory lock.
  let target;try{target=await pool.query("SELECT id,provider_subject FROM auth_identities WHERE user_id=$1 AND provider='GOOGLE'",[p.userId]);}catch{throw new UnlinkUnavailableError();}
  if(target.rowCount!==1)throw new UnlinkRejectedError();
  return tx(async c=>{
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,404))",['oidc:GOOGLE:'+target.rows[0].provider_subject]);
   const current=await lockActor(c,p);
   if(current.email.id!==candidate.id||current.email.password_hash!==candidate.password_hash||current.google.id!==target.rows[0].id||current.google.provider_subject!==target.rows[0].provider_subject)throw new UnlinkRejectedError();
   return finish(c,p,current,'GOOGLE');
  });
 }
 function binding(p,input){
  if(!validToken(input?.clientBinding))throw new UnlinkRejectedError();
  return createHash('sha256').update(JSON.stringify(['unlink-email-v1',p.userId,p.sessionId,input.clientBinding])).digest('base64url');
 }
 function providerError(e){if(e instanceof OidcAttemptPendingError)throw e;if(e instanceof OidcAttemptRejectedError||e instanceof GoogleOidcRejectedError)throw new UnlinkRejectedError();throw new UnlinkUnavailableError();}
 async function beginUnlinkEmail(input){
  if(!beginGoogle)throw new UnlinkRejectedError();
  const p=await prepare(input,'unlinkEmailBegin'),clientBinding=binding(p,input);
  await tx(c=>lockActor(c,p));
  try{return await beginGoogle({clientBinding,clientIp:input.clientIp});}catch(e){providerError(e);}
 }
 async function completeUnlinkEmail(input){
  if(!completeGoogle)throw new UnlinkRejectedError();
  const p=await prepare(input,'unlinkEmailComplete'),clientBinding=binding(p,input);
  let verified;try{verified=await completeGoogle({state:input.state,code:input.code,clientBinding,clientIp:input.clientIp});}catch(e){providerError(e);}
  if(verified?.provider!=='GOOGLE'||typeof verified.subject!=='string'||verified.subject.length<1||verified.subject.length>255)throw new UnlinkRejectedError();
  const fresh=await actor(input.accessToken);if(fresh.userId!==p.userId||fresh.sessionId!==p.sessionId)throw new UnlinkRejectedError();
  return tx(async c=>{
   await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,404))",['oidc:GOOGLE:'+verified.subject]);
   const current=await lockActor(c,p);
   if(current.google.provider_subject!==verified.subject)throw new UnlinkRejectedError();
   return finish(c,p,current,'EMAIL');
  });
 }
 return Object.freeze(passwordOnly?{unlinkGoogle}:{unlinkGoogle,beginUnlinkEmail,completeUnlinkEmail});
}
module.exports={createUnlinkService,UnlinkRejectedError,UnlinkUnavailableError};

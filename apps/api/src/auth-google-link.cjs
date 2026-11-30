'use strict';
// Internal explicit link. No HTTP controller; dedicated LINK_GOOGLE profile only.
const {createHash}=require('node:crypto');
const {consumeLinkGoogleGrant,ReauthRejectedError}=require('./auth-reauth.cjs');
const {InvalidAccessTokenError}=require('./auth-access-token.cjs');
const {OidcAttemptRejectedError,OidcAttemptPendingError}=require('./auth-oidc-attempt.cjs');
const {GoogleOidcRejectedError}=require('./auth-google-oidc.cjs');
const {recordSecurityEvent}=require('./auth-security-events.cjs');
class GoogleLinkRejectedError extends Error{constructor(){super('google_link_rejected');this.name='GoogleLinkRejectedError';}}
class GoogleLinkUnavailableError extends Error{constructor(){super('google_link_unavailable');this.name='GoogleLinkUnavailableError';}}
const validToken=t=>typeof t==='string'&&/^[A-Za-z0-9_-]{43}$/.test(t)&&Buffer.from(t,'base64url').toString('base64url')===t;
const uuid=t=>typeof t==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t);
const validSubject=t=>typeof t==='string'&&t.length>=1&&t.length<=255&&/^[\x21-\x7e]+$/.test(t);
function createGoogleLinkService({pool,accessTokens,google,limiter}={}){
 if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||!accessTokens||typeof accessTokens.verify!=='function'||!google||google.purpose!=='LINK_GOOGLE'||typeof google.begin!=='function'||typeof google.complete!=='function'||!limiter||typeof limiter.check!=='function')throw TypeError('invalid_google_link_configuration');
 const verify=accessTokens.verify.bind(accessTokens),beginGoogle=google.begin.bind(google),completeGoogle=google.complete.bind(google);
 async function actor(token){
   let p;try{p=await verify(token);}catch(e){if(e instanceof InvalidAccessTokenError)throw new GoogleLinkRejectedError();throw new GoogleLinkUnavailableError();}
   if(!uuid(p?.userId)||!uuid(p?.sessionId))throw new GoogleLinkRejectedError();
   return p;
 }
 async function prepare(input,action){
   const p=await actor(input?.accessToken);
   let allowed;try{allowed=await limiter.check(action,{clientIp:input?.clientIp,subject:p.userId});}catch{throw new GoogleLinkUnavailableError();}
   if(typeof allowed?.allowed!=='boolean')throw new GoogleLinkUnavailableError();
   const grant=input?.grant,binding=input?.clientBinding;
   if(!allowed.allowed||!validToken(grant)||!validToken(binding))throw new GoogleLinkRejectedError();
   const hash=createHash('sha256').update(grant,'ascii').digest('hex');
   let found;
   try{found=await pool.query("SELECT g.session_id FROM auth_reauth_grants g JOIN auth_users u ON u.id=g.user_id JOIN auth_sessions s ON s.id=g.session_id AND s.user_id=g.user_id JOIN auth_identities i ON i.id=g.identity_id AND i.user_id=g.user_id WHERE g.session_id=$1 AND g.user_id=$2 AND g.token_hash=$3 AND g.purpose='LINK_GOOGLE' AND g.expires_at>clock_timestamp() AND u.status='ACTIVE' AND u.admission_status='APPROVED' AND u.email_verified_at IS NOT NULL AND i.provider='EMAIL' AND i.provider_subject=u.primary_email::text AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND NOT EXISTS (SELECT 1 FROM auth_identities x WHERE x.user_id=u.id AND x.provider='GOOGLE')",[p.sessionId,p.userId,hash]);}
   catch{throw new GoogleLinkUnavailableError();}
   if(found.rowCount!==1)throw new GoogleLinkRejectedError();
   // Derived opaque binding includes exact actor and grant; no grant in OAuth URL.
   const clientBinding=createHash('sha256').update(JSON.stringify(['link-google-v1',p.userId,p.sessionId,grant,binding])).digest('base64url');
   return {p,grant,clientBinding};
 }
 function providerError(e){
   if(e instanceof OidcAttemptPendingError)throw e;
   if(e instanceof OidcAttemptRejectedError||e instanceof GoogleOidcRejectedError)throw new GoogleLinkRejectedError();
   throw new GoogleLinkUnavailableError();
 }
 async function begin(input){
   const p=await prepare(input,'googleLinkBegin');
   try{return await beginGoogle({clientBinding:p.clientBinding,clientIp:input.clientIp});}catch(e){providerError(e);}
 }
 async function complete(input){
   const prepared=await prepare(input,'googleLinkComplete');
   let verified;
   try{verified=await completeGoogle({code:input?.code,state:input?.state,clientBinding:prepared.clientBinding,clientIp:input.clientIp});}catch(e){providerError(e);}
   if(verified?.provider!=='GOOGLE'||!validSubject(verified.subject))throw new GoogleLinkRejectedError();
   // Reverify after external exchange; do not carry stale JWT authorization across it.
   const proof=await actor(input.accessToken);
   if(proof.userId!==prepared.p.userId||proof.sessionId!==prepared.p.sessionId)throw new GoogleLinkRejectedError();
   let c;
   try{
     c=await pool.connect();await c.query('BEGIN');
     await c.query("SET LOCAL lock_timeout='2s'");await c.query("SET LOCAL statement_timeout='5s'");
     // Same subject-before-account lock order as Google sign-in.
     await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,404))",['oidc:GOOGLE:'+verified.subject]);
     await consumeLinkGoogleGrant(c,proof,prepared.grant);
     const conflict=await c.query("SELECT id FROM auth_identities WHERE provider='GOOGLE' AND (user_id=$1 OR provider_subject=$2)",[proof.userId,verified.subject]);
     if(conflict.rowCount!==0)throw new GoogleLinkRejectedError();
     const session=await c.query("SELECT refresh_family_id FROM auth_sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()",[proof.sessionId,proof.userId]);
     if(session.rowCount!==1)throw new GoogleLinkRejectedError();
     await c.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[proof.userId,verified.subject]);
     await c.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL",[proof.userId]);
     await c.query("UPDATE auth_one_time_tokens SET consumed_at=clock_timestamp() WHERE user_id=$1 AND consumed_at IS NULL",[proof.userId]);
     await recordSecurityEvent(c,'GOOGLE_LINKED',proof.userId,session.rows[0].refresh_family_id);
     await c.query('COMMIT');
     return Object.freeze({userId:proof.userId,provider:'GOOGLE',requiresLogin:true});
   }catch(e){
     if(c){try{await c.query('ROLLBACK');}catch{}}
     if(e instanceof GoogleLinkRejectedError||e instanceof ReauthRejectedError||e?.code==='23505')throw new GoogleLinkRejectedError();
     throw new GoogleLinkUnavailableError();
   }finally{if(c)c.release();}
 }
 return Object.freeze({begin,complete});
}
module.exports={createGoogleLinkService,GoogleLinkRejectedError,GoogleLinkUnavailableError};

'use strict';
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount,authenticateEmailPassword,InvalidEmailCredentialsError}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount,AdmissionRejectedError}=require('./apps/api/dist/auth-admission.cjs');
const {issueRefreshSession,rotateRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createSessionManager,SessionManagementRejectedError}=require('./apps/api/dist/auth-session-manager.cjs');
const {OidcLoginRejectedError}=require('./apps/api/dist/auth-oidc-login.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='eligibility_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const limiter={check:async()=>({allowed:true})};
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const tokens=createAccessTokenService({pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey},oidcProviders:{GOOGLE:{complete:async input=>({provider:'GOOGLE',subject:input.code})}}});
const manager=createSessionManager({pool,limiter,accessTokens:tokens});
async function create(label){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);
 return a;
}
const login=a=>tokens.login({email:a.email,password,clientIp});
const google=subject=>tokens.loginOidc('GOOGLE',{code:subject,clientIp});
async function noIssue(id){await assert.rejects(issueRefreshSession(pool,id),InvalidRefreshSessionError);}
async function rejected(a,s){
 await noIssue(a.userId);
 await assert.rejects(tokens.verify(s.accessToken),InvalidAccessTokenError);
 await assert.rejects(manager.list({accessToken:s.accessToken,clientIp}),SessionManagementRejectedError);
 await assert.rejects(tokens.refresh({refreshToken:s.refreshToken,clientIp}),InvalidRefreshSessionError);
 assert.ok((await pool.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[s.sessionId])).rows[0].revoked_at);
 await assert.rejects(approveAccount(pool,a.userId),AdmissionRejectedError);
}
async function main(){
 const a=await create('missing'),b=await create('mismatch'),c=await create('unverified'),d=await create('foreign');
 const x=await login(a),y=await login(b),z=await login(c),safe=await login(d);
 await pool.query('DELETE FROM auth_identities WHERE user_id=$1',[a.userId]);await rejected(a,x);
 const subject=prefix+'-google';
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[b.userId,subject]);
 await pool.query("UPDATE auth_users SET primary_email=$2 WHERE id=$1",[b.userId,prefix+'_wrong@example.test']);
 await rejected(b,y);
 await assert.rejects(google(subject),OidcLoginRejectedError);
 await assert.rejects(authenticateEmailPassword(pool,{email:b.email,password}),InvalidEmailCredentialsError);
 await pool.query('UPDATE auth_users SET email_verified_at=NULL WHERE id=$1',[c.userId]);await rejected(c,z);
 await assert.rejects(login(c),InvalidEmailCredentialsError);
 // Raw legacy token cannot rotate even if it was issued before this change.
 const raw=randomBytes(32).toString('base64url');
 const {hashRefreshToken}=require('./apps/api/dist/auth-session.cjs');
 const {randomUUID}=require('node:crypto');
 const stale=(await pool.query("INSERT INTO auth_sessions(user_id,refresh_token_hash,refresh_family_id,expires_at) VALUES($1,$2,$3,clock_timestamp()+interval '1 day') RETURNING id",[a.userId,hashRefreshToken(raw),randomUUID()])).rows[0].id;
 await assert.rejects(rotateRefreshSession(pool,raw),InvalidRefreshSessionError);
 assert.ok((await pool.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[stale])).rows[0].revoked_at);
 assert.equal((await tokens.verify(safe.accessToken)).userId,d.userId);
 const next=await tokens.refresh({refreshToken:safe.refreshToken,clientIp});assert.equal((await tokens.verify(next.accessToken)).userId,d.userId);
 const g=(await pool.query("INSERT INTO auth_users(username) VALUES($1) RETURNING id",[prefix+'_google'])).rows[0].id;ids.push(g);
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[g,prefix+'-valid']);
 await approveAccount(pool,g);const valid=await google(prefix+'-valid');assert.equal(valid.userId,g);
 await pool.query("UPDATE auth_identities SET provider='APPLE' WHERE user_id=$1",[g]);await rejected({userId:g},valid);
 console.log('AUTH-04g2 PASS: no identity, mismatched/unverified email, Apple-only, raw refresh revocation, valid Google/Email, account isolation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04g2 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

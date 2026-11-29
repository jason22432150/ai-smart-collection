'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {issueRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {OidcLoginRejectedError,OidcLoginUnavailableError}=require('./apps/api/dist/auth-oidc-login.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:10});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='oidc_'+randomBytes(8).toString('hex'),ids=new Set(),proofs=new Map();
const password='violet comet orchard 47',clientIp='192.0.2.1',email=prefix+'@example.test';
const limiter={check:async()=>({allowed:true})};
// Trusted provider fixture. Real signature, PKCE, nonce and state verification
// are independently covered by AUTH-04b with actual provider services.
function provider(name){
  return {complete:async(input)=>{
    assert.deepEqual(Object.keys(input).sort(),['clientBinding','clientIp','code','state']);
    const value=proofs.get(input.code);proofs.delete(input.code);
    if(!value||value.provider!==name)throw new OidcLoginRejectedError();
    return Object.freeze(value);
  }};
}
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey},oidcProviders:{GOOGLE:provider('GOOGLE')}};
const service=createAccessTokenService(config);
function input(provider,subject,extra={}){
  const code=randomBytes(16).toString('hex');proofs.set(code,{provider,subject,email});
  return {code,state:'fixture-state',clientBinding:'fixture-binding',clientIp,...extra};
}
async function login(provider,subject,extra={},s=service){
  const result=await s.loginOidc(provider,input(provider,subject,extra),{deviceLabel:'CI'});ids.add(result.userId);return result;
}
async function identity(provider,subject){
  return (await pool.query('SELECT user_id,password_hash,last_used_at FROM auth_identities WHERE provider=$1 AND provider_subject=$2',[provider,subject])).rows;
}
async function main(){
  const a=await registerEmailAccount(pool,{username:prefix,email,password});ids.add(a.userId);
  const verify=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,verify.token,password);
  const subject=prefix+'-same';
  const google=await login('GOOGLE',subject,{userId:a.userId,subject:'forged',email});
  const other=await login('GOOGLE',prefix+'-other',{userId:google.userId,email});
  assert.notEqual(google.userId,other.userId);assert.notEqual(google.userId,a.userId);assert.notEqual(other.userId,a.userId);
  assert.equal((await service.verify(google.accessToken)).userId,google.userId);
  assert.equal((await service.verify(other.accessToken)).userId,other.userId);
  const returning=await login('GOOGLE',subject);
  assert.equal(returning.userId,google.userId);assert.notEqual(returning.sessionId,google.sessionId);
  assert.equal((await identity('GOOGLE',subject)).length,1);
  assert.equal((await identity('GOOGLE',subject))[0].password_hash,null);
  assert.ok((await identity('GOOGLE',subject))[0].last_used_at);
  const generated=(await pool.query('SELECT username,primary_email,email_verified_at FROM auth_users WHERE id=$1',[google.userId])).rows[0];
  assert.match(generated.username,/^user_[0-9a-f]{24}$/);assert.equal(generated.primary_email,null);assert.equal(generated.email_verified_at,null);
  const audit=(await pool.query('SELECT event_type FROM auth_security_events WHERE user_id=$1',[google.userId])).rows;
  assert.deepEqual(audit.map(x=>x.event_type),['GOOGLE_LOGIN','GOOGLE_LOGIN']);
  const race=await Promise.all([login('GOOGLE',prefix+'-race'),login('GOOGLE',prefix+'-race')]);
  assert.equal(race[0].userId,race[1].userId);assert.notEqual(race[0].sessionId,race[1].sessionId);
  assert.equal((await identity('GOOGLE',prefix+'-race')).length,1);
  const forged={provider:'GOOGLE',subject,email,clientIp,code:'not-verified'};
  await assert.rejects(service.loginOidc('GOOGLE',forged),OidcLoginRejectedError);
  await assert.rejects(service.loginOidc('EMAIL',forged),OidcLoginRejectedError);
  await assert.rejects(service.loginOidc('APPLE',input('GOOGLE',subject)),OidcLoginRejectedError);
  assert.throws(()=>createAccessTokenService({...config,oidcProviders:{APPLE:provider('APPLE')}}),TypeError);
  const mismatched=createAccessTokenService({...config,oidcProviders:{GOOGLE:{complete:async()=>({provider:'APPLE',subject})}}});
  await assert.rejects(mismatched.loginOidc('GOOGLE',forged),OidcLoginRejectedError);
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[google.userId]);
  await assert.rejects(login('GOOGLE',subject),OidcLoginRejectedError);
  await pool.query("UPDATE auth_users SET status='ACTIVE' WHERE id=$1",[google.userId]);
  const badPool={query:(...args)=>pool.query(...args),connect:async()=>{
    const c=await pool.connect();
    return {query:(sql,args)=>sql.startsWith('SELECT s.id,s.user_id,s.expires_at,s.delivery_deadline,s.delivery_confirmed_at FROM auth_sessions')?Promise.reject(Error('private failure')):c.query(sql,args),release:()=>c.release()};
  }};
  const bad=createAccessTokenService({...config,pool:badPool});
  const countBefore=(await pool.query('SELECT count(*)::int AS n FROM auth_users')).rows[0].n;
  await assert.rejects(login('GOOGLE',prefix+'-failed',{},bad),OidcLoginUnavailableError);
  assert.equal((await identity('GOOGLE',prefix+'-failed')).length,0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM auth_users')).rows[0].n,countBefore);
  const refreshed=await service.refresh({refreshToken:other.refreshToken,clientIp});
  assert.equal((await service.verify(refreshed.accessToken)).userId,other.userId);
  // Simulate a historical Apple-only identity; preserve its data but deny access.
  await pool.query("UPDATE auth_identities SET provider='APPLE' WHERE user_id=$1 AND provider='GOOGLE'",[other.userId]);
  await assert.rejects(service.verify(refreshed.accessToken),InvalidAccessTokenError);
  await assert.rejects(service.refresh({refreshToken:refreshed.refreshToken,clientIp}),InvalidRefreshSessionError);
  await assert.rejects(issueRefreshSession(pool,other.userId),InvalidRefreshSessionError);
  assert.equal((await identity('APPLE',prefix+'-other')).length,1);
  console.log('AUTH-04d PASS: verified provider service boundary, independent accounts, stable subject, concurrent registration, locked account, audit and rollback.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04d FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query("DELETE FROM auth_users WHERE id=ANY($1::uuid[]) OR id IN (SELECT user_id FROM auth_identities WHERE provider IN ('GOOGLE','APPLE') AND provider_subject LIKE $2)",[[...ids],prefix+'%']);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

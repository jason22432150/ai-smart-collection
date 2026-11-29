'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {issueInvitation,checkInvitation,revokeInvitation}=require('./apps/api/dist/auth-invitations.cjs');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {issueRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {OidcLoginRejectedError,OidcLoginUnavailableError}=require('./apps/api/dist/auth-oidc-login.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:10});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='oidc_'+randomBytes(8).toString('hex'),ids=new Set(),proofs=new Map(),invites=[];
const password='violet comet orchard 47',clientIp='192.0.2.1',email=prefix+'@gmail.com';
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
function input(provider,subject,extra={},verifiedEmail=email){
  const code=randomBytes(16).toString('hex');proofs.set(code,{provider,subject,verifiedEmail});
  return {code,state:'fixture-state',clientBinding:'fixture-binding',clientIp,...extra};
}
async function login(provider,subject,extra={},s=service,verifiedEmail=email){
  const result=await s.loginOidc(provider,input(provider,subject,extra,verifiedEmail),{deviceLabel:'CI'});ids.add(result.userId);return result;
}
async function invite(address=email,provider='GOOGLE'){const i=await issueInvitation(pool,{email:address,provider});invites.push(i.id);return i;}
const use=i=>({invitationToken:i.token});
async function identity(provider,subject){
  return (await pool.query('SELECT user_id,password_hash,last_used_at FROM auth_identities WHERE provider=$1 AND provider_subject=$2',[provider,subject])).rows;
}
async function main(){
  const a=await registerEmailAccount(pool,{username:prefix,email,password});ids.add(a.userId);
  const verify=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,verify.token,password);
  const subject=prefix+'-same';
  await assert.rejects(login('GOOGLE',subject),OidcLoginRejectedError);
  const firstInvite=await invite(),otherInvite=await invite();
  await assert.rejects(login('GOOGLE',subject,{...use(firstInvite),email},service,null),OidcLoginRejectedError);
  await assert.rejects(login('GOOGLE',subject,{...use(firstInvite),email},service,'wrong@gmail.com'),OidcLoginRejectedError);
  assert.equal(await checkInvitation(pool,firstInvite.token,{email,provider:'GOOGLE'}),true);
  const google=await login('GOOGLE',subject,{...use(firstInvite),userId:a.userId,subject:'forged',email});
  assert.equal(await checkInvitation(pool,firstInvite.token,{email,provider:'GOOGLE'}),false);
  const other=await login('GOOGLE',prefix+'-other',{...use(otherInvite),userId:google.userId,email});
  await assert.rejects(login('GOOGLE',prefix+'-replay',use(firstInvite)),OidcLoginRejectedError);
  const wrongProvider=await invite(email,'EMAIL');
  await assert.rejects(login('GOOGLE',prefix+'-wrong-provider',use(wrongProvider)),OidcLoginRejectedError);
  const revoked=await invite();await revokeInvitation(pool,revoked.id);
  await assert.rejects(login('GOOGLE',prefix+'-revoked',use(revoked)),OidcLoginRejectedError);
  const expired=await invite();
  await pool.query("UPDATE auth_invitations SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=$1",[expired.id]);
  await assert.rejects(login('GOOGLE',prefix+'-expired',use(expired)),OidcLoginRejectedError);
  const legacy=(await pool.query('INSERT INTO auth_users(username) VALUES($1) RETURNING id',[prefix+'_legacy'])).rows[0].id;ids.add(legacy);
  await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[legacy,prefix+'-legacy']);
  await assert.rejects(login('GOOGLE',prefix+'-legacy'),OidcLoginRejectedError);
  assert.notEqual(google.userId,other.userId);assert.notEqual(google.userId,a.userId);assert.notEqual(other.userId,a.userId);
  assert.equal((await service.verify(google.accessToken)).userId,google.userId);
  assert.equal((await service.verify(other.accessToken)).userId,other.userId);
  const returning=await login('GOOGLE',subject,{},service,null);
  assert.equal(returning.userId,google.userId);assert.notEqual(returning.sessionId,google.sessionId);
  assert.equal((await identity('GOOGLE',subject)).length,1);
  assert.equal((await identity('GOOGLE',subject))[0].password_hash,null);
  assert.ok((await identity('GOOGLE',subject))[0].last_used_at);
  const generated=(await pool.query('SELECT username,primary_email,email_verified_at FROM auth_users WHERE id=$1',[google.userId])).rows[0];
  assert.match(generated.username,/^user_[0-9a-f]{24}$/);assert.equal(generated.primary_email,null);assert.equal(generated.email_verified_at,null);
  const audit=(await pool.query('SELECT event_type FROM auth_security_events WHERE user_id=$1',[google.userId])).rows;
  assert.deepEqual(audit.map(x=>x.event_type),['GOOGLE_LOGIN','GOOGLE_LOGIN']);
  const raceInvite=await invite();
  const race=await Promise.all([login('GOOGLE',prefix+'-race',use(raceInvite)),login('GOOGLE',prefix+'-race',use(raceInvite))]);
  assert.equal(race[0].userId,race[1].userId);assert.notEqual(race[0].sessionId,race[1].sessionId);
  assert.equal((await identity('GOOGLE',prefix+'-race')).length,1);
  const one=await invite();
  const contenders=await Promise.allSettled([login('GOOGLE',prefix+'-one',use(one)),login('GOOGLE',prefix+'-two',use(one))]);
  assert.equal(contenders.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(contenders.find(x=>x.status==='rejected').reason instanceof OidcLoginRejectedError);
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
  const failInvite=await invite();
  await assert.rejects(login('GOOGLE',prefix+'-failed',use(failInvite),bad),OidcLoginUnavailableError);
  assert.equal(await checkInvitation(pool,failInvite.token,{email,provider:'GOOGLE'}),true);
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
  console.log('PRIVATE-01c PASS: authoritative email invitation, legacy denial, independent subject accounts, same/different subject race, replay, locked account and atomic rollback.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04d FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[invites]);await pool.query("DELETE FROM auth_users WHERE id=ANY($1::uuid[]) OR id IN (SELECT user_id FROM auth_identities WHERE provider IN ('GOOGLE','APPLE') AND provider_subject LIKE $2)",[[...ids],prefix+'%']);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

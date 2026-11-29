'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {loginEmailSession}=require('./apps/api/dist/auth-email-login.cjs');
const {rotateRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError,AccessTokenUnavailableError}=require('./apps/api/dist/auth-access-token.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='issuance_'+randomBytes(5).toString('hex'),ids=[];
const password='violet comet orchard 47',clientIp='192.0.2.1';
const limiter={check:async()=>({allowed:true})};
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}};
const service=createAccessTokenService(config);
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
const input=a=>({email:a.email,password,clientIp});
const refreshInput=s=>({refreshToken:s.refreshToken,clientIp});
async function snapshot(id){
  const s=await pool.query('SELECT id,revoked_at,last_used_at FROM auth_sessions WHERE user_id=$1 ORDER BY id',[id]);
  const e=await pool.query('SELECT id,event_type FROM auth_security_events WHERE user_id=$1 ORDER BY id',[id]);
  const i=await pool.query("SELECT last_used_at FROM auth_identities WHERE user_id=$1 AND provider='EMAIL'",[id]);
  return {sessions:s.rows,events:e.rows,identity:i.rows};
}
// Inject an error in the exact post-insert/pre-sign liveness query.
const brokenPool={query:(...args)=>pool.query(...args),connect:async()=>{
  const c=await pool.connect();
  return {query:(sql,args)=>sql.startsWith('SELECT s.id,s.user_id,s.expires_at,s.delivery_deadline,s.delivery_confirmed_at FROM auth_sessions')?
    Promise.reject(Error('private database fault')):c.query(sql,args),release:()=>c.release()};
}};
async function main(){
  const a=await create('alice'),b=await create('bob');
  const before=await snapshot(a.userId);
  // A failing internal finalizer sees a provisional session only inside its transaction.
  await assert.rejects(loginEmailSession(pool,limiter,input(a),{},async(client,provisional)=>{
    assert.equal((await client.query('SELECT id FROM auth_sessions WHERE id=$1',[provisional.sessionId])).rowCount,1);
    assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE id=$1',[provisional.sessionId])).rowCount,0);
    throw Error('injected signing failure');
  }),/injected signing failure/);
  assert.deepEqual(await snapshot(a.userId),before);
  const broken=createAccessTokenService({...config,pool:brokenPool});
  await assert.rejects(broken.login(input(a)),AccessTokenUnavailableError);
  assert.deepEqual(await snapshot(a.userId),before);
  const first=await service.login(input(a)),foreign=await service.login(input(b));
  assert.equal((await service.verify(first.accessToken)).userId,a.userId);
  const prior=await snapshot(a.userId),foreignBefore=await snapshot(b.userId);
  await assert.rejects(rotateRefreshSession(pool,first.refreshToken,async(client,provisional)=>{
    assert.equal((await client.query('SELECT id FROM auth_sessions WHERE id=$1',[provisional.sessionId])).rowCount,1);
    assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE id=$1',[provisional.sessionId])).rowCount,0);
    throw Error('injected signing failure');
  }),/injected signing failure/);
  assert.deepEqual(await snapshot(a.userId),prior);
  await assert.rejects(broken.refresh(refreshInput(first)),AccessTokenUnavailableError);
  assert.deepEqual(await snapshot(a.userId),prior);
  assert.equal((await service.verify(first.accessToken)).userId,a.userId);
  const next=await service.refresh(refreshInput(first));
  assert.equal(next.refreshFamilyId,first.refreshFamilyId);
  await assert.rejects(service.verify(first.accessToken),InvalidAccessTokenError);
  assert.equal((await service.verify(next.accessToken)).sessionId,next.sessionId);
  let ran=false;
  // Replay revocation must commit even if the success finalizer would fail.
  await assert.rejects(rotateRefreshSession(pool,first.refreshToken,async()=>{ran=true;throw Error('must not run');}),InvalidRefreshSessionError);
  assert.equal(ran,false);
  await assert.rejects(service.verify(next.accessToken),InvalidAccessTokenError);
  assert.deepEqual(await snapshot(b.userId),foreignBefore);
  assert.equal((await service.verify(foreign.accessToken)).userId,b.userId);
  const after=await snapshot(a.userId);
  assert.deepEqual(after.events.map(x=>x.event_type).sort(),['EMAIL_LOGIN','REFRESH_REJECTED','REFRESH_ROTATED'].sort());
  console.log('AUTH-03c5a PASS: precommit token finalization, failed signing rollback, old-token recovery, committed replay revocation and account isolation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c5a FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

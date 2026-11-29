'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes,randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount,InvalidEmailCredentialsError}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issuePasswordResetToken,resetEmailPassword}=require('./apps/api/dist/auth-password-reset.cjs');
const {revokeRefreshFamily,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createSessionManager,SessionManagementUnavailableError}=require('./apps/api/dist/auth-session-manager.cjs');
const {recordSecurityEvent}=require('./apps/api/dist/auth-security-events.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='audit_'+randomBytes(5).toString('hex'),ids=[];
const password='violet comet orchard 47',replacement='seven silver rivers under moonlight',clientIp='192.0.2.1';
const limiter={check:async()=>({allowed:true})};
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}};
const service=createAccessTokenService(config);
const manager=createSessionManager({pool,accessTokens:service,limiter});
const req=(s,extra={})=>({accessToken:s.accessToken,clientIp,...extra});
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
const login=(a,p=password)=>service.login({email:a.email,password:p,clientIp});
const refresh=s=>service.refresh({refreshToken:s.refreshToken,clientIp});
async function events(id){return (await pool.query('SELECT user_id,event_type,actor_family_id,target_family_id,occurred_at FROM auth_security_events WHERE user_id=$1 ORDER BY occurred_at,id',[id])).rows;}
async function count(id,type){return (await events(id)).filter(e=>e.event_type===type).length;}
async function active(id){return (await pool.query("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL",[id])).rows[0].n;}
async function main(){
  const a=await create('alice'),b=await create('bob');
  await assert.rejects(login(a,'wrong but sufficiently long'),InvalidEmailCredentialsError);
  assert.equal((await events(a.userId)).length,0);
  const x=await login(a),y=await login(a),z=await login(b);
  assert.equal(await count(a.userId,'EMAIL_LOGIN'),2);
  const next=await refresh(x);
  assert.equal(await count(a.userId,'REFRESH_ROTATED'),1);
  await assert.rejects(refresh(x),InvalidRefreshSessionError);
  assert.equal(await count(a.userId,'REFRESH_REJECTED'),1);
  const rejected=(await events(a.userId)).find(e=>e.event_type==='REFRESH_REJECTED');
  assert.equal(rejected.actor_family_id,next.refreshFamilyId);
  // Force a real SQL error so PostgreSQL enters failed-transaction state.
  const replay=await login(a),successor=await refresh(replay);
  const auditDown={query:(...args)=>pool.query(...args),connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('INSERT INTO auth_security_events')?c.query('SELECT 1/0'):c.query(sql,args),release:()=>c.release()};}};
  const brokenRefresh=createAccessTokenService({...config,pool:auditDown});
  await assert.rejects(brokenRefresh.refresh({refreshToken:replay.refreshToken,clientIp}),InvalidRefreshSessionError);
  assert.equal(await count(a.userId,'REFRESH_REJECTED'),1);
  assert.ok((await pool.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[successor.sessionId])).rows[0].revoked_at);
  await assert.rejects(service.verify(successor.accessToken),InvalidAccessTokenError);
  assert.equal((await service.verify(z.accessToken)).userId,b.userId);
  // Normal successful refresh remains atomic: audit failure must roll back rotation.
  const retry=await login(a);
  await assert.rejects(brokenRefresh.refresh({refreshToken:retry.refreshToken,clientIp}));
  assert.equal((await pool.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[retry.sessionId])).rows[0].revoked_at,null);
  const retryNext=await refresh(retry);await revokeRefreshFamily(pool,retryNext.refreshToken);
  const other=await login(a);
  await manager.revokeDevice(req(y,{familyId:z.refreshFamilyId}));
  await manager.revokeDevice(req(y,{familyId:randomUUID()}));
  assert.equal(await count(a.userId,'DEVICE_REVOKED'),0);
  await manager.revokeDevice(req(y,{familyId:other.refreshFamilyId}));
  await manager.revokeDevice(req(y,{familyId:other.refreshFamilyId}));
  const remote=(await events(a.userId)).filter(e=>e.event_type==='DEVICE_REVOKED');
  assert.equal(remote.length,1);assert.equal(remote[0].actor_family_id,y.refreshFamilyId);assert.equal(remote[0].target_family_id,other.refreshFamilyId);
  await manager.logoutCurrent(req(y));
  assert.equal(await count(a.userId,'LOGOUT_CURRENT'),1);
  const w=await login(a);
  await revokeRefreshFamily(pool,w.refreshToken);
  assert.equal(await count(a.userId,'REFRESH_REVOKED'),2);
  const q=await login(a);await login(a);
  // Audit insert failure after mutation must roll back the entire logout.
  const broken={query:(...args)=>pool.query(...args),connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('INSERT INTO auth_security_events')?Promise.reject(Error('injected audit failure')):c.query(sql,args),release:()=>c.release()};}};
  const bad=createSessionManager({pool:broken,accessTokens:service,limiter});
  await assert.rejects(bad.logoutAll(req(q)),SessionManagementUnavailableError);
  assert.equal(await active(a.userId),2);assert.equal(await count(a.userId,'LOGOUT_ALL'),0);
  await manager.logoutAll(req(q));
  assert.equal(await active(a.userId),0);assert.equal(await count(a.userId,'LOGOUT_ALL'),1);
  await login(a);
  const token=await issuePasswordResetToken(pool,a.email);
  await resetEmailPassword(pool,token.token,replacement);
  assert.equal(await count(a.userId,'PASSWORD_RESET'),1);assert.equal(await active(a.userId),0);
  assert.equal((await events(b.userId)).length,1);assert.equal(await active(b.userId),1);
  await assert.rejects(recordSecurityEvent(pool,'PASSWORD_RESET',a.userId,password),TypeError);
  await assert.rejects(recordSecurityEvent(pool,'UNKNOWN',a.userId),TypeError);
  await assert.rejects(pool.query("INSERT INTO auth_security_events(user_id,event_type) VALUES($1,'EMAIL_LOGIN')",[a.userId]),{code:'23514'});
  const all=JSON.stringify(await events(a.userId));
  for(const secret of [password,replacement,a.email,clientIp,x.refreshToken,x.accessToken,token.token])assert.ok(!all.includes(secret));
  await pool.query('DELETE FROM auth_users WHERE id=$1',[a.userId]);assert.equal((await events(a.userId)).length,0);
  // Dedicated fixture persists until the repeated-migration check.
  await pool.query("INSERT INTO auth_security_events(user_id,event_type) SELECT id,'PASSWORD_RESET' FROM auth_users WHERE username='ci-auth-persist'");
  console.log('AUTH-03c3 PASS: transactional audit, replay record, no cross-account targets, rollback, strict schema, secret exclusion and account deletion cascade.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c3 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

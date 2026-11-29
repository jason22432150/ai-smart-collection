'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {InvalidRefreshSessionError,revokeRefreshFamily}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createSessionManager,SessionManagementRejectedError,SessionManagementUnavailableError}=require('./apps/api/dist/auth-session-manager.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='auth03c2_'+randomBytes(5).toString('hex'),ids=[],calls=[];
const password='violet comet orchard 47',clientIp='192.0.2.1';
const limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const service=createAccessTokenService({pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}});
const manager=createSessionManager({pool,accessTokens:service,limiter});
const req=(s,extra={})=>({accessToken:s.accessToken,clientIp,...extra});
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
const login=(a,deviceLabel)=>service.login({email:a.email,password,clientIp},{deviceLabel});
const refresh=s=>service.refresh({refreshToken:s.refreshToken,clientIp});
async function active(userId){return (await pool.query("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL",[userId])).rows[0].n;}
async function invalid(s){
  await assert.rejects(service.verify(s.accessToken),InvalidAccessTokenError);
  await assert.rejects(refresh(s),InvalidRefreshSessionError);
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function main(){
  const alice=await create('alice'),bob=await create('bob');
  const a=await login(alice,'first'),b=await login(alice,'second'),foreign=await login(bob,'private');
  const rotated=await refresh(a);
  assert.deepEqual(await manager.logoutCurrent(req(rotated,{userId:bob.userId,familyId:b.refreshFamilyId})),{accepted:true});
  assert.equal(calls.at(-1).action,'sessionLogout');
  assert.equal(await active(alice.userId),1);assert.equal(await active(bob.userId),1);
  await invalid(rotated);
  await assert.rejects(manager.logoutCurrent(req(rotated)),SessionManagementRejectedError);
  assert.equal((await service.verify(b.accessToken)).userId,alice.userId);
  // Race a different family refresh against logout-all. The account lock ensures
  // a successor cannot escape the completed revocation.
  const c=await login(alice,'third');
  const results=await Promise.allSettled([refresh(c),manager.logoutAll(req(b,{userId:bob.userId}))]);
  assert.equal(results[1].status,'fulfilled');assert.deepEqual(results[1].value,{accepted:true});
  if(results[0].status==='fulfilled')await invalid(results[0].value);
  else assert.ok(results[0].reason instanceof InvalidRefreshSessionError||results[0].reason instanceof InvalidAccessTokenError);
  assert.equal(await active(alice.userId),0);assert.equal(await active(bob.userId),1);
  await invalid(b);await invalid(c);
  assert.equal((await service.verify(foreign.accessToken)).userId,bob.userId);
  // New login after committed logout-all is permitted.
  const d=await login(alice,'new login'),e=await login(alice,'other');
  const reached=deferred(),resume=deferred();
  const delayed=createSessionManager({pool,limiter,accessTokens:{verify:async token=>{const proof=await service.verify(token);reached.resolve();await resume.promise;return proof;}}});
  const stale=delayed.logoutAll(req(d)).then(value=>({value}),error=>({error}));
  const timer=setTimeout(reached.resolve,10000);await reached.promise;clearTimeout(timer);
  try{await revokeRefreshFamily(pool,d.refreshToken);}finally{resume.resolve();}
  assert.ok((await stale).error instanceof SessionManagementRejectedError);
  assert.equal(await active(alice.userId),1);
  assert.equal((await service.verify(e.accessToken)).userId,alice.userId);
  const denied=createSessionManager({pool:{connect(){throw Error('unexpected DB');}},accessTokens:{verify(){throw Error('unexpected verify');}},limiter:{check:async()=>({allowed:false})}});
  await assert.rejects(denied.logoutAll(req(e)),SessionManagementRejectedError);
  await assert.rejects(denied.logoutCurrent(req(e)),SessionManagementRejectedError);
  const offline=createSessionManager({pool,accessTokens:service,limiter:{check:async()=>{throw Error('private failure');}}});
  await assert.rejects(offline.logoutAll(req(e)),SessionManagementUnavailableError);
  const brokenPool={connect:async()=>{const c=await pool.connect();return {query:async(sql,args)=>{const result=await c.query(sql,args);if(sql.startsWith('UPDATE auth_sessions SET revoked_at='))throw Error('injected after update');return result;},release:()=>c.release()};}};
  const broken=createSessionManager({pool:brokenPool,accessTokens:service,limiter});
  await assert.rejects(broken.logoutAll(req(e)),SessionManagementUnavailableError);
  assert.equal(await active(alice.userId),1);
  assert.deepEqual(await manager.logoutAll(req(e)),{accepted:true});
  assert.equal(await active(alice.userId),0);
  assert.equal((await service.verify(foreign.accessToken)).userId,bob.userId);
  console.log('AUTH-03c2 PASS: current/all logout, JWT/refresh revocation, concurrent rotation, stale actor, rollback, cross-user isolation and fail-closed limits.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c2 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

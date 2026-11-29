'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes,randomUUID,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {revokeRefreshFamily,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createSessionManager,SessionManagementRejectedError,SessionManagementUnavailableError}=require('./apps/api/dist/auth-session-manager.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='auth03c1_'+randomBytes(5).toString('hex'),ids=[],calls=[];
const password='violet comet orchard 47',ip='192.0.2.1';
const limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const service=createAccessTokenService({pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}});
const manager=createSessionManager({pool,accessTokens:service,limiter});
const req=(s,extra={})=>({accessToken:s.accessToken,clientIp:ip,...extra});
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
const login=(a,deviceLabel)=>service.login({email:a.email,password,clientIp:ip},{deviceLabel});
async function active(userId,familyId){return (await pool.query("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1 AND refresh_family_id=$2 AND revoked_at IS NULL",[userId,familyId])).rows[0].n;}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function main(){
  const alice=await create('alice'),bob=await create('bob');
  const current=await login(alice,'MacBook'),other=await login(alice,'iPhone'),foreign=await login(bob,'Private device');
  const first=await manager.list(req(current,{limit:1,userId:bob.userId}));
  assert.equal(first.items.length,1);assert.ok(first.nextCursor);
  const second=await manager.list(req(current,{limit:1,after:first.nextCursor}));
  assert.equal(second.items.length,1);assert.equal(second.nextCursor,null);
  const listed=[...first.items,...second.items];
  assert.deepEqual(new Set(listed.map(x=>x.familyId)),new Set([current.refreshFamilyId,other.refreshFamilyId]));
  assert.equal(listed.find(x=>x.current).familyId,current.refreshFamilyId);
  const prior=listed.find(x=>x.familyId===other.refreshFamilyId);
  assert.equal(prior.deviceLabel,'iPhone');
  assert.deepEqual(Object.keys(prior).sort(),['createdAt','current','deviceLabel','expiresAt','familyId','lastRefreshAt']);
  assert.equal(calls.at(-1).action,'sessionList');
  assert.equal(calls.at(-1).subject,createHash('sha256').update(current.accessToken).digest('hex'));
  const rotated=await service.refresh({refreshToken:other.refreshToken,clientIp:ip});
  const updated=(await manager.list(req(current))).items.find(x=>x.familyId===other.refreshFamilyId);
  assert.equal(updated.createdAt,prior.createdAt);assert.equal(updated.deviceLabel,prior.deviceLabel);
  assert.ok(updated.lastRefreshAt>=prior.lastRefreshAt);
  await assert.rejects(manager.list(req(other)),SessionManagementRejectedError);
  await assert.rejects(manager.list(req(current,{limit:101})),SessionManagementRejectedError);
  await assert.rejects(manager.list(req(current,{after:'bad'})),SessionManagementRejectedError);
  await assert.rejects(manager.revokeDevice(req(current,{familyId:current.refreshFamilyId})),SessionManagementRejectedError);
  await assert.rejects(manager.revokeDevice(req(current,{familyId:current.refreshFamilyId.toUpperCase()})),SessionManagementRejectedError);
  assert.deepEqual(await manager.revokeDevice(req(current,{familyId:foreign.refreshFamilyId})),{accepted:true});
  assert.deepEqual(await manager.revokeDevice(req(current,{familyId:randomUUID()})),{accepted:true});
  assert.equal(await active(bob.userId,foreign.refreshFamilyId),1);
  assert.deepEqual(await manager.revokeDevice(req(current,{familyId:other.refreshFamilyId})),{accepted:true});
  assert.deepEqual(await manager.revokeDevice(req(current,{familyId:other.refreshFamilyId})),{accepted:true});
  assert.equal(await active(alice.userId,other.refreshFamilyId),0);
  await assert.rejects(service.verify(rotated.accessToken),InvalidAccessTokenError);
  assert.equal((await manager.list(req(current))).items.length,1);
  const raced=await login(alice,'Race device');
  const race=await Promise.allSettled([service.refresh({refreshToken:raced.refreshToken,clientIp:ip}),manager.revokeDevice(req(current,{familyId:raced.refreshFamilyId}))]);
  assert.equal(race[1].status,'fulfilled');
  if(race[0].status==='rejected')assert.ok(race[0].reason instanceof InvalidRefreshSessionError||race[0].reason instanceof InvalidAccessTokenError);
  if(race[0].status==='fulfilled')await assert.rejects(service.verify(race[0].value.accessToken),InvalidAccessTokenError);
  assert.equal(await active(alice.userId,raced.refreshFamilyId),0);
  const target=await login(alice,'Protected target');
  // Pause after actual JWT verification; revoke actor before the management transaction.
  const reached=deferred(),resume=deferred();
  const delayed=createSessionManager({pool,limiter,accessTokens:{verify:async token=>{const proof=await service.verify(token);reached.resolve();await resume.promise;return proof;}}});
  const pending=delayed.revokeDevice(req(current,{familyId:target.refreshFamilyId})).then(value=>({value}),error=>({error}));
  const timer=setTimeout(reached.resolve,10000);await reached.promise;clearTimeout(timer);
  try{await revokeRefreshFamily(pool,current.refreshToken);}finally{resume.resolve();}
  assert.ok((await pending).error instanceof SessionManagementRejectedError);
  assert.equal(await active(alice.userId,target.refreshFamilyId),1);
  await assert.rejects(manager.list(req(current)),SessionManagementRejectedError);
  const denied=createSessionManager({pool:{connect(){throw Error('must not connect');}},accessTokens:{verify(){throw Error('must not verify');}},limiter:{check:async()=>({allowed:false})}});
  await assert.rejects(denied.list(req(target)),SessionManagementRejectedError);
  const offline=createSessionManager({pool,accessTokens:service,limiter:{check:async()=>{throw Error('private backend failure');}}});
  await assert.rejects(offline.list(req(target)),SessionManagementUnavailableError);
  await pool.query("UPDATE auth_sessions SET created_at=NOW()-interval '2 days',expires_at=NOW()-interval '1 day' WHERE id=$1",[target.sessionId]);
  await assert.rejects(manager.list(req(target)),SessionManagementRejectedError);
  assert.equal((await service.verify(foreign.accessToken)).userId,bob.userId);
  console.log('AUTH-03c1 PASS: owner-scoped device pagination, stable family identity, idempotent remote logout, refresh race and stale actor rejection.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c1 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issueRefreshSession,rotateRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError,AccessTokenUnavailableError}=require('./apps/api/dist/auth-access-token.cjs');
const {createSessionManager}=require('./apps/api/dist/auth-session-manager.cjs');
const {pruneAuthRetention}=require('./apps/api/dist/auth-retention.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const prefix='delivery_'+randomBytes(5).toString('hex'),ids=[];
const password='violet comet orchard 47',clientIp='192.0.2.1';
const limiter={check:async()=>({allowed:true})};
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}};
const service=createAccessTokenService(config);
const manager=createSessionManager({pool,accessTokens:service,limiter});
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
const login=a=>service.login({email:a.email,password,clientIp});
const refresh=s=>service.refresh({refreshToken:s.refreshToken,clientIp});
async function row(s){return (await pool.query('SELECT * FROM auth_sessions WHERE id=$1',[s.sessionId])).rows[0];}
async function expirePending(s){await pool.query("UPDATE auth_sessions SET delivery_deadline=clock_timestamp()-interval '1 second' WHERE id=$1 AND delivery_confirmed_at IS NULL",[s.sessionId]);}
async function main(){
  const a=await create('alice'),b=await create('bob');
  const current=await login(a),foreign=await login(b);
  const pending=await row(current);
  assert.equal(pending.delivery_confirmed_at,null);
  assert.equal(pending.delivery_deadline.toISOString(),current.confirmBy);
  assert.ok(pending.delivery_deadline.getTime()-pending.created_at.getTime()<=301000);
  const claims=await Promise.all([service.verify(current.accessToken),service.verify(current.accessToken)]);
  assert.deepEqual(claims,[{userId:a.userId,sessionId:current.sessionId},{userId:a.userId,sessionId:current.sessionId}]);
  const confirmed=await row(current);
  assert.ok(confirmed.delivery_confirmed_at);
  await service.verify(current.accessToken);
  assert.equal((await row(current)).delivery_confirmed_at.toISOString(),confirmed.delivery_confirmed_at.toISOString());
  // A confirmed session remains valid after its delivery window.
  await pool.query("UPDATE auth_sessions SET delivery_confirmed_at=clock_timestamp()-interval '2 minutes',delivery_deadline=clock_timestamp()-interval '1 minute' WHERE id=$1",[current.sessionId]);
  assert.equal((await service.verify(current.accessToken)).userId,a.userId);
  const lost=await login(a);
  await expirePending(lost);
  await assert.rejects(service.verify(lost.accessToken),InvalidAccessTokenError);
  assert.equal((await row(lost)).delivery_confirmed_at,null);
  const listing=await manager.list({accessToken:current.accessToken,clientIp});
  assert.ok(!listing.items.some(x=>x.familyId===lost.refreshFamilyId));
  await assert.rejects(refresh(lost),InvalidRefreshSessionError);
  assert.ok((await row(lost)).revoked_at);
  await pruneAuthRetention(pool);
  assert.ok(await row(lost)); // Keep expired pending hashes until absolute expiry + grace.
  const pendingRefresh=await login(a);
  const rotated=await refresh(pendingRefresh);
  assert.equal(rotated.refreshFamilyId,pendingRefresh.refreshFamilyId);
  assert.equal((await row(rotated)).delivery_confirmed_at,null);
  await assert.rejects(service.verify(pendingRefresh.accessToken),InvalidAccessTokenError);
  await assert.rejects(refresh(pendingRefresh),InvalidRefreshSessionError);
  await assert.rejects(service.verify(rotated.accessToken),InvalidAccessTokenError);
  const noDelivery=await login(a);
  const newer=await refresh(noDelivery);
  await expirePending(newer);
  await assert.rejects(refresh(newer),InvalidRefreshSessionError);
  await assert.rejects(service.verify(newer.accessToken),InvalidAccessTokenError);
  const rollback=await login(a);
  const brokenPool={query:(...args)=>pool.query(...args),connect:async()=>{
    const c=await pool.connect();
    return {query:async(sql,args)=>{const result=await c.query(sql,args);if(sql.includes('SET delivery_confirmed_at=stamp.t'))throw Error('injected confirmation failure');return result;},release:()=>c.release()};
  }};
  const broken=createAccessTokenService({...config,pool:brokenPool});
  await assert.rejects(broken.verify(rollback.accessToken),AccessTokenUnavailableError);
  assert.equal((await row(rollback)).delivery_confirmed_at,null);
  assert.equal((await service.verify(rollback.accessToken)).userId,a.userId);
  const legacy=await issueRefreshSession(pool,a.userId);
  assert.equal((await row(legacy)).delivery_deadline,null);
  const legacyNext=await rotateRefreshSession(pool,legacy.refreshToken);
  assert.equal((await row(legacyNext)).delivery_deadline,null);
  assert.equal((await service.verify(foreign.accessToken)).userId,b.userId);
  console.log('AUTH-03c5b PASS: bounded unconfirmed lifetime, concurrent first use, rollback, lost response, refresh replay, retention and legacy compatibility.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c5b FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

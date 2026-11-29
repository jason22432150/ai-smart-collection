'use strict';
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {createOidcAttemptService,OidcAttemptRejectedError,OidcAttemptUnavailableError}=require('./apps/api/dist/auth-oidc-attempt.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const clientIp='192.0.2.1',secret=randomBytes(32),binding=randomBytes(32).toString('base64url'),other=randomBytes(32).toString('base64url');
const profiles=[
  {id:'google-web',provider:'GOOGLE',clientId:'test-google.example',redirectUri:'https://example.test/auth/google/callback'},
  {id:'apple-web',provider:'APPLE',clientId:'test.apple.web',redirectUri:'https://example.test/auth/apple/callback'},
];
const calls=[],states=[];
const limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const config={pool,limiter,secret,profiles};
const service=createOidcAttemptService(config);
const replica=createOidcAttemptService(config);
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
const req=(profileId='google-web',clientBinding=binding)=>({profileId,clientBinding,clientIp});
async function begin(p='google-web'){const attempt=await service.begin(req(p));states.push(hash(attempt.state));return attempt;}
const callback=(a,extra={})=>({...req(a.profileId),state:a.state,...extra});
async function main(){
  const a=await begin(),b=await begin();
  assert.notEqual(a.state,b.state);assert.notEqual(a.nonce,b.nonce);assert.equal(a.pkce.method,'S256');
  assert.equal(calls.at(-1).action,'oidcBegin');
  const stored=(await pool.query('SELECT * FROM auth_oidc_attempts WHERE state_hash=$1',[hash(a.state)])).rows[0];
  assert.ok(stored);assert.ok(stored.expires_at.getTime()-stored.created_at.getTime()<=301000);
  for(const value of [a.state,a.nonce,binding,a.pkce.challenge])assert.ok(!JSON.stringify(stored).includes(value));
  await assert.rejects(service.consume(callback(a,{clientBinding:other})),OidcAttemptRejectedError);
  await assert.rejects(service.consume(callback(a,{profileId:'apple-web'})),OidcAttemptRejectedError);
  const changed=createOidcAttemptService({...config,profiles:[{...profiles[0],redirectUri:'https://example.test/auth/changed'},profiles[1]]});
  await assert.rejects(changed.consume(callback(a)),OidcAttemptRejectedError);
  const differentKey=createOidcAttemptService({...config,secret:randomBytes(32)});
  await assert.rejects(differentKey.consume(callback(a)),OidcAttemptRejectedError);
  const consumed=await replica.consume(callback(a));
  assert.equal(consumed.expectedNonce,a.nonce);
  assert.equal(createHash('sha256').update(consumed.codeVerifier,'ascii').digest('base64url'),a.pkce.challenge);
  assert.equal(calls.at(-1).subject,hash(a.state));assert.equal(calls.at(-1).action,'oidcConsume');
  await assert.rejects(service.consume(callback(a)),OidcAttemptRejectedError);
  const race=await Promise.allSettled([service.consume(callback(b)),replica.consume(callback(b))]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(race.find(x=>x.status==='rejected').reason instanceof OidcAttemptRejectedError);
  const apple=await begin('apple-web');
  assert.equal(apple.pkce,null);
  const result=await service.consume(callback(apple));assert.equal(result.expectedNonce,apple.nonce);assert.equal(result.codeVerifier,null);
  const expired=await begin();
  await pool.query("UPDATE auth_oidc_attempts SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE state_hash=$1",[hash(expired.state)]);
  await assert.rejects(service.consume(callback(expired)),OidcAttemptRejectedError);
  await begin();assert.equal((await pool.query('SELECT state_hash FROM auth_oidc_attempts WHERE state_hash=$1',[hash(expired.state)])).rowCount,0);
  const pending=await begin();
  const denied=createOidcAttemptService({...config,limiter:{check:async()=>({allowed:false})}});
  await assert.rejects(denied.consume(callback(pending)),OidcAttemptRejectedError);
  await assert.rejects(denied.begin(req()),OidcAttemptRejectedError);
  const unavailable=createOidcAttemptService({...config,limiter:{check:async()=>{throw Error('secret backend details');}}});
  await assert.rejects(unavailable.consume(callback(pending)),OidcAttemptUnavailableError);
  assert.equal((await service.consume(callback(pending))).expectedNonce,pending.nonce);
  await assert.rejects(service.begin(req('unknown')),OidcAttemptRejectedError);
  await assert.rejects(service.begin(req('google-web','bad')),OidcAttemptRejectedError);
  for(const redirectUri of ['http://example.test/callback','https://user@example.test/callback','https://example.test/callback?x=1','https://example.test/callback#x'])assert.throws(()=>createOidcAttemptService({...config,profiles:[{...profiles[0],redirectUri}]}),TypeError);
  console.log('AUTH-04a PASS: state/binding/profile/key isolation, single-use race, nonce and PKCE derivation, expiry, rate-limit failure and redirect configuration.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04a FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(states.length)await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

'use strict';
// CI only: use the actual disposable Compose Redis via redis-cli (no npm client yet).
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {createAuthRateLimiter,RateLimitUnavailableError}=require('../apps/api/src/auth-rate-limit.cjs');
const exec=promisify(execFile);
const namespace='ci-'+randomBytes(5).toString('hex');
const secret=randomBytes(32);
const prefix='auth:rl:{'+namespace+'}:';
async function cli(...args){
  const result=await exec('docker',['compose','--env-file','.env','-f','infra/compose.yaml','exec','-T','redis','redis-cli','--json',...args],{timeout:15000,maxBuffer:1024*1024});
  return JSON.parse(result.stdout);
}
const evaluate=(script,keys,args)=>cli('EVAL',script,String(keys.length),...keys,...args);
const limiter=createAuthRateLimiter({evaluate,secret,namespace});
const second=createAuthRateLimiter({evaluate,secret,namespace});
async function keys(){return cli('KEYS',prefix+'*');} // disposable CI namespace only
async function main(){
  const input={clientIp:'192.0.2.1',subject:'one@example.test'};
  assert.equal((await limiter.check('passwordForgot',input)).allowed,true);
  const denied=await second.check('passwordForgot',{clientIp:'192.0.2.2',subject:input.subject});
  assert.equal(denied.allowed,false);assert.ok(denied.retryAfterMs>0);
  const found=await keys();
  assert.equal(found.length,4,'denied request must not create counters');
  for(const key of found){
    assert.ok(!key.includes(input.subject));assert.ok(!key.includes(input.clientIp));
    assert.equal(await cli('GET',key),'1');
    assert.ok((await cli('PTTL',key))>0);
  }
  const cooldown=found.find(x=>x.includes(':cooldown:'));
  await cli('PEXPIRE',cooldown,'50');
  await new Promise(r=>setTimeout(r,150));
  assert.equal((await second.check('passwordForgot',input)).allowed,true);
  const attempts=await Promise.all(Array.from({length:12},(_,i)=>(i%2?limiter:second).check('login',{clientIp:'198.51.100.'+(i+1),subject:'race@example.test'})));
  assert.equal(attempts.filter(x=>x.allowed).length,10);
  assert.equal(attempts.filter(x=>!x.allowed).length,2);
  const loginSubject=(await keys()).find(x=>x.includes(':login:subject:'));
  assert.equal(await cli('GET',loginSubject),'10');
  const global=prefix+'login:global';
  assert.equal(await cli('GET',global),'10');
  assert.equal((await limiter.check('login',{clientIp:'198.51.100.60',subject:'different@example.test'})).allowed,true);
  // Different operation has a distinct policy and counters.
  assert.equal((await limiter.check('verifyResend',input)).allowed,true);
  // Real Redis fault: wrong data type / absent TTL must not fail open.
  await cli('SET',global,'1');
  await assert.rejects(limiter.check('login',{clientIp:'198.51.100.60',subject:'different@example.test'}),RateLimitUnavailableError);
  console.log('AUTH-02e1 PASS: Redis atomic distributed limits, subject cooldown, expiry, scope isolation, HMAC keys, concurrency, fail-closed.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-02e1 FAIL:',e);process.exitCode=1;}finally{try{const k=await keys();if(k.length)await cli('DEL',...k);}catch(e){console.error('Redis test cleanup failed:',e);process.exitCode=1;}}})();

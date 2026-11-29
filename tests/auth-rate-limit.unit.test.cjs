'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createAuthRateLimiter,RateLimitUnavailableError,canonicalIp}=require('../apps/api/src/auth-rate-limit.cjs');
test('canonical IP normalizes IPv4 mapped and IPv6 /64, rejects malformed and scoped inputs',()=>{
  assert.equal(canonicalIp('192.0.2.5'),'192.0.2.5');
  assert.equal(canonicalIp('::ffff:192.0.2.5'),'192.0.2.5');
  assert.equal(canonicalIp('::ffff:c000:205'),'192.0.2.5');
  assert.equal(canonicalIp('2001:0db8:0:1:abcd:0:0:2'),'2001:db8:0:1::/64');
  assert.equal(canonicalIp('2001:db8:0:1::3'),'2001:db8:0:1::/64');
  for(const ip of ['','bad','127.0.0.01','fe80::1%eth0','192.0.2.1, 192.0.2.2',null])assert.throws(()=>canonicalIp(ip),TypeError);
});
test('keys are scoped, HMAC protected and deterministic; caller subject is not exposed',async()=>{
  const calls=[];
  const limiter=createAuthRateLimiter({secret:Buffer.alloc(32,1),evaluate:async(script,keys,args)=>{calls.push({script,keys,args});return [1,0];}});
  const subject='private@example.test';
  assert.deepEqual(await limiter.check('passwordForgot',{clientIp:'192.0.2.5',subject}),{allowed:true,retryAfterMs:0});
  await limiter.check('passwordForgot',{clientIp:'::ffff:192.0.2.5',subject});
  assert.deepEqual(calls[0].keys,calls[1].keys);
  assert.equal(calls[0].keys.length,4);
  for(const key of calls[0].keys){assert.ok(key.startsWith('auth:rl:{v1}:'));assert.ok(!key.includes(subject));assert.ok(!key.includes('192.0.2.5'));}
  await limiter.check('verifyResend',{clientIp:'192.0.2.5',subject});
  assert.notDeepEqual(calls[0].keys,calls[2].keys);
  const different=createAuthRateLimiter({secret:Buffer.alloc(32,2),evaluate:async(s,k)=>{assert.notEqual(k[1],calls[0].keys[1]);return [1,0];}});
  await different.check('passwordForgot',{clientIp:'192.0.2.5',subject});
});
test('fail closed on Redis failure or unexpected result, without exposing backend errors',async()=>{
  const input={clientIp:'192.0.2.5',subject:'a@example.test'};
  for(const result of [null,[],[1,1],[0,0],[2,10],[0,-1],[0,3600001],['1',0]]){
    const limiter=createAuthRateLimiter({secret:Buffer.alloc(32),evaluate:async()=>result});
    await assert.rejects(limiter.check('login',input),RateLimitUnavailableError);
  }
  const offline=createAuthRateLimiter({secret:Buffer.alloc(32),evaluate:async()=>{throw Error('private backend information');}});
  await assert.rejects(offline.check('login',input),{message:'auth_rate_limit_unavailable'});
  const denied=createAuthRateLimiter({secret:Buffer.alloc(32),evaluate:async()=>[0,1234]});
  assert.deepEqual(await denied.check('login',input),{allowed:false,retryAfterMs:1234});
  await assert.rejects(denied.check('constructor',input),TypeError);
  await assert.rejects(denied.check('login',{...input,subject:'x'.repeat(513)}),TypeError);
});

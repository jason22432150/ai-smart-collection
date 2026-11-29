'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {connectAuthRedis}=require('../apps/api/src/auth-redis-adapter.cjs');
const {RateLimitUnavailableError}=require('../apps/api/src/auth-rate-limit.cjs');
async function main(){
  const url=process.env.AUTH_TEST_REDIS_URL;
  const secret=randomBytes(32),namespace='adapter-'+randomBytes(5).toString('hex');
  await assert.rejects(connectAuthRedis({url,secret,namespace}),TypeError);
  const a=await connectAuthRedis({url,secret,namespace,allowPlaintext:true});
  let b;
  try{
    b=await connectAuthRedis({url,secret,namespace,allowPlaintext:true});
    const input={clientIp:'192.0.2.1',subject:'redis-adapter@example.test'};
    assert.equal((await a.check('passwordForgot',input)).allowed,true);
    assert.equal((await b.check('passwordForgot',{...input,clientIp:'192.0.2.2'})).allowed,false);
    a.close();
    await assert.rejects(a.check('login',input),RateLimitUnavailableError);
    assert.equal((await b.check('login',input)).allowed,true);
  }finally{a.close();b?.close();}
  console.log('AUTH-02e2 Redis adapter PASS');
}
main().catch(e=>{console.error('Redis adapter test failed:',e.name,e.message);process.exitCode=1;});

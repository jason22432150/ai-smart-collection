'use strict';
// Internal adapter; no HTTP routes, no implicit fallback.
const {createClient}=require('@redis/client');
const {createAuthRateLimiter,RateLimitUnavailableError}=require('./auth-rate-limit.cjs');
async function connectAuthRedis({url,secret,namespace='v1',allowPlaintext=false}={}){
  let parsed;
  try{parsed=new URL(url);}catch{throw new TypeError('invalid_auth_redis_configuration');}
  if(!['redis:','rediss:'].includes(parsed.protocol)||!parsed.hostname||parsed.search||parsed.hash||
     (parsed.protocol==='redis:'&&allowPlaintext!==true))throw new TypeError('invalid_auth_redis_configuration');
  const client=createClient({
    url,
    disableOfflineQueue:true,
    commandsQueueMaxLength:128,
    commandOptions:{timeout:2000},
    socket:{connectTimeout:3000,reconnectStrategy:false,
      ...(parsed.protocol==='rediss:'?{tls:true,rejectUnauthorized:true}:{})}
  });
  // Error events must be handled; never log raw connection URLs or credentials.
  client.on('error',()=>{});
  const limiter=createAuthRateLimiter({secret,namespace,evaluate:async(script,keys,args)=>{
    if(!client.isReady)throw new RateLimitUnavailableError();
    return client.eval(script,{keys,arguments:args});
  }});
  try{await client.connect();}
  catch{if(client.isOpen)client.destroy();throw new RateLimitUnavailableError();}
  return Object.freeze({
    check:(action,input)=>limiter.check(action,input),
    close:()=>{if(client.isOpen)client.destroy();}
  });
}
module.exports={connectAuthRedis};

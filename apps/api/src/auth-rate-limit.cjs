'use strict';
// AUTH-02e1. Redis-backed internal rate-limit policy. No HTTP routes.
const {createHmac}=require('node:crypto');
const {isIP}=require('node:net');
const MINUTE=60000;
const HOUR=60*MINUTE;
const policies=Object.freeze({
  unlinkGoogle:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  unlinkEmailBegin:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  unlinkEmailComplete:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  emailLinkBegin:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  emailLinkRequest:Object.freeze({ip:[10,HOUR],subject:[5,HOUR],global:[120,MINUTE]}),
  emailLinkMail:Object.freeze({ip:[10,HOUR],subject:[5,HOUR],global:[120,MINUTE],cooldown:[1,MINUTE]}),
  emailLinkActivate:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  googleLinkBegin:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  googleLinkComplete:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  reauthEmail:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  inviteEmailRequest:Object.freeze({ip:[10,HOUR],subject:[5,HOUR],global:[120,MINUTE],cooldown:[1,MINUTE]}),
  inviteEmailActivate:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  register:Object.freeze({ip:[8,HOUR],subject:[3,HOUR],global:[120,MINUTE]}),
  verifyResend:Object.freeze({ip:[10,HOUR],subject:[3,HOUR],global:[120,MINUTE],cooldown:[1,MINUTE]}),
  passwordForgot:Object.freeze({ip:[10,HOUR],subject:[3,HOUR],global:[120,MINUTE],cooldown:[1,MINUTE]}),
  activate:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  passwordChange:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  passwordReset:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  login:Object.freeze({ip:[40,15*MINUTE],subject:[10,15*MINUTE],global:[180,MINUTE]}),
  refresh:Object.freeze({ip:[120,15*MINUTE],subject:[10,15*MINUTE],global:[600,MINUTE]}),
  sessionList:Object.freeze({ip:[120,15*MINUTE],subject:[60,15*MINUTE],global:[600,MINUTE]}),
  sessionRevoke:Object.freeze({ip:[40,15*MINUTE],subject:[20,15*MINUTE],global:[180,MINUTE]}),
  sessionLogout:Object.freeze({ip:[60,15*MINUTE],subject:[10,15*MINUTE],global:[300,MINUTE]}),
  sessionLogoutAll:Object.freeze({ip:[20,15*MINUTE],subject:[5,15*MINUTE],global:[120,MINUTE]}),
  oidcBegin:Object.freeze({ip:[30,15*MINUTE],subject:[300,MINUTE],global:[300,MINUTE]}),
  oidcCallback:Object.freeze({ip:[60,15*MINUTE],subject:[10,15*MINUTE],global:[300,MINUTE]}),
  oidcConsume:Object.freeze({ip:[60,15*MINUTE],subject:[10,15*MINUTE],global:[300,MINUTE]}),
});
class RateLimitUnavailableError extends Error{
  constructor(){super('auth_rate_limit_unavailable');this.name='RateLimitUnavailableError';}
}
// Fixed windows begin on first admitted attempt. Atomically check ALL
// dimensions before incrementing; no partial writes on denied requests.
// All keys share a Redis Cluster hash slot. TTL bounds retained counters.
const RATE_LIMIT_SCRIPT=`
local n = #KEYS
if n < 1 or n > 8 or #ARGV ~= n * 2 then
  return redis.error_reply('invalid rate limit arguments')
end
local retry = 0
for i=1,n do
  local limit=tonumber(ARGV[2*i-1])
  local window=tonumber(ARGV[2*i])
  if not limit or not window or limit<1 or window<1 then
    return redis.error_reply('invalid rate limit policy')
  end
  local raw=redis.call('GET',KEYS[i])
  if raw then
    local count=tonumber(raw)
    local ttl=redis.call('PTTL',KEYS[i])
    if not count or count<1 or count%1~=0 or ttl<0 then
      return redis.error_reply('invalid rate limit state')
    end
    if count>=limit then retry=math.max(retry,math.max(ttl,1)) end
  end
end
if retry>0 then return {0,retry} end
for i=1,n do
  local count=redis.call('INCR',KEYS[i])
  if count==1 then redis.call('PEXPIRE',KEYS[i],ARGV[2*i]) end
end
return {1,0}
`;
function canonicalIp(input){
  if(typeof input!=='string'||input.length>64||input.includes('%'))throw new TypeError('invalid_client_ip');
  const version=isIP(input);
  if(version===4)return input;
  if(version!==6)throw new TypeError('invalid_client_ip');
  // URL normalizes IPv6 spellings. Expand and aggregate by /64 to prevent
  // rotation of IPv6 interface IDs bypassing per-client budgets.
  const value=new URL('http://['+input+']/').hostname.slice(1,-1);
  const sides=value.split('::');
  const left=sides[0]?sides[0].split(':'):[];
  const right=sides[1]?sides[1].split(':'):[];
  const words=sides.length===2?[...left,...Array(8-left.length-right.length).fill('0'),...right]:left;
  const nums=words.map(x=>parseInt(x,16));
  if(nums.length!==8||nums.some(x=>!Number.isInteger(x)||x<0||x>65535))throw new TypeError('invalid_client_ip');
  if(nums.slice(0,5).every(x=>x===0)&&nums[5]===65535){
    return [nums[6]>>8,nums[6]&255,nums[7]>>8,nums[7]&255].join('.');
  }
  return nums.slice(0,4).map(x=>x.toString(16)).join(':')+'::/64';
}
function createAuthRateLimiter({evaluate,secret,namespace='v1'}){
  if(typeof evaluate!=='function'||!Buffer.isBuffer(secret)||secret.length<32||secret.length>128||
     typeof namespace!=='string'||!(/^[a-z0-9-]{1,32}$/).test(namespace))throw new TypeError('invalid_rate_limit_configuration');
  const keySecret=Buffer.from(secret);
  const prefix='auth:rl:{'+namespace+'}:';
  const digest=(scope,value)=>createHmac('sha256',keySecret).update(scope).update('\0').update(value).digest('hex');
  return Object.freeze({
    async check(action,{clientIp,subject}={}){
      if(!Object.hasOwn(policies,action))throw new TypeError('invalid_rate_limit_action');
      const ip=canonicalIp(clientIp);
      // Caller passes already-normalized Email or a token hash. Never raw
      // passwords/tokens. Invalid subjects can use a fixed sentinel.
      if(typeof subject!=='string'||subject.length<1||Buffer.byteLength(subject,'utf8')>512||subject.includes('\0'))throw new TypeError('invalid_rate_limit_subject');
      const policy=policies[action];
      const keys=[prefix+action+':ip:'+digest('ip',ip),prefix+action+':subject:'+digest('subject',subject),prefix+action+':global'];
      const args=[...policy.ip,...policy.subject,...policy.global].map(String);
      if(policy.cooldown){keys.push(prefix+action+':cooldown:'+digest('subject',subject));args.push(...policy.cooldown.map(String));}
      try{
        const reply=await evaluate(RATE_LIMIT_SCRIPT,keys,args);
        if(!Array.isArray(reply)||reply.length!==2||![0,1].includes(reply[0])||
           !Number.isSafeInteger(reply[1])||reply[1]<0||reply[1]>HOUR||
           (reply[0]===1?reply[1]!==0:reply[1]===0))throw Error('invalid Redis result');
        return Object.freeze({allowed:reply[0]===1,retryAfterMs:reply[1]});
      }catch{throw new RateLimitUnavailableError();}
    }
  });
}
module.exports={createAuthRateLimiter,RateLimitUnavailableError,canonicalIp};

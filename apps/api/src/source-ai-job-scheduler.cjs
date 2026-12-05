'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
const validInterval=n=>Number.isSafeInteger(n)&&n>=1000&&n<=300000;
// Internal scheduler only. No credentials, process entrypoint or auto approval.
function createSourceAiJobScheduler({worker,intervalMs=5000,maxBackoffMs=60000}={}){
 if(typeof worker?.runOnce!=='function'||!validInterval(intervalMs)||!validInterval(maxBackoffMs)||maxBackoffMs<intervalMs)throw TypeError('invalid_ai_scheduler_configuration');
 const runOnce=worker.runOnce.bind(worker);
 let active=false;
 return Object.freeze({get busy(){return active;},async run({signal,once=false,log=()=>{},wait=ms=>sleep(ms,undefined,{signal})}={}){
  if(active||typeof once!=='boolean'||typeof log!=='function'||typeof wait!=='function'||signal?.aborted)throw Error('ai_scheduler_unavailable');
  active=true;
  let failures=0;
  try{
   while(!signal?.aborted){
    let outcome;
    try{
     outcome=await runOnce({signal});
     if(!['IDLE','COMPLETED','REJECTED','PROVIDER_UNAVAILABLE'].includes(outcome))outcome='FAILED';
    }catch{outcome='FAILED';}
    // Deliberately exclude request IDs, text, exceptions and model details.
    log(Object.freeze({event:'source_ai_scheduler_cycle',outcome}));
    if(once)return !signal?.aborted&&['IDLE','COMPLETED'].includes(outcome)?0:1;
    if(signal?.aborted)break;
    failures=['FAILED','REJECTED','PROVIDER_UNAVAILABLE'].includes(outcome)?Math.min(16,failures+1):0;
    const delay=failures?Math.min(maxBackoffMs,intervalMs*2**(failures-1)):intervalMs;
    try{await wait(delay);}catch(e){if(!signal?.aborted)throw Error('ai_scheduler_wait_failed');}
   }
   return once?1:0;
  }finally{active=false;}
 }});
}
module.exports={createSourceAiJobScheduler};

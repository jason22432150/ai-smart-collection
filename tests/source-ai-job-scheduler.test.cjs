'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSourceAiJobScheduler}=require('../apps/api/src/source-ai-job-scheduler.cjs');
test('invalid configuration fails closed',()=>{
 for(const opts of [{},{worker:{}},{worker:{runOnce(){}},intervalMs:999},{worker:{runOnce(){}},intervalMs:1000,maxBackoffMs:999},{worker:{runOnce(){}},intervalMs:300001},{worker:{runOnce(){}},intervalMs:'5000'}]){
  assert.throws(()=>createSourceAiJobScheduler(opts),/invalid_ai_scheduler_configuration/);
 }
});
test('once accepts completed or idle only and never sleeps',async()=>{
 for(const outcome of ['IDLE','COMPLETED','REJECTED','unexpected',null]){
  const logs=[];
  const scheduler=createSourceAiJobScheduler({worker:{async runOnce(){return outcome;}}});
  assert.equal(await scheduler.run({once:true,log:r=>logs.push(r),wait:()=>assert.fail('once slept')}),['IDLE','COMPLETED'].includes(outcome)?0:1);
  assert.deepEqual(logs,[{event:'source_ai_scheduler_cycle',outcome:['IDLE','COMPLETED','REJECTED'].includes(outcome)?outcome:'FAILED'}]);
  assert.equal(scheduler.busy,false);
 }
});
test('bounded backoff, reset, serial invocation and redacted errors',async()=>{
 const stop=new AbortController(),delays=[],logs=[],outcomes=['REJECTED','REJECTED','throw','REJECTED','COMPLETED','REJECTED','IDLE'];
 let n=0,inFlight=0;
 const scheduler=createSourceAiJobScheduler({intervalMs:1000,maxBackoffMs:3000,worker:{async runOnce({signal}){
  assert.equal(signal,stop.signal);assert.equal(++inFlight,1);
  try{await Promise.resolve();const v=outcomes[n++];if(v==='throw')throw Error('private article text');return v;}
  finally{inFlight--;}
 }}});
 assert.equal(await scheduler.run({signal:stop.signal,log:r=>logs.push(r),wait:async ms=>{delays.push(ms);if(n===outcomes.length)stop.abort();}}),0);
 assert.deepEqual(delays,[1000,2000,3000,3000,1000,1000,1000]);
 assert.equal(logs[2].outcome,'FAILED');assert.ok(!JSON.stringify(logs).includes('private article'));
 assert.equal(n,7);assert.equal(inFlight,0);
});
test('concurrent runs are rejected; cancellation waits for in-flight call and never claims again',async()=>{
 const stop=new AbortController();let enter,release,calls=0;
 const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
 const scheduler=createSourceAiJobScheduler({worker:{async runOnce({signal}){calls++;enter();await gate;assert.ok(signal.aborted);return 'REJECTED';}}});
 const pending=scheduler.run({signal:stop.signal,wait:()=>assert.fail('must not wait')});
 await entered;
 assert.equal(scheduler.busy,true);
 await assert.rejects(scheduler.run({once:true}),/ai_scheduler_unavailable/);
 stop.abort();assert.equal(scheduler.busy,true);release();
 assert.equal(await pending,0);assert.equal(calls,1);assert.equal(scheduler.busy,false);
 await assert.rejects(scheduler.run({signal:stop.signal}),/ai_scheduler_unavailable/);
});
test('abort interrupts default timer and releases scheduler',async()=>{
 const stop=new AbortController();let calls=0;
 const scheduler=createSourceAiJobScheduler({intervalMs:60000,worker:{async runOnce(){calls++;return 'IDLE';}}});
 assert.equal(await scheduler.run({signal:stop.signal,log:()=>setImmediate(()=>stop.abort())}),0);
 assert.equal(calls,1);assert.equal(scheduler.busy,false);
});
test('timer failure is generic and does not strand active state',async()=>{
 const scheduler=createSourceAiJobScheduler({worker:{async runOnce(){return 'IDLE';}}});
 await assert.rejects(scheduler.run({wait:async()=>{throw Error('private data');}}),/ai_scheduler_wait_failed/);
 assert.equal(scheduler.busy,false);
 assert.equal(await scheduler.run({once:true}),0);
});

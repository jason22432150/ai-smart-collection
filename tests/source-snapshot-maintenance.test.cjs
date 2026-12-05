'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readConfig,runCycle,runWorker}=require('../apps/api/src/source-snapshot-maintenance.cjs');
test('configuration defaults and strict limits',()=>{
 assert.deepEqual(readConfig({}),{batchSize:250,intervalMs:300000});
 assert.deepEqual(readConfig({SNAPSHOT_MAINTENANCE_BATCH_SIZE:'1000',SNAPSHOT_MAINTENANCE_INTERVAL_SECONDS:'10'}),{batchSize:1000,intervalMs:10000});
 for(const x of ['0','1001','1.5','-1','1e2','',100]){
  assert.throws(()=>readConfig({SNAPSHOT_MAINTENANCE_BATCH_SIZE:x}),{message:'invalid_snapshot_maintenance_configuration'});
 }
 for(const x of ['9','86401','NaN','1e3']){
  assert.throws(()=>readConfig({SNAPSHOT_MAINTENANCE_INTERVAL_SECONDS:x}),{message:'invalid_snapshot_maintenance_configuration'});
 }
});
test('one sequential batch per category, independent failures and safe report',async()=>{
 const pool={},order=[];
 const report=await runCycle(pool,{batchSize:7,
  revoked:async(p,o)=>{assert.equal(p,pool);assert.deepEqual(o,{batchSize:7});order.push('revoked');throw Error('secret SQL detail');},
  expired:async(p,o)=>{assert.equal(p,pool);assert.deepEqual(o,{batchSize:7});order.push('expired');return {outcome:'completed',deleted:3};},
  aiJobs:async(p,o)=>{assert.equal(p,pool);assert.deepEqual(o,{batchSize:7});order.push('aiJobs');return {outcome:'completed',deleted:2};}
 });
 assert.deepEqual(order,['revoked','expired','aiJobs']);
 assert.deepEqual(report,{expired:3,revoked:0,aiJobs:2,busy:0,failed:1,attempted:3});
 assert.ok(Object.isFrozen(report));assert.ok(!JSON.stringify(report).includes('secret'));
 const invalid=await runCycle(pool,{batchSize:7,revoked:async()=>({outcome:'completed',deleted:8}),expired:async()=>({outcome:'busy',deleted:0}),aiJobs:async()=>({outcome:'completed',deleted:1})});
 assert.deepEqual(invalid,{expired:0,revoked:0,aiJobs:1,busy:1,failed:1,attempted:3});
});
test('shutdown prevents a second batch',async()=>{
 const stop=new AbortController();
 const r=await runCycle({}, {batchSize:5,signal:stop.signal,
  revoked:async()=>{stop.abort();return {outcome:'completed',deleted:2};},
  expired:async()=>{assert.fail('must not run');},aiJobs:async()=>{assert.fail('must not run');}
 });
 assert.deepEqual(r,{expired:0,revoked:2,aiJobs:0,busy:0,failed:0,attempted:1});
});
test('one-shot reports success only for three completed batches',async()=>{
 for(const [report,status] of [
  [{expired:1,revoked:0,aiJobs:0,busy:0,failed:0,attempted:3},0],
  [{expired:0,revoked:0,aiJobs:0,busy:1,failed:0,attempted:3},1],
  [{expired:0,revoked:0,aiJobs:0,busy:0,failed:1,attempted:3},1],
  [{expired:0,revoked:0,aiJobs:0,busy:0,failed:0,attempted:1},1]
 ]){
  const logs=[];
  assert.equal(await runWorker({}, {batchSize:1,intervalMs:10000,once:true,cycle:async()=>report,log:r=>logs.push(r),wait:async()=>assert.fail('once must not wait')}),status);
  assert.deepEqual(logs,[{event:'snapshot_maintenance_cycle',...report}]);
 }
});
test('bounded retry backoff resets after success; abort stops loop',async()=>{
 const stop=new AbortController(),delays=[],reports=[1,1,1,0,1,0];
 let n=0;
 const code=await runWorker({}, {batchSize:1,intervalMs:300000,signal:stop.signal,
  cycle:async()=>({expired:0,revoked:0,aiJobs:0,busy:n===5?1:0,failed:reports[n++],attempted:3}),
  wait:async ms=>{delays.push(ms);if(n===reports.length)stop.abort();}
 });
 assert.equal(code,0);assert.deepEqual(delays,[5000,10000,20000,300000,5000,10000]);
});
test('abort interrupts default timer without waiting for full interval',async()=>{
 const stop=new AbortController();let n=0;
 const result=await runWorker({}, {batchSize:1,intervalMs:300000,signal:stop.signal,
  cycle:async()=>{n++;return {expired:0,revoked:0,aiJobs:0,busy:0,failed:0,attempted:3};},
  log:()=>setImmediate(()=>stop.abort())
 });
 assert.equal(result,0);assert.equal(n,1);
});

test('AI receipt cleanup calls only the restricted batch SQL',async()=>{
 const calls=[],pool={query:async(...args)=>{calls.push(args);return {rowCount:1,rows:[{outcome:'completed',deleted:1}]};}};
 const {runRestrictedBatch}=require('../apps/api/src/source-snapshot-maintenance.cjs');
 assert.deepEqual(await runRestrictedBatch(pool,'ai-jobs',{batchSize:7}),{outcome:'completed',deleted:1});
 assert.deepEqual(calls,[['SELECT outcome,deleted FROM public.run_source_ai_job_maintenance($1)',[7]]]);
 await assert.rejects(runRestrictedBatch(pool,'ai-jobs',{batchSize:1001}),/invalid_snapshot_maintenance_configuration/);
});

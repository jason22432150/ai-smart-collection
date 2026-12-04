'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readConfig,runCycle,runLoop}=require('../apps/api/src/source-review-runner.cjs');
const {randomBytes}=require('node:crypto');
test('requires independent credential and explicit deny-only mode',()=>{
 const env={SOURCE_REVIEW_MODE:'deny-only',SOURCE_REVIEW_DB_PASSWORD:randomBytes(32).toString('hex')};
 assert.equal(readConfig(env).intervalMs,10000);
 for(const patch of [{SOURCE_REVIEW_MODE:'capture'},{SOURCE_REVIEW_DB_PASSWORD:'a'.repeat(64)},{DATABASE_URL:''},{PRIVATE_API_DB_PASSWORD:''},{AUTH_PRIVATE_KEY_B64:''},{SOURCE_REVIEW_INTERVAL_SECONDS:'301'}])assert.throws(()=>readConfig({...env,...patch}),/invalid_source_review_configuration/);
});
test('only a live lease is denied; shutdown abandons lease safely',async()=>{
 const lease={},calls=[];
 const worker={claim:async()=>lease,recheck:async l=>{assert.equal(l,lease);return true;},deny:async l=>{calls.push(l);return true;}};
 assert.equal(await runCycle(worker),'denied');assert.deepEqual(calls,[lease]);
 assert.equal(await runCycle({...worker,recheck:async()=>false}),'rejected');
 const stop=new AbortController();
 assert.equal(await runCycle({...worker,claim:async()=>{stop.abort();return lease;}},stop.signal),'stopped');
 assert.deepEqual(calls,[lease]);
 assert.equal(await runCycle({...worker,claim:async()=>{throw Error('sensitive');}}),'failed');
});
test('one-shot status and bounded failure backoff, aggregate logging only',async()=>{
 const worker={claim:async()=>null};
 assert.equal(await runLoop(worker,{once:true,intervalMs:5000}),0);
 assert.equal(await runLoop({claim:async()=>{throw Error('private details');}},{once:true,intervalMs:5000}),1);
 const stop=new AbortController(),delays=[],logs=[];
 const result=await runLoop({claim:async()=>{throw Error('private details');}},{intervalMs:5000,signal:stop.signal,log:r=>logs.push(r),wait:async ms=>{delays.push(ms);if(delays.length===4)stop.abort();}});
 assert.equal(result,0);assert.deepEqual(delays,[5000,10000,20000,40000]);
 assert.ok(logs.every(r=>r.outcome==='failed'&&r.networkEnabled===false&&!JSON.stringify(r).includes('private details')));
});

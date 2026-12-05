'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {readConfig,verifyRole,run}=require('../apps/api/src/source-ai-job-runner.cjs');
const env={SOURCE_AI_WORKER_MODE:'loopback-only',SOURCE_AI_WORKER_DB_PASSWORD:'0123456789abcdef'.repeat(4),SOURCE_AI_WORKER_ORIGIN:'http://127.0.0.1:18888',SOURCE_AI_WORKER_MODEL:'test-model'};
const row={who:'source_ai_worker',login:'source_ai_worker',required:true,rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false,member:false,schema_create:false,table_access:false,forbidden:false};
test('explicit loopback configuration; reject privileged environment and invalid intervals',()=>{
 assert.equal(readConfig(env).intervalMs,5000);
 for(const v of [{SOURCE_AI_WORKER_MODE:undefined},{SOURCE_AI_WORKER_DB_PASSWORD:'x'.repeat(64)},{DATABASE_URL:'secret'},{AUTH_PRIVATE_KEY_B64:'secret'},{PGHOST:'other'},{SOURCE_AI_WORKER_ORIGIN:'http://192.168.1.1:8080'},{SOURCE_AI_WORKER_INTERVAL_SECONDS:'0'},{SOURCE_AI_WORKER_MAX_BACKOFF_SECONDS:'1'}])assert.throws(()=>readConfig({...env,...v}));
});
test('startup role verification denies each unexpected privilege and missing permission',async()=>{
 await verifyRole({query:async()=>({rowCount:1,rows:[row]})});
 for(const k of Object.keys(row)){
  const v={...row,[k]:typeof row[k]==='boolean'?!row[k]:'other'};
  await assert.rejects(verifyRole({query:async()=>({rowCount:1,rows:[v]})}),/invalid_ai_runner_role/);
 }
});
test('check only reads role metadata without reserving or invoking provider',async()=>{
 let calls=0;const logs=[];
 assert.equal(await run({pool:{query:async()=>{calls++;return {rowCount:1,rows:[row]};}},config:readConfig(env),mode:'--check',log:r=>logs.push(r)}),0);
 assert.equal(calls,1);assert.deepEqual(logs,[{event:'source_ai_runner_ready',mode:'--check'}]);
});
test('one-shot idle uses exact configured model; denied role never reserves',async()=>{
 const base=readConfig(env),config={...base,provider:{...base.provider,ready:async()=>true}};let calls=0;
 const pool={connect:async()=>assert.fail('idle must not read article'),query:async(sql,args)=>{calls++;if(calls===1)return {rowCount:1,rows:[row]};assert.equal(sql,'SELECT public.reserve_source_ai_job($1,$2) AS result');assert.deepEqual(args,['local-openai','test-model']);return {rowCount:1,rows:[{result:null}]};}};
 assert.equal(await run({pool,config,mode:'--once'}),0);assert.equal(calls,2);
 await assert.rejects(run({pool:{query:async()=>({rowCount:1,rows:[{...row,forbidden:true}]})},config,mode:'--once'}),/invalid_ai_runner_role/);
});

test('unavailable model never reserves a job',async()=>{
 const base=readConfig(env),config={...base,provider:{...base.provider,ready:async()=>false}};
 let calls=0;const logs=[];
 const pool={connect:async()=>assert.fail('offline model must not read article'),query:async()=>{calls++;return {rowCount:1,rows:[row]};}};
 assert.equal(await run({pool,config,mode:'--once',log:r=>logs.push(r)}),1);
 assert.equal(calls,1);
 assert.equal(logs.at(-1).outcome,'PROVIDER_UNAVAILABLE');
});

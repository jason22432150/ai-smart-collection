'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {runRestrictedBatch}=require('./apps/api/dist/source-snapshot-maintenance.cjs');
const pool=new Pool({host:'postgres',database:'smart_collection',user:'snapshot_maintenance',
 password:process.env.CI_AI_MAINTENANCE_PASSWORD,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
(async()=>{
 try{
  for(const sql of ['SELECT id FROM public.source_ai_jobs',
   'DELETE FROM public.source_ai_jobs WHERE false',
   'SELECT * FROM public.run_source_ai_job_maintenance(0)',
   'SELECT * FROM public.run_source_ai_job_maintenance(1001)',
   'SELECT * FROM public.run_source_ai_job_maintenance(NULL)']){
   await assert.rejects(pool.query(sql),e=>e.code==='42501');
  }
  assert.deepEqual(await runRestrictedBatch(pool,'ai-jobs',{batchSize:1}),{outcome:'completed',deleted:1});
  assert.deepEqual(await runRestrictedBatch(pool,'ai-jobs',{batchSize:1}),{outcome:'completed',deleted:0});
  console.log('SOURCE-04k-001 restricted AI job cleanup PASS');
 }finally{await pool.end();}
})().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;});

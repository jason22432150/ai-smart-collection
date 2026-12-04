'use strict';
// Disposable private CI only. Dedicated worker login; API pool only revokes a fixture session.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const {createSourceReviewWorker}=require('./apps/api/dist/source-review-worker.cjs');
const password=process.env.CI_REVIEW_DB_PASSWORD;
assert.match(password??'',/^[0-9a-f]{64}$/);
const workerPool=new Pool({host:'postgres',database:'smart_collection',user:'source_review_worker',password,max:4,connectionTimeoutMillis:3000,statement_timeout:5000});
const apiPool=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const worker=createSourceReviewWorker({pool:workerPool});
const job=i=>'e1000000-0000-4000-8000-00000000000'+i;
const session=i=>'e1000000-0000-4000-8000-00000000010'+i;
async function main(){
 const role=(await workerPool.query("SELECT current_user AS who,session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
 assert.deepEqual(role,{who:'source_review_worker',login:'source_review_worker',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
 for(const sql of [
  'SELECT * FROM public.source_capture_jobs',
  'SELECT * FROM public.auth_sessions',
  'SELECT * FROM public.auth_users',
  'SELECT * FROM public.bookmarks',
  'SELECT * FROM public.source_storage_rights',
  'SELECT * FROM public.content_snapshots',
  'DELETE FROM public.source_capture_jobs WHERE false',
  'SET ROLE smart_collection',
  'SET ROLE collection_api_runtime',
  'CREATE TABLE public.forbidden_review_test(id int)',
  "SELECT * FROM public.run_snapshot_maintenance('expired',1)",
  'SELECT public.source_review_live(NULL::public.source_capture_jobs)'
 ])await assert.rejects(workerPool.query(sql),e=>e.code==='42501');
 await assert.rejects(apiPool.query('SELECT * FROM public.claim_source_review()'),e=>e.code==='42501');
 await assert.rejects(apiPool.query('SELECT public.check_source_review($1,$2,false)',[job(1),randomUUID()]),e=>e.code==='42501');
 // Sixteen old revoked intents are never returned. Concurrent callers may
 // legitimately see null while another transaction holds the advisory lock.
 const claims=[];
 for(let i=0;i<24;i++){
  const pair=await Promise.all([worker.claim(),worker.claim()]);
  claims.push(...pair.filter(Boolean));
  if(claims.length>=3)break;
 }
 assert.deepEqual(claims.map(x=>x.jobId).sort(),[job(1),job(2),job(3)]);
 assert.equal(new Set(claims.map(x=>x.leaseId)).size,3);
 const byId=i=>claims.find(x=>x.jobId===job(i));
 for(const lease of claims){
  assert.deepEqual(Object.keys(lease).sort(),['jobId','leaseId','leaseUntil','networkEnabled']);
  assert.equal(lease.networkEnabled,false);
  assert.ok(Date.parse(lease.leaseUntil)>Date.now()&&Date.parse(lease.leaseUntil)<=Date.now()+30000);
 }
 assert.equal(await worker.claim(),null);
 assert.equal(await worker.recheck({...byId(1),leaseId:randomUUID()}),false);
 assert.equal(await worker.recheck(byId(1)),true);
 assert.equal(await worker.deny(byId(1)),true);
 assert.equal(await worker.deny(byId(1)),false);
 assert.equal(await worker.recheck(byId(1)),false);
 assert.equal((await apiPool.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL',[session(2)])).rowCount,1);
 assert.equal(await worker.recheck(byId(2)),false);
 assert.equal(await worker.deny(byId(2)),false);
 assert.equal(await worker.recheck(byId(3)),true);
 assert.equal(await worker.deny(byId(3)),true);
 assert.equal(await worker.claim(),null);
 console.log('SOURCE-04b2b PASS: restricted role, unique concurrent offline leases, replay and revocation denial.');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([workerPool.end(),apiPool.end()]);});

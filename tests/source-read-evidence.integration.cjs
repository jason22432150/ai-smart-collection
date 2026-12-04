'use strict';
// Disposable private CI only. No HTTP transport.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {createLeaseReadEvidence}=require('./apps/api/dist/source-read-evidence.cjs');
const password=process.env.CI_FETCH_DB_PASSWORD;
assert.match(password??'',/^[0-9a-f]{64}$/);
const pool=new Pool({host:'postgres',user:'source_fetch_worker',database:'smart_collection',password,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
const api=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const canonicalUrl='https://article.example.org/read-fixture';
const jobId='e2000000-0000-4000-8000-000000000001',leaseId='e2000000-0000-4000-8000-000000000002';
const operation='INITIAL_CAPTURE',base={pool,jobId,leaseId,canonicalUrl,operation};
const check=createLeaseReadEvidence(base).check;
const verdict=evidencePresent=>({evidencePresent,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
async function main(){
 const r=(await pool.query("SELECT current_user AS who,session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
 assert.deepEqual(r,{who:'source_fetch_worker',login:'source_fetch_worker',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
 if(process.env.CI_READ_EVIDENCE_REVOKED==='1'){
  const fresh=createLeaseReadEvidence({...base,jobId:'e2000000-0000-4000-8000-000000000004',leaseId:'e2000000-0000-4000-8000-000000000005'}).check;
  assert.deepEqual(await fresh(canonicalUrl),verdict(false));
  assert.deepEqual(await fresh('https://article.example.org/redirect'),verdict(false));
  console.log('SOURCE-04b2d1 PASS: canonical revocation denies redirect evidence');
  return;
 }
 assert.deepEqual(await check(canonicalUrl),verdict(true));
 assert.deepEqual(await check('https://article.example.org/redirect'),verdict(true));
 for(const target of ['https://article.example.org/unknown','https://article.example.org/redirect?other=1','https://article.example.org/expired','https://article.example.org/revoked','https://article.example.org/refresh-only','https://article.example.org/other-owner','https://other.example.org/redirect','https://127.0.0.1/','http://article.example.org/redirect','https://article.example.org/redirect#fragment'])
  assert.deepEqual(await check(target),verdict(false));
 const revokedSession=createLeaseReadEvidence({...base,jobId:'e2000000-0000-4000-8000-000000000006',leaseId:'e2000000-0000-4000-8000-000000000007'}).check;
 assert.deepEqual(await revokedSession(canonicalUrl),verdict(false));
 for(const patch of [{leaseId:randomUUID()},{jobId:randomUUID()},{canonicalUrl:'https://article.example.org/other'},{operation:'REFRESH_SOURCE'}])
  assert.deepEqual(await createLeaseReadEvidence({...base,...patch}).check(canonicalUrl),verdict(false));
 for(const sql of ['SELECT * FROM public.source_read_evidence','SELECT * FROM public.source_capture_jobs','SELECT * FROM public.bookmarks','SELECT * FROM public.auth_sessions','SELECT * FROM public.content_snapshots','SELECT * FROM public.source_storage_rights','UPDATE public.source_read_evidence SET revoked_at=NULL WHERE false','DELETE FROM public.source_read_evidence WHERE false','SELECT * FROM public.claim_source_review()','SET ROLE smart_collection','SET ROLE collection_api_runtime','CREATE TABLE public.forbidden_fetch_test(id int)'])
  await assert.rejects(pool.query(sql),e=>e.code==='42501');
 await assert.rejects(api.query('SELECT public.check_source_read_evidence($1,$2,$3,$4,$5)',[jobId,leaseId,'a'.repeat(64),'a'.repeat(64),operation]),e=>e.code==='42501');
 assert.deepEqual(await check(canonicalUrl),verdict(true));
 console.log('SOURCE-04b2d1 PASS: exact target, owner, operation, lease, expiry and restricted role evidence');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([pool.end(),api.end()]);});

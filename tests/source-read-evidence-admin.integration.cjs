'use strict';
// Disposable private CI only. No network I/O other than database connections.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const {createSourceReadEvidenceAdministration}=require('./apps/api/dist/source-read-evidence-admin.cjs');
const {createLeaseReadEvidence}=require('./apps/api/dist/source-read-evidence.cjs');
const connect=(user,password)=>new Pool({host:'postgres',user,password,database:'smart_collection',max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
const admin=connect('source_rights_operator',process.env.CI_RIGHTS_DB_PASSWORD);
const fetchPool=connect('source_fetch_worker',process.env.CI_FETCH_DB_PASSWORD);
const api=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const canonicalUrl='https://article.example.org/rights-admin-fixture',targetUrl='https://article.example.org/rights-admin-next';
const jobId='e3000000-0000-4000-8000-000000000001',leaseId='e3000000-0000-4000-8000-000000000002';
const bookmarkId='e3000000-0000-4000-8000-000000000003';
const reject={message:'source_read_evidence_mutation_rejected'};
async function main(){
 const r=(await admin.query("SELECT current_user AS who,session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
 assert.deepEqual(r,{who:'source_rights_operator',login:'source_rights_operator',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
 const {owner_id:userId}=(await api.query('SELECT owner_id FROM bookmarks WHERE id=$1',[bookmarkId])).rows[0];
 const scope={userId,canonicalUrl,targetUrl:canonicalUrl,operation:'INITIAL_CAPTURE'};
 const input={...scope,basis:'LICENSE_PERMITS_TRANSIENT_READ',reference:'ci:trusted-approval',validUntil:Date.now()+600000};
 const authz=[];
 const service=createSourceReadEvidenceAdministration({pool:admin,authorizeMutation:async p=>{assert.ok(Object.isFrozen(p));authz.push(p);return p.userId===userId;}});
 const denied=createSourceReadEvidenceAdministration({pool:admin,authorizeMutation:async()=>false});
 const check=createLeaseReadEvidence({pool:fetchPool,jobId,leaseId,canonicalUrl,operation:scope.operation}).check;
 assert.equal((await check(canonicalUrl)).evidencePresent,false);
 await assert.rejects(denied.issue(input),reject);
 await assert.rejects(service.issue({...input,approved:true}),reject);
 await assert.rejects(service.issue({...input,targetUrl:'https://other.example.org/next'}),reject);
 await assert.rejects(service.issue({...input,userId:randomUUID()}),reject);
 await assert.rejects(service.issue({...input,targetUrl}),reject);
 assert.equal((await check(canonicalUrl)).evidencePresent,false);
 assert.deepEqual(await service.issue(input),{outcome:'ISSUED',networkEnabled:false});
 assert.deepEqual(await service.issue(input),{outcome:'UNCHANGED',networkEnabled:false});
 await assert.rejects(service.issue({...input,validUntil:input.validUntil+1000}),reject);
 await assert.rejects(service.issue({...input,reference:'different'}),reject);
 assert.equal((await check(canonicalUrl)).evidencePresent,true);
 assert.equal((await check(targetUrl)).evidencePresent,false);
 assert.deepEqual(await service.issue({...input,targetUrl}),{outcome:'ISSUED',networkEnabled:false});
 assert.equal((await check(targetUrl)).evidencePresent,true);
 assert.deepEqual(await service.issue({...input,operation:'REFRESH_SOURCE'}),{outcome:'ISSUED',networkEnabled:false});
 for(const sql of ['SELECT * FROM public.source_read_evidence','SELECT * FROM public.source_capture_jobs','SELECT * FROM public.bookmarks','SELECT * FROM public.auth_users','DELETE FROM public.source_read_evidence WHERE false','SELECT * FROM public.claim_source_review()','SELECT public.check_source_read_evidence(NULL,NULL,NULL,NULL,NULL)','SET ROLE smart_collection','SET ROLE source_fetch_worker','CREATE TABLE public.forbidden_rights_test(id int)'])
  await assert.rejects(admin.query(sql),e=>e.code==='42501');
 for(const pool of [api,fetchPool]){
  await assert.rejects(pool.query('SELECT public.issue_source_read_evidence(NULL,NULL,NULL,NULL,NULL,NULL,NULL)'),e=>e.code==='42501');
  await assert.rejects(pool.query('SELECT * FROM public.revoke_source_read_evidence(NULL,NULL,NULL,NULL)'),e=>e.code==='42501');
 }
 await assert.rejects(denied.revoke({...scope,targetUrl}),reject);
 assert.equal((await check(targetUrl)).evidencePresent,true);
 assert.deepEqual(await service.revoke({...scope,targetUrl}),{outcome:'REVOKED',cancelled:2,networkEnabled:false});
 assert.equal((await check(canonicalUrl)).evidencePresent,false);
 assert.equal((await check(targetUrl)).evidencePresent,false);
 assert.deepEqual(await service.revoke({...scope,targetUrl}),{outcome:'ALREADY_REVOKED',cancelled:0,networkEnabled:false});
 await assert.rejects(service.issue({...input,targetUrl}),reject);
 assert.ok(authz.some(p=>p.action==='REVOKE'));
 console.log('SOURCE-04b2d2a PASS: isolated rights operator, trusted issuance, exact redirect, irreversible revocation and atomic cancellation.');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([admin.end(),fetchPool.end(),api.end()]);});

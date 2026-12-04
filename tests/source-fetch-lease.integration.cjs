'use strict';
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {createSourceFetchLease}=require('./apps/api/dist/source-fetch-lease.cjs');
const {createEgressValidation}=require('./apps/api/dist/source-egress-validation.cjs');
const {EventEmitter}=require('node:events');
const {Readable,PassThrough}=require('node:stream');
const {createEgressBroker}=require('./apps/api/dist/source-egress-broker.cjs');
const {egressSession}=require('./apps/api/dist/source-egress-ipc.cjs');
const {createPublicWebTransport}=require('./apps/api/dist/source-https.cjs');
const {createSourceReadEvidenceAdministration}=require('./apps/api/dist/source-read-evidence-admin.cjs');
const pool=(user,password)=>new Pool({host:'postgres',user,password,database:'smart_collection',max:2,connectionTimeoutMillis:3000,statement_timeout:5000});
const db=pool('source_fetch_worker',process.env.CI_FETCH_DB_PASSWORD);
const rights=pool('source_rights_operator',process.env.CI_RIGHTS_DB_PASSWORD);
const api=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const a=createSourceFetchLease({pool:db}),b=createSourceFetchLease({pool:db});
const source='https://article.example.org/fetch-lease-fixture',target='https://article.example.org/fetch-lease-next';
const job=i=>'e4000000-0000-4000-8000-00000000000'+i;
const hash=s=>createHash('sha256').update(s).digest('hex');
const verdict=leaseValid=>({leaseValid,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
async function main(){
 for(const sql of ['SELECT * FROM public.claim_source_fetch()','SELECT public.check_source_fetch(NULL,NULL,NULL,NULL,NULL)','SELECT public.cancel_source_fetch(NULL,NULL)'])
  for(const p of [rights,api])await assert.rejects(p.query(sql),e=>e.code==='42501');
 await assert.rejects(db.query('SELECT public.source_fetch_evidence_until(NULL,NULL)'),e=>e.code==='42501');
 const attempts=await Promise.all([a.claim(),b.claim()]);
 assert.equal(attempts.filter(Boolean).length,1);
 const lease=attempts.find(Boolean),worker=attempts[0]?a:b,other=attempts[0]?b:a;
 assert.equal(lease.jobId,job(1));assert.equal(lease.canonicalUrl,source);assert.equal(lease.operation,'INITIAL_CAPTURE');assert.equal(lease.networkEnabled,false);
 assert.ok(Date.parse(lease.leaseUntil)>Date.now()&&Date.parse(lease.leaseUntil)<=Date.now()+30000);
 assert.equal(await other.claim(),null);
 assert.deepEqual(await worker.recheck(lease,source),verdict(true));
 assert.deepEqual(await worker.recheck(lease,target),verdict(true));
 assert.deepEqual(await worker.recheck(lease,'https://article.example.org/unknown'),verdict(false));
 assert.deepEqual(await worker.recheck(lease,'https://other.example.org/next'),verdict(false));
 assert.deepEqual(await other.recheck(lease,source),verdict(false));
 assert.deepEqual(await worker.recheck({...lease},source),verdict(false));
 assert.equal((await db.query('SELECT public.check_source_read_evidence($1,$2,$3,$3,$4) AS valid',[lease.jobId,lease.leaseId,hash(source),lease.operation])).rows[0].valid,false);
 assert.equal((await db.query('SELECT public.check_source_fetch($1,$2,$3,$3,$4) AS valid',[lease.jobId,randomUUID(),hash(source),lease.operation])).rows[0].valid,false);
 const {owner_id:userId}=(await api.query('SELECT owner_id FROM bookmarks WHERE id=$1',[job(9)])).rows[0];
 const operator=createSourceReadEvidenceAdministration({pool:rights,authorizeMutation:async p=>p.userId===userId&&p.action==='REVOKE'});
 assert.deepEqual(await operator.revoke({userId,canonicalUrl:source,targetUrl:source,operation:lease.operation}),{outcome:'REVOKED',cancelled:2,networkEnabled:false});
 assert.deepEqual(await worker.recheck(lease,target),verdict(false));
 assert.equal(await worker.cancel(lease),false);
 assert.equal(await other.claim(),null);
 // Independent refresh rights allow only the matching operation to proceed.
 const issuer=createSourceReadEvidenceAdministration({pool:rights,authorizeMutation:async p=>p.userId===userId&&p.action==='ISSUE'});
 assert.equal((await issuer.issue({userId,canonicalUrl:source,targetUrl:source,operation:'REFRESH_SOURCE',basis:'LICENSE_PERMITS_TRANSIENT_READ',reference:'ci:refresh-reservation',validUntil:Date.now()+60000})).outcome,'ISSUED');
 const refresh=await a.claim();
 assert.equal(refresh.jobId,job(3));assert.equal(refresh.operation,'REFRESH_SOURCE');
 assert.deepEqual(await a.recheck(refresh,source),verdict(true));
 assert.equal(await a.cancel(refresh),true);assert.equal(await a.cancel(refresh),false);
 assert.deepEqual(await a.recheck(refresh,source),verdict(false));
 // Real restricted database claim/recheck/cancel with a synthetic HTTP response.
 let lookups=0,sends=0;
 const validator=createEgressValidation({pool:db,resolveHost:async host=>{
  assert.equal(host,'article.example.org');lookups++;return [{address:'93.184.216.34',family:4}];
 },send(url,opts,cb){
  assert.equal(url.href,source);assert.equal(opts.rejectUnauthorized,true);sends++;
  const req=new EventEmitter();req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{
   const res=Readable.from([Buffer.from('<article>CI synthetic body</article>')]);
   res.statusCode=200;res.headers={'content-type':'text/html; charset=utf-8'};
   res.complete=true;res.socket={remoteAddress:'93.184.216.34'};cb(res);
  });
  return req;
 }});
 assert.deepEqual(await validator.run(),{outcome:'VALIDATED',networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
 assert.equal(lookups,1);assert.equal(sends,1);
 // Actual restricted DB lease and bounded IPC, using an entirely synthetic transport.
 const toBroker=new PassThrough(),toEgress=new PassThrough();
 const transport=createPublicWebTransport({
  resolveHost:async()=>[{address:'93.184.216.34',family:4}],
  send(url,opts,cb){
   assert.equal(url.href,source);assert.equal(opts.rejectUnauthorized,true);
   const req=new EventEmitter();req.destroy=()=>{};
   req.end=()=>queueMicrotask(()=>{
    const res=Readable.from([Buffer.from('IPC synthetic body')]);
    res.statusCode=200;res.headers={'content-type':'text/plain'};
    res.complete=true;res.socket={remoteAddress:'93.184.216.34'};cb(res);
   });
   return req;
  }
 });
 const expected={outcome:'VALIDATED',networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false};
 const results=await Promise.all([
  createEgressBroker({pool:db}).run({input:toBroker,output:toEgress}),
  egressSession({input:toEgress,output:toBroker,transport})
 ]);
 assert.deepEqual(results,[expected,expected]);
 console.log('SOURCE-04b2d3e PASS: restricted PostgreSQL broker and bounded synthetic IPC.');
 const last=await b.claim();assert.equal(last.jobId,job(7));
 assert.deepEqual(await b.recheck(last,source),verdict(true));
 assert.equal((await api.query("UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1 AND revoked_at IS NULL",['e1000000-0000-4000-8000-000000000103'])).rowCount,1);
 assert.deepEqual(await b.recheck(last,source),verdict(false));
 assert.equal(await b.cancel(last),false);
 assert.equal(await a.claim(),null);
 console.log('SOURCE-04b2d2b PASS: separate fetch lease, concurrent claims, redirect evidence and atomic revocation.');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([db.end(),rights.end(),api.end()]);});

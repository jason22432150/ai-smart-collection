'use strict';
// Run only against the disposable PostgreSQL network-none fixture.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {createSourceFetchLease}=require('./apps/api/dist/source-fetch-lease.cjs');
const {createEgressBroker}=require('./apps/api/dist/source-egress-broker.cjs');
const {egressSession}=require('./apps/api/dist/source-egress-ipc.cjs');
const {createPublicWebTransport}=require('./apps/api/dist/source-https.cjs');
const {PassThrough,Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const pool=new Pool({host:'127.0.0.1',database:'smart_collection',user:'source_fetch_worker',password:process.env.CI_FETCH_DB_PASSWORD,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
const mode=process.argv[2],url='https://article.example.org/fixture';
const receipt=outcome=>({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
async function runBroker(httpStatus,expected,retryAfter=null){
 const toBroker=new PassThrough(),toEgress=new PassThrough();
 const transport=createPublicWebTransport({
  resolveHost:async()=>[{address:'93.184.216.34',family:4}],
  send(u,opts,cb){
   assert.equal(u.href,url);assert.equal(opts.rejectUnauthorized,true);
   const req=new EventEmitter();req.destroy=()=>{};
   req.end=()=>queueMicrotask(()=>{
    const res=Readable.from([Buffer.from('synthetic outcome body')]);res.statusCode=httpStatus;
    res.headers={'content-type':'text/plain',...(retryAfter===null?{}:{'retry-after':retryAfter})};res.complete=true;res.socket={remoteAddress:'93.184.216.34'};cb(res);
   });return req;
  }
 });
 const [b,e]=await Promise.all([
  createEgressBroker({pool,recordOutcomes:true}).run({input:toBroker,output:toEgress}),
  egressSession({input:toEgress,output:toBroker,transport,reportFailures:true})
 ]);
 assert.deepEqual(b,receipt(expected));
 assert.deepEqual(e,receipt(httpStatus===200?'VALIDATED':retryAfter!==null?'HTTP_PERMANENT':httpStatus===429?'HTTP_429':httpStatus===503?'HTTP_503':'HTTP_PERMANENT'));
}
async function main(){
 const leases=createSourceFetchLease({pool});
 if(mode==='retry'){
  const first=await leases.claim();assert.ok(first);assert.equal(first.canonicalUrl,url);
  assert.equal(await leases.finish({...first},url,'HTTP_503'),null);
  assert.equal(await leases.finish(first,'https://other.example.org/fixture','HTTP_503'),null);
  assert.equal(await leases.finish(first,'https://article.example.org/missing','HTTP_503'),null);
  assert.equal(await leases.finish(first,url,'HTTP_503'),'RETRY_WAIT');
  assert.equal(await leases.finish(first,url,'VALIDATED'),null);
  assert.equal(await leases.claim(),null);
  await delay(5200);
  const second=await leases.claim();assert.ok(second);assert.equal(second.jobId,first.jobId);assert.notEqual(second.leaseId,first.leaseId);
  assert.equal(await leases.finish(second,url,'HTTP_429'),'RETRY_WAIT');
  assert.equal(await leases.claim(),null);
  await delay(10200);
  await runBroker(503,'FAILED');
  assert.equal(await leases.claim(),null);
 }else if(mode==='success'){
  await runBroker(200,'VALIDATED');assert.equal(await leases.claim(),null);
 }else if(mode==='permanent'){
  await runBroker(403,'FAILED');assert.equal(await leases.claim(),null);
 }else if(mode==='retry-after'){
  await runBroker(429,'FAILED','120');assert.equal(await leases.claim(),null);
 }else if(mode==='schedule'){
  await runBroker(429,'RETRY_WAIT');assert.equal(await leases.claim(),null);
 }else if(mode==='idle'){
  assert.equal(await leases.claim(),null);
 }else throw Error('invalid CI outcome test');
 console.log('SOURCE-04b3 '+mode+' PASS');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(()=>pool.end());

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough,Transform}=require('node:stream');
const {brokerSession,egressSession}=require('../apps/api/src/source-egress-ipc.cjs');
const url='https://article.example.org/fixture';
const receipt=outcome=>({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
async function run({size=8101,denyAt=0,store=true,brokerMode=true,egressMode=true,mutate=null,finalUrl=url}={}){
 let checks=0,writes=0,received;
 const toEgress=new PassThrough();
 const toBroker=mutate?new Transform({transform(chunk,_enc,cb){
  try{const msg=JSON.parse(chunk.toString());cb(null,Buffer.from(JSON.stringify(mutate(msg))+'\n'));}
  catch(e){cb(e);}
 }}):new PassThrough();
 const body=Buffer.alloc(size,97);
 const leases={recheck:async()=>({leaseValid:++checks!==denyAt,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false})};
 const storeSnapshot=brokerMode?async fetched=>{
  writes++;received=Buffer.from(fetched.body);
  assert.equal(fetched.finalUrl,url);assert.equal(fetched.contentType,'text/plain');assert.equal(fetched.charset,'utf-8');
  return store;
 }:null;
 const controller=new AbortController();
 const results=await Promise.allSettled([
  brokerSession({input:toBroker,output:toEgress,lease:{canonicalUrl:url,leaseUntil:new Date(Date.now()+12000).toISOString()},leases,signal:controller.signal,storeSnapshot}),
  egressSession({input:toEgress,output:toBroker,snapshotMode:egressMode,signal:controller.signal,transport:async(_url,{beforeRequest})=>{
   for(let i=0;i<3;i++)if(!await beforeRequest(url))throw Error('denied');
   return {body,finalUrl,contentType:'text/plain',charset:'utf-8'};
  }})
 ]);
 return {results,checks,writes,received,body};
}
test('multiple frames preserve exact bytes and only acknowledge stored snapshot',async()=>{
 const r=await run({size:1024*1024});
 assert.deepEqual(r.results.map(x=>x.value),[receipt('CAPTURED'),receipt('CAPTURED')]);
 assert.equal(r.checks,5);assert.equal(r.writes,1);
 assert.deepEqual(r.received,Buffer.alloc(1024*1024,97));
 assert.ok(r.body.every(x=>x===0));
});
test('reject corrupted digest, noncanonical base64, wrong sequence and invalid target',async()=>{
 for(const mutate of [
  m=>m.kind==='snapshot'?{...m,sha256:'0'.repeat(64)}:m,
  m=>m.kind==='chunk'?{...m,data:'!'+m.data.slice(1)}:m,
  m=>m.kind==='chunk'?{...m,seq:m.seq+1}:m,
  m=>m.kind==='snapshot'?{...m,target:url+'?wrong=1'}:m,
  m=>m.kind==='snapshot'?{...m,length:1024*1024+1}:m
 ]){
  const r=await run({mutate});assert.equal(r.writes,0);assert.ok(r.results.every(x=>x.status==='rejected'));
 }
});
test('reject revoked lease, missing storage authority, excess body and mode mismatch',async()=>{
 for(const options of [{denyAt:4},{denyAt:5},{size:1024*1024+1},{size:0},{brokerMode:false},{egressMode:false},{finalUrl:'https://other.example.org/'}]){
  const r=await run(options);assert.equal(r.writes,0);assert.ok(r.results.every(x=>x.status==='rejected'));
 }
 const r=await run({store:false});assert.equal(r.writes,1);assert.ok(r.results.every(x=>x.status==='rejected'));
});

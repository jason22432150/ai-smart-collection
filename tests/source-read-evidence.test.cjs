'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const {createLeaseReadEvidence}=require('../apps/api/src/source-read-evidence.cjs');
const canonicalUrl='https://article.example.org/start?x=1';
const base={jobId:randomUUID(),leaseId:randomUUID(),canonicalUrl,operation:'INITIAL_CAPTURE'};
const hash=v=>createHash('sha256').update(v).digest('hex');
const denied={evidencePresent:false,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false};
test('exact URL digest and same-origin check, never return network authorization',async()=>{
 const calls=[],pool={query:async(...args)=>{calls.push(args);return {rowCount:1,rows:[{present:true}]};}};
 const p=createLeaseReadEvidence({...base,pool});
 const target='https://article.example.org/next?x=2';
 assert.deepEqual(await p.check(target),{...denied,evidencePresent:true});
 assert.deepEqual(calls[0][1],[base.jobId,base.leaseId,hash(canonicalUrl),hash(target),base.operation]);
 assert.ok(!JSON.stringify(calls).includes(target));
 for(const url of ['https://other.example.org/next','https://article.example.org:444/next','https://article.example.org/next#x','https://user@article.example.org/next','https://article.example.org/a/../next','http://article.example.org/next',null])assert.deepEqual(await p.check(url),denied);
 assert.equal(calls.length,1);
});
test('missing, malformed, unavailable evidence never authorizes',async()=>{
 for(const result of [{rowCount:0,rows:[]},{rowCount:2,rows:[{present:true}]},{rowCount:1,rows:[{present:'true'}]},{rowCount:1,rows:[{present:false}]},null]){
  const p=createLeaseReadEvidence({...base,pool:{query:async()=>result}});
  assert.deepEqual(await p.check(canonicalUrl),denied);
 }
 const p=createLeaseReadEvidence({...base,pool:{query:async()=>{throw Error('sensitive');}}});
 assert.deepEqual(await p.check(canonicalUrl),denied);
});

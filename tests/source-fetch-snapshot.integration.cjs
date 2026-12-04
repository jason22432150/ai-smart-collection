'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {createSourceFetchLease}=require('./apps/api/dist/source-fetch-lease.cjs');
const pool=new Pool({host:'127.0.0.1',database:'smart_collection',user:'source_fetch_worker',password:process.env.CI_FETCH_DB_PASSWORD,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
const url='https://article.example.org/snapshot-fixture',mode=process.argv[2];
async function main(){
 const leases=createSourceFetchLease({pool}),lease=await leases.claim();
 assert.ok(lease);assert.equal(lease.canonicalUrl,url);
 const text=mode==='new-version'?'fixture version two':mode==='revoked'?'fixture revoked':mode==='missing'?'fixture missing':'fixture version one';
 const fetched={body:Buffer.from(text),contentType:'text/plain',finalUrl:url};
 assert.equal(await leases.storeSnapshot({...lease},fetched),null);
 assert.equal(await leases.storeSnapshot(lease,{...fetched,finalUrl:'https://other.example.org/'}),null);
 assert.equal(await leases.storeSnapshot(lease,{...fetched,finalUrl:url+'?redirect=1'}),null);
 assert.equal(await leases.storeSnapshot(lease,{...fetched,contentType:'image/png'}),null);
 await assert.rejects(pool.query('SELECT id FROM public.content_snapshots'),{code:'42501'});
 await assert.rejects(pool.query('SELECT owner_id FROM public.source_storage_rights'),{code:'42501'});
 const result=await leases.storeSnapshot(lease,fetched);
 if(['revoked','missing'].includes(mode)){
  assert.equal(result,null);assert.equal(await leases.cancel(lease),true);
 }else{
  assert.equal(result?.status,mode==='duplicate'?'UNCHANGED':'CREATED');
  assert.match(result.snapshotId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(result).sort(),['aiProcessingAuthorized','persistentStorageAuthorized','snapshotId','status']);
  assert.equal(result.persistentStorageAuthorized,false);assert.equal(result.aiProcessingAuthorized,false);
  assert.equal(await leases.storeSnapshot(lease,fetched),null);
  assert.equal(await leases.finish(lease,url,'VALIDATED'),null);
 }
 assert.equal(await leases.claim(),null);
 console.log('SOURCE-04b4a '+mode+' PASS');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(()=>pool.end());

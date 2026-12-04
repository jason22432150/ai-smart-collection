'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {PassThrough}=require('node:stream');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {brokerSession,createChannel}=require('../apps/api/src/source-egress-ipc.cjs');
const {createEgressBroker}=require('../apps/api/src/source-egress-broker.cjs');
const original='https://article.example.org/start',next='https://article.example.org/next';
const receipt=outcome=>({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
const valid=leaseValid=>({leaseValid,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function fixture(denyAt=0){
 let checks=0,cancels=0;const job_id=randomUUID(),lease_id=randomUUID(),targets=[];
 const pool={connect:async()=>({release(){},query:async(sql,p)=>{
  if(sql.includes('public.claim_source_fetch()'))return {rowCount:1,rows:[{job_id,lease_id,lease_until:new Date(Date.now()+30000),canonical_url:original,operation:'INITIAL_CAPTURE'}]};
  if(sql.includes('public.check_source_fetch(')){assert.equal(p[0],job_id);assert.equal(p[1],lease_id);checks++;targets.push(p[3]);return {rowCount:1,rows:[{valid:checks!==denyAt}]};}
  if(sql.includes('public.cancel_source_fetch(')){cancels++;return {rowCount:1,rows:[{cancelled:true}]};}
  assert.ok(['BEGIN','COMMIT','ROLLBACK',"SET LOCAL lock_timeout='1s'","SET LOCAL statement_timeout='5s'"].includes(sql));return {};
 }})};
 return {broker:createEgressBroker({pool}),checks:()=>checks,cancels:()=>cancels,targets};
}
test('actual child process uses private pipes, no DB credentials or content receipt',async()=>{
 const f=fixture();
 const child=spawn(process.execPath,[join(__dirname,'source-egress-ipc-child.fixture.cjs')],{env:{},stdio:['pipe','pipe','ignore']});
 const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
 try{
  assert.deepEqual(await f.broker.run({input:child.stdout,output:child.stdin}),receipt('VALIDATED'));
  assert.equal(await exit,0);assert.equal(f.checks(),7);assert.equal(f.cancels(),1);
 }finally{child.kill();}
});
test('revoked redirect authorization cancels the claimed lease',async()=>{
 const f=fixture(4);
 const child=spawn(process.execPath,[join(__dirname,'source-egress-ipc-child.fixture.cjs')],{env:{},stdio:['pipe','pipe','ignore']});
 const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
 try{
  assert.deepEqual(await f.broker.run({input:child.stdout,output:child.stdin}),receipt('REJECTED'));
  assert.equal(await exit,1);assert.equal(f.checks(),4);assert.equal(f.cancels(),1);
 }finally{child.kill();}
});
test('wrong id, replay sequence, arbitrary target, unexpected fields and premature finish denied',async()=>{
 for(const alter of [
  m=>({...m,id:randomUUID()}),m=>({...m,seq:2}),m=>({...m,target:'https://other.example.org/start'}),
  m=>({...m,target:next}),m=>({...m,extra:'unexpected'}),m=>({kind:'finish',id:m.id,seq:1,outcome:'VALIDATED'})
 ]){
  const toBroker=new PassThrough(),toChild=new PassThrough(),signal=new AbortController();
  const c=createChannel({input:toChild,output:toBroker,signal:signal.signal});
  let checks=0;
  const session=brokerSession({input:toBroker,output:toChild,lease:{canonicalUrl:original,leaseUntil:new Date(Date.now()+30000).toISOString()},leases:{recheck:async()=>{checks++;return valid(true);}}});
  const rejected=assert.rejects(session);
  const start=await c.read();
  await c.write(alter({kind:'check',id:start.id,seq:1,target:original}));
  await rejected;assert.equal(checks,0);c.close();
 }
});
test('oversized frames, invalid UTF-8 and truncated frames fail closed',async()=>{
 for(const data of [Buffer.alloc(4097,65),Buffer.from([0xff,10]),Buffer.from('{"kind":')]){
  const input=new PassThrough(),output=new PassThrough(),controller=new AbortController();
  const c=createChannel({input,output,signal:controller.signal});
  input.end(data);
  await assert.rejects(c.read());c.close();
 }
});
test('abort pending IPC cancels task without waiting for peer',async()=>{
 const f=fixture(),input=new PassThrough(),output=new PassThrough(),controller=new AbortController();
 const start=new Promise(resolve=>output.once('data',resolve));
 const run=f.broker.run({input,output,signal:controller.signal});
 await start;controller.abort();
 assert.deepEqual(await run,receipt('REJECTED'));assert.equal(f.cancels(),1);
});

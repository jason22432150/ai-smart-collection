'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const {createEgressValidation}=require('../apps/api/src/source-egress-validation.cjs');
const original='https://article.example.org/start',next='https://article.example.org/next';
const hash=v=>createHash('sha256').update(v).digest('hex');
const ip={address:'93.184.216.34',family:4};
const expected=outcome=>({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function fixture({denyAt=0,denyTarget=false,records=()=>[ip],peer=ip.address,redirect=true,controller=null,abortOnSend=false}={}){
 let claimed=false,checks=0,cancelled=0;const dns=[],sends=[],targets=[];
 const job_id=randomUUID(),lease_id=randomUUID();
 const pool={connect:async()=>({release(){},query:async(sql,p)=>{
  if(sql==='SELECT * FROM public.claim_source_fetch()'){
   if(claimed)return {rowCount:0,rows:[]};claimed=true;
   return {rowCount:1,rows:[{job_id,lease_id,lease_until:new Date(Date.now()+30000),canonical_url:original,operation:'INITIAL_CAPTURE'}]};
  }
  if(sql.includes('public.check_source_fetch(')){
   assert.equal(p[0],job_id);assert.equal(p[1],lease_id);assert.equal(p[2],hash(original));
   assert.ok([hash(original),hash(next)].includes(p[3]));assert.equal(p[4],'INITIAL_CAPTURE');
   targets.push(p[3]);checks++;
   return {rowCount:1,rows:[{valid:checks!==denyAt&&!(denyTarget&&p[3]===hash(next))}]};
  }
  if(sql.includes('public.cancel_source_fetch(')){cancelled++;return {rowCount:1,rows:[{cancelled:true}]};}
  assert.ok(['BEGIN','COMMIT','ROLLBACK',"SET LOCAL lock_timeout='1s'","SET LOCAL statement_timeout='5s'"].includes(sql));return {};
 }})};
 const resolveHost=async h=>{dns.push(h);return records(dns.length);};
 const send=(url,options,callback)=>{
  sends.push(url.href);
  assert.equal(options.rejectUnauthorized,true);assert.equal(options.servername,'article.example.org');
  assert.equal(options.agent,false);assert.equal(options.autoSelectFamily,false);
  options.lookup(url.hostname,{},(err,address,family)=>{assert.ifError(err);assert.equal(address,ip.address);assert.equal(family,4);});
  const req=new EventEmitter();req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{
   if(abortOnSend){controller.abort();return;}
   const res=Readable.from([Buffer.from('<article>synthetic article</article>')]);
   res.statusCode=redirect&&url.href===original?302:200;
   res.headers=res.statusCode===302?{location:'/next'}:{'content-type':'text/html; charset=utf-8'};
   res.socket={remoteAddress:peer};res.complete=true;callback(res);
  });
  return req;
 };
 return {service:createEgressValidation({pool,resolveHost,send}),dns,sends,targets,cancelCount:()=>cancelled};
}
test('explicit controlled transport required and output contains only aggregate validation receipt',async()=>{
 assert.throws(()=>createEgressValidation({}),/invalid_egress_validation_configuration/);
 const f=fixture();
 assert.deepEqual(await f.service.run(),expected('VALIDATED'));
 assert.deepEqual(f.sends,[original,next]);assert.equal(f.dns.length,2);
 assert.deepEqual(f.targets,[hash(original),hash(original),hash(original),hash(next),hash(next),hash(next),hash(next),hash(next)]);
 assert.equal(f.cancelCount(),1);
 assert.deepEqual(await f.service.run(),expected('IDLE'));
});
test('deny before DNS, after DNS, after response and before redirect; never release content',async()=>{
 for(const [denyAt,count,dnsCount] of [[1,0,0],[2,0,1],[3,1,1],[4,1,1],[5,1,2],[6,2,2],[7,2,2],[8,2,2]]){
  const f=fixture({denyAt});
  assert.deepEqual(await f.service.run(),expected('REJECTED'));
  assert.equal(f.sends.length,count);assert.equal(f.dns.length,dnsCount);assert.equal(f.cancelCount(),1);
 }
 const f=fixture({denyTarget:true});
 assert.deepEqual(await f.service.run(),expected('REJECTED'));
 assert.deepEqual(f.sends,[original]);assert.equal(f.dns.length,1);
});
test('mixed private DNS, rebinding and peer mismatch never validate',async()=>{
 for(const options of [{records:()=>[ip,{address:'169.254.169.254',family:4}]},{records:n=>n===1?[ip]:[{address:'127.0.0.1',family:4}]},{peer:'10.0.0.1'}]){
  const f=fixture(options);
  assert.deepEqual(await f.service.run(),expected('REJECTED'));assert.ok(f.sends.length<=1);assert.equal(f.cancelCount(),1);
 }
});
test('abort during response cancels lease and rejects; pre-aborted never claims',async()=>{
 const controller=new AbortController(),f=fixture({controller,abortOnSend:true});
 assert.deepEqual(await f.service.run({signal:controller.signal}),expected('REJECTED'));
 assert.equal(f.cancelCount(),1);assert.equal(f.sends.length,1);
 const other=fixture();
 assert.deepEqual(await other.service.run({signal:controller.signal}),expected('REJECTED'));
 assert.equal(other.cancelCount(),0);assert.equal(other.dns.length,0);
});

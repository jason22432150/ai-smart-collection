'use strict';
const {randomUUID}=require('node:crypto');
const {TextDecoder}=require('node:util');
const {classifySource}=require('./source-resolver.cjs');
const MAX_FRAME=4096,MAX_FRAMES=16,MAX_CHECKS=10,MAX_TIME=12000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fail=()=>{throw Error('source_egress_ipc_rejected');};
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function sourceUrl(v){
 if(typeof v!=='string'||v.length>2048||/[\x00-\x20\x7f\\]/.test(v))return null;
 try{
  const u=new URL(v),s=classifySource(v);
  return u.href===v&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&s.eligible&&s.platform==='WEB'?u:null;
 }catch{return null;}
}
// Private inherited stream pair. No network listener, shared bearer token,
// or caller-controlled file paths. Both endpoints must be trusted launch peers.
function createChannel({input,output,signal}){
 if(typeof input?.[Symbol.asyncIterator]!=='function'||typeof output?.write!=='function'||!(signal instanceof AbortSignal))fail();
 const iterator=input[Symbol.asyncIterator](),decoder=new TextDecoder('utf-8',{fatal:true});
 let buffer=Buffer.alloc(0),reads=0,writes=0,closed=false,reading=false,writing=false;
 // Pipe errors may also be emitted after a write callback. Never surface raw errors.
 input.on('error',()=>{});output.on('error',()=>{});
 function bounded(promise){
  return new Promise((resolve,reject)=>{
   const abort=()=>reject(Error('source_egress_ipc_rejected'));
   if(signal.aborted){abort();return;}
   signal.addEventListener('abort',abort,{once:true});
   Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
 }
 async function read(){
  if(closed||reading||signal.aborted||++reads>MAX_FRAMES)fail();
  reading=true;
  try{
   for(;;){
    const i=buffer.indexOf(10);
    if(i>=0){
     if(i===0||i>MAX_FRAME)fail();
     const line=buffer.subarray(0,i);
     buffer=buffer.subarray(i+1);
     const message=JSON.parse(decoder.decode(line));
     if(!message||typeof message!=='object'||Array.isArray(message))fail();
     return message;
    }
    if(buffer.length>MAX_FRAME)fail();
    const r=await bounded(iterator.next());
    if(r.done||!Buffer.isBuffer(r.value)||r.value.length>MAX_FRAME*2)fail();
    buffer=Buffer.concat([buffer,r.value]);
   }
  }finally{reading=false;}
 }
 async function write(message){
  if(closed||writing||signal.aborted||++writes>MAX_FRAMES)fail();
  const line=Buffer.from(JSON.stringify(message)+'\n');
  if(line.length>MAX_FRAME+1)fail();
  writing=true;
  try{await bounded(new Promise((resolve,reject)=>output.write(line,e=>e?reject(e):resolve())));}
  finally{writing=false;}
 }
 function close(success=false){
  if(closed)return;closed=true;
  input.destroy();
  if(success)output.end();else output.destroy();
 }
 return Object.freeze({read,write,close});
}
const receipt=outcome=>Object.freeze({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function deadlineSignal(ms,outer){
 const controller=new AbortController(),abort=()=>controller.abort();
 const timer=setTimeout(abort,Math.max(0,ms));
 outer?.addEventListener('abort',abort,{once:true});
 if(outer?.aborted||ms<=0)abort();
 return {signal:controller.signal,dispose(){clearTimeout(timer);outer?.removeEventListener('abort',abort);}};
}
async function brokerSession({input,output,lease,leases,signal=null,recordOutcome=null}){
 const source=sourceUrl(lease?.canonicalUrl),until=Date.parse(lease?.leaseUntil);
 if(!source||!Number.isFinite(until)||until<=Date.now()||signal?.aborted)fail();
 const end=Math.min(until,Date.now()+MAX_TIME),id=randomUUID();
 const deadline=deadlineSignal(end-Date.now(),signal);
 const channel=createChannel({input,output,signal:deadline.signal});
 let sequence=0,last=source.href,checks=0,phase=0,hops=0,success=false;
 try{
  await channel.write({kind:'start',id,url:source.href,until:end});
  for(;;){
   const m=await channel.read();
   if(m.id!==id||m.seq!==++sequence||Date.now()>=end)fail();
   if(exact(m,['kind','id','seq','target'])&&m.kind==='check'){
    const target=sourceUrl(m.target);
    if(!target||target.origin!==source.origin||++checks>MAX_CHECKS)fail();
    // Exactly three transport checks per hop. The first hop must use the
    // canonical URL; redirects are allowed only at a hop boundary.
    if(phase===0){
     if(hops===0&&target.href!==source.href)fail();
     if(++hops>3)fail();
     last=target.href;
    }else if(target.href!==last)fail();
    phase=(phase+1)%3;
    const r=await leases.recheck(lease,target.href);
    const allowed=!deadline.signal.aborted&&Date.now()<end&&r?.leaseValid===true&&r.networkEnabled===false&&r.persistentStorageAuthorized===false&&r.aiProcessingAuthorized===false;
    await channel.write({kind:'decision',id,seq:m.seq,allowed});
    if(!allowed)fail();
    continue;
   }
   if(exact(m,['kind','id','seq','outcome'])&&m.kind==='finish'){
    const ok=m.outcome==='VALIDATED';
    const httpFailure=['HTTP_429','HTTP_503','HTTP_PERMANENT'].includes(m.outcome);
    if(ok?(checks<3||phase!==0):(!recordOutcome||!httpFailure||checks<2||phase!==2))fail();
    const r=await leases.recheck(lease,last);
    if(deadline.signal.aborted||Date.now()>=end||r?.leaseValid!==true||r.networkEnabled!==false||r.persistentStorageAuthorized!==false||r.aiProcessingAuthorized!==false)fail();
    const outcome=recordOutcome?await recordOutcome(last,m.outcome):'VALIDATED';
    if(!['VALIDATED','RETRY_WAIT','FAILED'].includes(outcome))fail();
    await channel.write({kind:'ack',id,seq:m.seq});
    success=true;
    return receipt(outcome);
   }
   fail();
  }
 }finally{deadline.dispose();channel.close(success);}
}
async function egressSession({input,output,transport,signal=null,reportFailures=false}){
 if(typeof transport!=='function')fail();
 const deadline=deadlineSignal(MAX_TIME,signal),channel=createChannel({input,output,signal:deadline.signal});
 let timer,body,seq=0,success=false;
 try{
  const start=await channel.read();
  if(!exact(start,['kind','id','url','until'])||start.kind!=='start'||typeof start.id!=='string'||!UUID.test(start.id)||!sourceUrl(start.url)||!Number.isSafeInteger(start.until)||start.until<=Date.now()||start.until>Date.now()+MAX_TIME)fail();
  const runDeadline=deadlineSignal(start.until-Date.now(),deadline.signal);
  timer=runDeadline;
  let result,code='VALIDATED';
  try{result=await transport(start.url,{signal:runDeadline.signal,beforeRequest:async target=>{
   if(runDeadline.signal.aborted||Date.now()>=start.until||!sourceUrl(target)||++seq>MAX_CHECKS)return false;
   await channel.write({kind:'check',id:start.id,seq,target});
   const d=await channel.read();
   return !runDeadline.signal.aborted&&Date.now()<start.until&&exact(d,['kind','id','seq','allowed'])&&d.kind==='decision'&&d.id===start.id&&d.seq===seq&&d.allowed===true;
  }});}catch(e){
   if(!reportFailures||e?.name!=='SourceTransportError'||e.message!=='source_http_status'||!Number.isInteger(e.httpStatus)||e.httpStatus<100||e.httpStatus>599)throw e;
   // Do not retry earlier than a server-requested Retry-After; current short-lived
   // intent has no durable server-delay scheduler, so fail this intent instead.
   code=e.retryAfterPresent===false?(e.httpStatus===429?'HTTP_429':e.httpStatus===503?'HTTP_503':'HTTP_PERMANENT'):'HTTP_PERMANENT';
  }
  body=result?.body;
  if((code==='VALIDATED'&&!Buffer.isBuffer(body))||runDeadline.signal.aborted||Date.now()>=start.until)fail();
  await channel.write({kind:'finish',id:start.id,seq:++seq,outcome:code});
  const ack=await channel.read();
  if(runDeadline.signal.aborted||!exact(ack,['kind','id','seq'])||ack.kind!=='ack'||ack.id!==start.id||ack.seq!==seq)fail();
  success=true;
  return receipt(code);
 }finally{if(Buffer.isBuffer(body))body.fill(0);timer?.dispose();deadline.dispose();channel.close(success);}
}
module.exports={brokerSession,egressSession,createChannel};

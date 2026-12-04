'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {TextDecoder}=require('node:util');
const {classifySource}=require('./source-resolver.cjs');
const MAX_FRAME=4096,MAX_FRAMES=16,MAX_CHECKS=10,MAX_TIME=12000;
const BODY_LIMIT=1024*1024,CHUNK=2700,SNAPSHOT_FRAMES=MAX_FRAMES+Math.ceil(BODY_LIMIT/CHUNK)+3;
const hash=body=>createHash('sha256').update(body).digest('hex');
const validMedia=(type,charset)=>['text/html','application/xhtml+xml','text/plain'].includes(type)&&(charset===null||['utf-8','utf8'].includes(charset));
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
function createChannel({input,output,signal,snapshotMode=false}){
 const limit=snapshotMode?SNAPSHOT_FRAMES:MAX_FRAMES;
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
  if(closed||reading||signal.aborted||++reads>limit)fail();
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
  if(closed||writing||signal.aborted||++writes>limit)fail();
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
async function brokerSession({input,output,lease,leases,signal=null,recordOutcome=null,storeSnapshot=null}){
 const source=sourceUrl(lease?.canonicalUrl),until=Date.parse(lease?.leaseUntil);
 if(!source||!Number.isFinite(until)||until<=Date.now()||signal?.aborted)fail();
 const end=Math.min(until,Date.now()+MAX_TIME),id=randomUUID();
 const deadline=deadlineSignal(end-Date.now(),signal);
 const channel=createChannel({input,output,signal:deadline.signal,snapshotMode:storeSnapshot!==null});
 let sequence=0,last=source.href,checks=0,phase=0,hops=0,success=false,body=null;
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
   if(exact(m,['kind','id','seq','target','length','sha256','contentType','charset'])&&m.kind==='snapshot'){
    if(typeof storeSnapshot!=='function'||checks<3||phase!==0||m.target!==last||
       !Number.isSafeInteger(m.length)||m.length<1||m.length>BODY_LIMIT||
       typeof m.sha256!=='string'||!/^[a-f0-9]{64}$/.test(m.sha256)||!validMedia(m.contentType,m.charset))fail();
    const r=await leases.recheck(lease,last);
    if(deadline.signal.aborted||Date.now()>=end||r?.leaseValid!==true||r.networkEnabled!==false||r.persistentStorageAuthorized!==false||r.aiProcessingAuthorized!==false)fail();
    body=Buffer.alloc(m.length);
    await channel.write({kind:'ready',id,seq:m.seq});
    for(let offset=0;offset<body.length;){
     const c=await channel.read(),size=Math.min(CHUNK,body.length-offset);
     if(!exact(c,['kind','id','seq','data'])||c.kind!=='chunk'||c.id!==id||c.seq!==++sequence||Date.now()>=end||
        typeof c.data!=='string'||c.data.length!==4*Math.ceil(size/3))fail();
     const bytes=Buffer.from(c.data,'base64');
     try{
      if(bytes.length!==size||bytes.toString('base64')!==c.data)fail();
      bytes.copy(body,offset);offset+=size;
     }finally{bytes.fill(0);}
     await channel.write({kind:'chunkAck',id,seq:c.seq});
    }
    const done=await channel.read();
    if(!exact(done,['kind','id','seq'])||done.kind!=='snapshotEnd'||done.id!==id||done.seq!==++sequence||
       deadline.signal.aborted||Date.now()>=end||hash(body)!==m.sha256)fail();
    const fresh=await leases.recheck(lease,last);
    if(deadline.signal.aborted||Date.now()>=end||fresh?.leaseValid!==true||fresh.networkEnabled!==false||fresh.persistentStorageAuthorized!==false||fresh.aiProcessingAuthorized!==false)fail();
    const stored=await storeSnapshot(Object.freeze({body,finalUrl:last,contentType:m.contentType,charset:m.charset}));
    if(stored!==true)fail();
    await channel.write({kind:'ack',id,seq:done.seq});
    success=true;
    return receipt('CAPTURED');
   }
   if(exact(m,['kind','id','seq','outcome'])&&m.kind==='finish'){
    const ok=m.outcome==='VALIDATED';
    const httpFailure=['HTTP_429','HTTP_503','HTTP_PERMANENT'].includes(m.outcome);
    if(ok?(storeSnapshot!==null||checks<3||phase!==0):(!recordOutcome||!httpFailure||checks<2||phase!==2))fail();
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
 }finally{body?.fill(0);deadline.dispose();channel.close(success);}
}
async function egressSession({input,output,transport,signal=null,reportFailures=false,snapshotMode=false}){
 if(typeof transport!=='function')fail();
 const deadline=deadlineSignal(MAX_TIME,signal),channel=createChannel({input,output,signal:deadline.signal,snapshotMode});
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
  if(snapshotMode&&code==='VALIDATED'){
   if(body.length<1||body.length>BODY_LIMIT||!sourceUrl(result.finalUrl)||!validMedia(result.contentType,result.charset??null))fail();
   async function exchange(message,expected){
    await channel.write({...message,id:start.id,seq:++seq});
    const r=await channel.read();
    if(runDeadline.signal.aborted||!exact(r,['kind','id','seq'])||r.kind!==expected||r.id!==start.id||r.seq!==seq)fail();
   }
   await exchange({kind:'snapshot',target:result.finalUrl,length:body.length,sha256:hash(body),contentType:result.contentType,charset:result.charset??null},'ready');
   for(let offset=0;offset<body.length;offset+=CHUNK)
    await exchange({kind:'chunk',data:body.subarray(offset,offset+CHUNK).toString('base64')},'chunkAck');
   await exchange({kind:'snapshotEnd'},'ack');
   success=true;return receipt('CAPTURED');
  }
  await channel.write({kind:'finish',id:start.id,seq:++seq,outcome:code});
  const ack=await channel.read();
  if(runDeadline.signal.aborted||!exact(ack,['kind','id','seq'])||ack.kind!=='ack'||ack.id!==start.id||ack.seq!==seq)fail();
  success=true;
  return receipt(code);
 }finally{if(Buffer.isBuffer(body))body.fill(0);timer?.dispose();deadline.dispose();channel.close(success);}
}
module.exports={brokerSession,egressSession,createChannel};

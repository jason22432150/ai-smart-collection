'use strict';
const {createHash}=require('node:crypto');
const {classifySource}=require('./source-resolver.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v);
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
const operations=new Set(['INITIAL_CAPTURE','REFRESH_SOURCE']);
function exactUrl(value){
 if(typeof value!=='string'||value.length>2048||/[\x00-\x20\x7f\\]/.test(value))return null;
 try{
  const u=new URL(value),s=classifySource(value);
  return u.href===value&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&s.eligible&&s.platform==='WEB'?u:null;
 }catch{return null;}
}
const result=leaseValid=>Object.freeze({leaseValid,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function createSourceFetchLease({pool}={}){
 if(typeof pool?.connect!=='function')throw TypeError('invalid_source_fetch_lease_configuration');
 const issued=new WeakSet();
 async function tx(work){
  let c,started=false,committing=false;
  try{
   c=await pool.connect();await c.query('BEGIN');started=true;
   await c.query("SET LOCAL lock_timeout='1s'");await c.query("SET LOCAL statement_timeout='5s'");
   const value=await work(c);
   committing=true;await c.query('COMMIT');committing=false;started=false;
   return value;
  }catch{
   if(started){try{await c.query('ROLLBACK');}catch{try{c.release(true);}catch{}c=null;}}
   if(committing&&c){try{c.release(true);}catch{}c=null;}
   throw Error('source_fetch_lease_unavailable');
  }finally{c?.release();}
 }
 async function claim(){
  const lease=await tx(async c=>{
   const r=await c.query('SELECT * FROM public.claim_source_fetch()');
   if(r.rowCount===0)return null;
   const j=r.rows?.[0],until=new Date(j?.lease_until).getTime();
   if(r.rowCount!==1||!validId(j?.job_id)||!validId(j?.lease_id)||!exactUrl(j.canonical_url)||!operations.has(j.operation)||
   !Number.isFinite(until)||until<=Date.now())throw Error('invalid_fetch_lease_receipt');
   return Object.freeze({jobId:j.job_id,leaseId:j.lease_id,leaseUntil:new Date(until).toISOString(),canonicalUrl:j.canonical_url,operation:j.operation,networkEnabled:false});
  });
  if(lease)issued.add(lease);
  return lease;
 }
 async function recheck(lease,target){
  if(!lease||!issued.has(lease)||Date.parse(lease.leaseUntil)<=Date.now())return result(false);
  const u=exactUrl(target);
  if(!u||u.origin!==new URL(lease.canonicalUrl).origin)return result(false);
  try{
   const valid=await tx(async c=>{
    const r=await c.query('SELECT public.check_source_fetch($1,$2,$3,$4,$5) AS valid',[lease.jobId,lease.leaseId,digest(lease.canonicalUrl),digest(target),lease.operation]);
    return r.rowCount===1&&r.rows?.[0]?.valid===true;
   });
   return result(valid&&Date.parse(lease.leaseUntil)>Date.now());
  }catch{return result(false);}
 }
 async function cancel(lease){
  if(!lease||!issued.has(lease))return false;
  try{
   const cancelled=await tx(async c=>{
    const r=await c.query('SELECT public.cancel_source_fetch($1,$2) AS cancelled',[lease.jobId,lease.leaseId]);
    return r.rowCount===1&&r.rows?.[0]?.cancelled===true;
   });
   if(cancelled)issued.delete(lease);
   return cancelled;
  }catch{return false;}
 }
 async function finish(lease,target,code){
  if(!lease||!issued.has(lease)||Date.parse(lease.leaseUntil)<=Date.now())return null;
  const u=exactUrl(target);
  if(!u||u.origin!==new URL(lease.canonicalUrl).origin||!['VALIDATED','HTTP_429','HTTP_503','HTTP_PERMANENT'].includes(code))return null;
  try{
   const status=await tx(async c=>{
    const r=await c.query('SELECT public.finish_source_fetch($1,$2,$3,$4,$5,$6) AS status',[lease.jobId,lease.leaseId,digest(lease.canonicalUrl),digest(target),lease.operation,code]);
    const status=r.rows?.[0]?.status;
    return r.rowCount===1&&['VALIDATED','RETRY_WAIT','FAILED'].includes(status)?status:null;
   });
   if(status)issued.delete(lease);
   return status;
  }catch{return null;}
 }
 // Only a trusted internal caller may pass the actual in-memory transport result.
 // The parser and digest are derived here, never from user-supplied draft fields.
 async function storeSnapshot(lease,fetched){
  if(!lease||!issued.has(lease)||Date.parse(lease.leaseUntil)<=Date.now())return null;
  const u=exactUrl(fetched?.finalUrl);
  if(!u||u.origin!==new URL(lease.canonicalUrl).origin||!Buffer.isBuffer(fetched.body)||fetched.body.length>1024*1024)return null;
  try{
   const body=Buffer.from(fetched.body);
   let hash,parsed;
   try{
    hash=createHash('sha256').update(body).digest('hex');
    parsed=require('./source-article.cjs').extractArticle({body,contentType:fetched.contentType,charset:fetched.charset});
   }finally{body.fill(0);}
   const payload={method:parsed.method??'METADATA_ONLY',coverage:parsed.coverage,
    title:parsed.metadata.title,description:parsed.metadata.description,author:parsed.metadata.author,
    publishedAt:parsed.metadata.publishedAt,text:parsed.article,truncated:parsed.truncated};
   const result=await tx(async c=>{
    const q=await c.query('SELECT * FROM public.store_source_fetch_snapshot($1,$2,$3,$4,$5,$6,$7::jsonb)',
     [lease.jobId,lease.leaseId,digest(lease.canonicalUrl),digest(u.href),lease.operation,hash,JSON.stringify(payload)]);
    const r=q.rows?.[0];
    return q.rowCount===1&&validId(r?.snapshot_id)&&['CREATED','UNCHANGED'].includes(r.outcome)
     ?Object.freeze({snapshotId:r.snapshot_id,status:r.outcome,persistentStorageAuthorized:false,aiProcessingAuthorized:false}):null;
   });
   if(result)issued.delete(lease);
   return result;
  }catch{return null;}
 }
 return Object.freeze({claim,recheck,cancel,finish,storeSnapshot});
}
module.exports={createSourceFetchLease};

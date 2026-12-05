'use strict';
const {createSourceAiAnalysis}=require('./source-ai-analysis.cjs');
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function createSourceAiJobWorker({pool,provider}={}){
 if(typeof pool?.query!=='function')throw TypeError('invalid_ai_job_worker');
 const analysis=createSourceAiAnalysis({pool,provider,persist:true,jobMode:true});
 const key=provider.key,model=provider.model;
 if(key!=='local-openai')throw TypeError('invalid_ai_job_worker');
 let active=false;
 return Object.freeze({async runOnce({signal}={}){
  if(active||analysis.busy||signal?.aborted)return 'REJECTED';
  active=true;let job,controller,timer,abort;
  try{
   const r=await pool.query('SELECT public.reserve_source_ai_job($1,$2) AS result',[key,model]);
   if(r.rowCount!==1)return 'REJECTED';
   job=r.rows[0]?.result;
   if(job===null)return 'IDLE';
   const fields=['jobId','dispatchId','grantId','ownerId','sessionId','bookmarkId','snapshotId'];
   if(!job||!fields.every(k=>uuid(job[k])))return 'REJECTED';
   const remaining=Date.parse(job.releaseUntil)-Date.now();
   if(!Number.isFinite(remaining)||remaining<=0||remaining>45000||signal?.aborted)throw Error();
   controller=new AbortController();abort=()=>controller.abort();
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
   timer=setTimeout(abort,remaining);
   const {grantId,ownerId,sessionId,bookmarkId,snapshotId,dispatchId}=job;
   const result=await analysis.analyze({grantId,ownerId,sessionId,bookmarkId,snapshotId,dispatchId},{signal:controller.signal});
   return uuid(result.analysisId)?'COMPLETED':'REJECTED';
  }catch{
   // A commit may have succeeded despite a lost acknowledgement. SQL never
   // overwrites a finished job, and this worker never repeats a dispatch.
   if(uuid(job?.jobId)&&uuid(job?.dispatchId)&&uuid(job?.ownerId)){
    try{await pool.query('SELECT public.fail_source_ai_job($1,$2,$3)',[job.jobId,job.dispatchId,job.ownerId]);}catch{}
   }
   return 'REJECTED';
  }finally{clearTimeout(timer);if(abort)signal?.removeEventListener('abort',abort);active=false;}
 }});
}
module.exports={createSourceAiJobWorker};

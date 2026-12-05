'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
// Production worker has EXECUTE on one bounded routine, never direct table
// SELECT/UPDATE/DELETE. The original internal retention helpers remain fixtures.
async function runRestrictedBatch(pool,kind,{batchSize}={}){
 if(typeof pool?.query!=='function'||!['expired','revoked','ai-jobs'].includes(kind)||!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>1000)throw Error('invalid_snapshot_maintenance_configuration');
 const result=kind==='ai-jobs'
  ?await pool.query('SELECT outcome,deleted FROM public.run_source_ai_job_maintenance($1)',[batchSize])
  :await pool.query('SELECT outcome,deleted FROM public.run_snapshot_maintenance($1,$2)',[kind,batchSize]);
 const r=result?.rows?.[0];
 if(result?.rowCount!==1||!r||!Number.isSafeInteger(r.deleted)||r.deleted<0||r.deleted>batchSize||
  !['completed','busy'].includes(r.outcome)||(r.outcome==='busy'&&r.deleted!==0))throw Error('snapshot_maintenance_unavailable');
 return Object.freeze({outcome:r.outcome,deleted:r.deleted});
}
const pruneExpiredSnapshots=(pool,options)=>runRestrictedBatch(pool,'expired',options);
const pruneRevokedSnapshots=(pool,options)=>runRestrictedBatch(pool,'revoked',options);
const pruneExpiredAiJobs=(pool,options)=>runRestrictedBatch(pool,'ai-jobs',options);
const integer=(v,fallback,min,max)=>{
 if(v===undefined)return fallback;
 if(typeof v!=='string'||!/^[0-9]+$/.test(v))throw Error('invalid_snapshot_maintenance_configuration');
 const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_snapshot_maintenance_configuration');
 return n;
};
function readConfig(env){
 return Object.freeze({batchSize:integer(env.SNAPSHOT_MAINTENANCE_BATCH_SIZE,250,1,1000),
  intervalMs:1000*integer(env.SNAPSHOT_MAINTENANCE_INTERVAL_SECONDS,300,10,86400)});
}
// At most one batch per category per cycle. Never infer exhaustion from a
// short/empty batch: locked rows and concurrent changes may remain.
async function runCycle(pool,{batchSize,signal,expired=pruneExpiredSnapshots,revoked=pruneRevokedSnapshots,aiJobs=pruneExpiredAiJobs}){
 const report={expired:0,revoked:0,aiJobs:0,busy:0,failed:0,attempted:0};
 for(const [name,prune] of [['revoked',revoked],['expired',expired],['aiJobs',aiJobs]]){
  if(signal?.aborted)break;
  report.attempted++;
  try{
   const r=await prune(pool,{batchSize});
   if(r?.outcome==='busy'&&r.deleted===0)report.busy++;
   else if(r?.outcome==='completed'&&Number.isSafeInteger(r.deleted)&&r.deleted>=0&&r.deleted<=batchSize)report[name]=r.deleted;
   else report.failed++;
  }catch{report.failed++;}
 }
 return Object.freeze(report);
}
async function runWorker(pool,{batchSize,intervalMs,signal,once=false,log=()=>{},wait=ms=>sleep(ms,undefined,{signal}),cycle=runCycle}){
 let failures=0;
 while(!signal?.aborted){
  const r=await cycle(pool,{batchSize,signal});
  log(Object.freeze({event:'snapshot_maintenance_cycle',...r}));
  if(once)return r.failed||r.busy||r.attempted!==3?1:0;
  if(signal?.aborted)break;
  failures=r.failed?Math.min(failures+1,7):0;
  const delay=failures?Math.min(intervalMs,5000*2**(failures-1),300000):r.busy?Math.min(intervalMs,10000):intervalMs;
  try{await wait(delay);}catch(e){if(!signal?.aborted)throw e;}
 }
 return 0;
}
async function main(){
 let pool;
 const stop=new AbortController();
 const shutdown=()=>stop.abort();
 const log=r=>process.stdout.write(JSON.stringify(r)+'\n');
 process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
 try{
  const args=process.argv.slice(2);
  if(args.length!==1||!['--once','--loop'].includes(args[0]))throw Error('invalid_snapshot_maintenance_mode');
  const config=readConfig(process.env);
  // Explicit connection fields; no API JWT, SMTP, Redis or provider secrets.
  const password=process.env.SNAPSHOT_DB_PASSWORD;
  if(typeof password!=='string'||! /^[0-9a-f]{64}$/.test(password)||!process.env.SNAPSHOT_DB_HOST||process.env.SNAPSHOT_DB_USER!=='snapshot_maintenance'||!process.env.SNAPSHOT_DB_NAME)throw Error('invalid_snapshot_maintenance_connection');
  const {Pool}=require('pg');
  pool=new Pool({host:process.env.SNAPSHOT_DB_HOST,user:process.env.SNAPSHOT_DB_USER,database:process.env.SNAPSHOT_DB_NAME,password,
   port:integer(process.env.SNAPSHOT_DB_PORT,5432,1,65535),max:1,connectionTimeoutMillis:3000,statement_timeout:5000,
   options:'-c lock_timeout=1000',idle_in_transaction_session_timeout:10000,application_name:'snapshot-maintenance'});
  pool.on('error',()=>log({event:'snapshot_maintenance_idle_connection_error'}));
  log({event:'snapshot_maintenance_started',mode:args[0]==='--once'?'once':'loop',...config});
  process.exitCode=await runWorker(pool,{...config,signal:stop.signal,once:args[0]==='--once',log});
 }catch{log({event:'snapshot_maintenance_unavailable'});process.exitCode=1;}
 finally{
  if(pool){try{await pool.end();}catch{process.exitCode=1;}}
  process.removeListener('SIGTERM',shutdown);process.removeListener('SIGINT',shutdown);
  log({event:'snapshot_maintenance_stopped'});
 }
}
if(require.main===module)main().catch(()=>{process.exitCode=1;});
module.exports={readConfig,runCycle,runWorker,runRestrictedBatch};

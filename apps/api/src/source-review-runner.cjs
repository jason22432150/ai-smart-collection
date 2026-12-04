'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
const {createSourceReviewWorker}=require('./source-review-worker.cjs');
function readConfig(env){
 const password=env.SOURCE_REVIEW_DB_PASSWORD;
 if(typeof password!=='string'||! /^[a-f0-9]{64}$/.test(password)||new Set(password).size<8||
 env.SOURCE_REVIEW_MODE!=='deny-only'||Object.keys(env).some(k=>k.startsWith('AUTH_PRIVATE_')||
 ['DATABASE_URL','PRIVATE_POSTGRES_PASSWORD','PRIVATE_API_DB_PASSWORD','PRIVATE_OPERATOR_DB_PASSWORD','POSTGRES_PASSWORD','PGPASSWORD','PRIVATE_REDIS_PASSWORD','SNAPSHOT_DB_PASSWORD','SNAPSHOT_MAINTENANCE_DB_PASSWORD'].includes(k)))throw Error('invalid_source_review_configuration');
 const interval=env.SOURCE_REVIEW_INTERVAL_SECONDS??'10';
 if(!/^[0-9]+$/.test(interval)||!Number.isSafeInteger(Number(interval))||Number(interval)<5||Number(interval)>300)throw Error('invalid_source_review_configuration');
 return {password,intervalMs:Number(interval)*1000};
}
async function verifyRole(pool){
 const r=await pool.query("SELECT current_user AS who,session_user AS login,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolinherit,r.rolreplication,r.rolbypassrls,EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid) AS member,has_schema_privilege(current_user,'public','CREATE') AS schema_create FROM pg_catalog.pg_roles r WHERE r.rolname=current_user");
 const row=r.rows?.[0];
 if(r.rowCount!==1||row?.who!=='source_review_worker'||row.login!==row.who||
 ['rolsuper','rolcreatedb','rolcreaterole','rolinherit','rolreplication','rolbypassrls','member','schema_create'].some(k=>row[k]!==false))throw Error('invalid_source_review_role');
}
async function runCycle(worker,signal){
 if(signal?.aborted)return 'stopped';
 try{
  const lease=await worker.claim();
  if(!lease)return 'idle';
  if(signal?.aborted)return 'stopped'; // lease is cancelled on expiration, never reissued
  if(!await worker.recheck(lease)||signal?.aborted)return signal?.aborted?'stopped':'rejected';
  return await worker.deny(lease)?'denied':'rejected';
 }catch{return 'failed';}
}
async function runLoop(worker,{intervalMs,signal,once=false,log=()=>{},wait=ms=>sleep(ms,undefined,{signal})}){
 let failures=0;
 while(!signal?.aborted){
  const outcome=await runCycle(worker,signal);
  log({event:'source_review_cycle',outcome,networkEnabled:false});
  if(once)return ['denied','idle'].includes(outcome)?0:1;
  if(signal?.aborted)break;
  failures=outcome==='failed'?Math.min(7,failures+1):0;
  const delay=failures?Math.min(300000,intervalMs*2**(failures-1)):intervalMs;
  try{await wait(delay);}catch(e){if(!signal?.aborted)throw e;}
 }
 return once?1:0;
}
async function main(){
 const stop=new AbortController(),shutdown=()=>stop.abort();
 const log=r=>process.stdout.write(JSON.stringify(r)+'\n');
 process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
 let pool;
 try{
  const args=process.argv.slice(2);
  if(args.length!==1||!['--once','--loop'].includes(args[0]))throw Error('invalid_source_review_mode');
  const {password,intervalMs}=readConfig(process.env);
  const {Pool}=require('pg');
  // Fixed service identity, no caller-supplied URL, host or port.
  pool=new Pool({host:'postgres',port:5432,database:'smart_collection',user:'source_review_worker',password,max:1,connectionTimeoutMillis:3000,statement_timeout:5000,idle_in_transaction_session_timeout:10000,application_name:'source-review-worker'});
  pool.on('error',()=>log({event:'source_review_idle_connection_error'}));
  await verifyRole(pool);
  log({event:'source_review_started',mode:'deny-only',networkEnabled:false});
  process.exitCode=await runLoop(createSourceReviewWorker({pool}),{intervalMs,signal:stop.signal,once:args[0]==='--once',log});
 }catch{log({event:'source_review_unavailable'});process.exitCode=1;}
 finally{
  if(pool){try{await pool.end();}catch{process.exitCode=1;}}
  process.removeListener('SIGTERM',shutdown);process.removeListener('SIGINT',shutdown);
  log({event:'source_review_stopped'});
 }
}
if(require.main===module)main().catch(()=>{process.exitCode=1;});
module.exports={readConfig,verifyRole,runCycle,runLoop};

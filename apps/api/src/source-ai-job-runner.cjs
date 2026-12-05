'use strict';
const {createLocalAiProvider}=require('./source-ai-local-provider.cjs');
const {createSourceAiJobWorker}=require('./source-ai-job-worker.cjs');
const {createSourceAiJobScheduler}=require('./source-ai-job-scheduler.cjs');
const integer=(v,d,min,max)=>{
 if(v===undefined)return d;
 if(typeof v!=='string'||!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<min||Number(v)>max)throw Error('invalid_ai_runner_configuration');
 return Number(v);
};
function readConfig(env){
 const password=env.SOURCE_AI_WORKER_DB_PASSWORD;
 if(env.SOURCE_AI_WORKER_MODE!=='loopback-only'||typeof password!=='string'||!/^[a-f0-9]{64}$/.test(password)||new Set(password).size<8||
 Object.keys(env).some(k=>k.startsWith('AUTH_PRIVATE_')||k.startsWith('PG')||['DATABASE_URL','PRIVATE_POSTGRES_PASSWORD','POSTGRES_PASSWORD','PRIVATE_API_DB_PASSWORD','PRIVATE_OPERATOR_DB_PASSWORD','PRIVATE_REDIS_PASSWORD','SNAPSHOT_DB_PASSWORD','SNAPSHOT_MAINTENANCE_DB_PASSWORD','SOURCE_REVIEW_DB_PASSWORD','SOURCE_AI_OPERATOR_DB_PASSWORD'].includes(k)))throw Error('invalid_ai_runner_configuration');
 const intervalMs=1000*integer(env.SOURCE_AI_WORKER_INTERVAL_SECONDS,5,1,300);
 const maxBackoffMs=1000*integer(env.SOURCE_AI_WORKER_MAX_BACKOFF_SECONDS,60,1,300);
 if(maxBackoffMs<intervalMs)throw Error('invalid_ai_runner_configuration');
 const provider=createLocalAiProvider({origin:env.SOURCE_AI_WORKER_ORIGIN,model:env.SOURCE_AI_WORKER_MODEL});
 return Object.freeze({password,intervalMs,maxBackoffMs,provider});
}
const REQUIRED=['public.reserve_source_ai_job(text,text)','public.source_ai_job_step(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,uuid)','public.store_source_ai_job_result(uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb,uuid)','public.fail_source_ai_job(uuid,uuid,uuid)'];
const DENIED=['public.approve_source_ai_job(uuid,uuid,text,timestamptz)','public.list_source_ai_pending(integer)','public.issue_source_ai_grant(uuid,uuid,uuid,uuid,uuid,text,text,text,text,timestamptz,timestamptz)','public.revoke_source_ai_grant(uuid,uuid)','public.run_source_ai_job_maintenance(integer)'];
async function verifyRole(pool){
 const r=await pool.query(`SELECT current_user AS who,session_user AS login,
 r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolinherit,r.rolreplication,r.rolbypassrls,
 EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid) AS member,
 has_schema_privilege(r.oid,'public','CREATE') AS schema_create,
 EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND
 (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS table_access,
 NOT EXISTS(SELECT 1 FROM unnest($1::text[]) AS f(signature) WHERE NOT has_function_privilege(r.oid,f.signature,'EXECUTE')) AS required,
 EXISTS(SELECT 1 FROM unnest($2::text[]) AS f(signature) WHERE has_function_privilege(r.oid,f.signature,'EXECUTE')) AS forbidden
 FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`,[REQUIRED,DENIED]);
 const v=r.rows?.[0];
 if(r.rowCount!==1||v?.who!=='source_ai_worker'||v.login!==v.who||v.required!==true||
 ['rolsuper','rolcreatedb','rolcreaterole','rolinherit','rolreplication','rolbypassrls','member','schema_create','table_access','forbidden'].some(k=>v[k]!==false))throw Error('invalid_ai_runner_role');
}
async function run({pool,config,mode,signal,log=()=>{}}){
 if(!['--check','--once','--loop'].includes(mode)||signal?.aborted)throw Error('invalid_ai_runner_mode');
 await verifyRole(pool);
 if(signal?.aborted)throw Error('ai_runner_stopped');
 log({event:'source_ai_runner_ready',mode});
 if(mode==='--check')return 0;
 const worker=createSourceAiJobWorker({pool,provider:config.provider});
 const guarded={async runOnce({signal}={}){
  if(signal?.aborted||!await config.provider.ready({signal})||signal?.aborted)return 'PROVIDER_UNAVAILABLE';
  return worker.runOnce({signal});
 }};
 return createSourceAiJobScheduler({worker:guarded,intervalMs:config.intervalMs,maxBackoffMs:config.maxBackoffMs}).run({signal,once:mode==='--once',log});
}
async function main(){
 const stop=new AbortController(),shutdown=()=>stop.abort(),log=r=>process.stdout.write(JSON.stringify(r)+'\n');
 process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
 let pool;
 try{
  const args=process.argv.slice(2);
  if(args.length!==1||!['--check','--once','--loop'].includes(args[0]))throw Error();
  const config=readConfig(process.env);
  const {Pool}=require('pg');
  pool=new Pool({host:'postgres',port:5432,database:'smart_collection',user:'source_ai_worker',password:config.password,max:1,connectionTimeoutMillis:3000,statement_timeout:5000,options:'-c lock_timeout=1000',idle_in_transaction_session_timeout:10000,application_name:'source-ai-worker'});
  pool.on('error',()=>{log({event:'source_ai_runner_connection_error'});process.exitCode=1;stop.abort();});
  const code=await run({pool,config,mode:args[0],signal:stop.signal,log});
  if(process.exitCode!==1)process.exitCode=code;
 }catch{log({event:'source_ai_runner_unavailable'});process.exitCode=1;}
 finally{
  if(pool){try{await pool.end();}catch{process.exitCode=1;}}
  process.removeListener('SIGTERM',shutdown);process.removeListener('SIGINT',shutdown);
  log({event:'source_ai_runner_stopped'});
 }
}
if(require.main===module)main().catch(()=>{process.exitCode=1;});
module.exports={readConfig,verifyRole,run};

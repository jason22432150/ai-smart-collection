'use strict';
// Executed via the disposable Compose worker container, not against production.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const pool=new Pool({host:process.env.SNAPSHOT_DB_HOST,user:process.env.SNAPSHOT_DB_USER,database:process.env.SNAPSHOT_DB_NAME,password:process.env.SNAPSHOT_DB_PASSWORD,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
(async()=>{
 try{
  const r=(await pool.query("SELECT current_user AS who,session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  assert.deepEqual(r,{who:'snapshot_maintenance',login:'snapshot_maintenance',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
  for(const sql of [
   'SELECT article_text FROM public.content_snapshots',
   'SELECT id FROM public.auth_users',
   'SELECT * FROM public.auth_sessions',
   'SELECT * FROM public.source_ai_jobs',
   'DELETE FROM public.source_ai_jobs WHERE false',
   'SELECT * FROM public.source_storage_rights',
   'SELECT * FROM public.source_storage_restore_guard',
   'DELETE FROM public.content_snapshots WHERE false',
   'UPDATE public.source_storage_restore_guard SET quarantined_at=NULL WHERE false',
   'DELETE FROM public.bookmarks WHERE false',
   'SET ROLE smart_collection',
   'CREATE TABLE public.maintenance_forbidden_test(id integer)',
   'ALTER ROLE smart_collection NOLOGIN',
   "SELECT * FROM public.run_snapshot_maintenance('expired',0)",
   "SELECT * FROM public.run_snapshot_maintenance('revoked',1001)",
   "SELECT * FROM public.run_snapshot_maintenance('unknown',1)",
   "SELECT * FROM public.run_snapshot_maintenance(NULL,1)",
   "SELECT * FROM public.run_snapshot_maintenance('expired',NULL)",
   'SELECT * FROM public.run_source_ai_job_maintenance(0)',
   'SELECT * FROM public.run_source_ai_job_maintenance(1001)',
   'SELECT * FROM public.run_source_ai_job_maintenance(NULL)'
  ]) await assert.rejects(pool.query(sql),e=>e.code==='42501');
  console.log('SOURCE-04a1 PASS: restricted login and denied direct operations');
 }finally{await pool.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});

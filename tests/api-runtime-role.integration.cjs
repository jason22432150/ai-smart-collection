'use strict';
// Disposable CI only. The role is provisioned temporarily by CI, not production.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const password=process.env.CI_RUNTIME_DB_PASSWORD;
assert.match(password??'',/^[a-f0-9]{64}$/);
const pool=new Pool({host:'postgres',database:'smart_collection',user:'collection_api_runtime',password,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
(async()=>{
 try{
  const r=(await pool.query("SELECT current_user AS who,session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
  assert.deepEqual(r,{who:'collection_api_runtime',login:'collection_api_runtime',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const user=randomUUID(),bookmark=randomUUID(),url='https://example.org/runtime-fixture';
   await client.query('INSERT INTO auth_users(id,username) VALUES($1,$2)',[user,'runtime_'+user.slice(0,12)]);
   assert.equal((await client.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[user])).rowCount,1);
   await client.query('INSERT INTO bookmarks(id,owner_id,original_url,canonical_url) VALUES($1,$2,$3,$3)',[bookmark,user,url]);
   assert.equal((await client.query("UPDATE bookmarks SET status='DONE' WHERE id=$1 AND owner_id=$2 RETURNING id",[bookmark,user])).rowCount,1);
   assert.equal((await client.query('DELETE FROM bookmarks WHERE id=$1 AND owner_id=$2',[bookmark,user])).rowCount,1);
   await client.query('ROLLBACK');
  }finally{try{await client.query('ROLLBACK');}finally{client.release();}}
  for(const sql of [
   'SELECT article_text FROM public.content_snapshots',
   'SELECT * FROM public.source_storage_rights',
   'SELECT * FROM public.source_storage_restore_guard',
   'DELETE FROM public.content_snapshots WHERE false',
   'UPDATE public.source_storage_restore_guard SET quarantined_at=NULL WHERE false',
   'DELETE FROM public.auth_users WHERE false',
   'DELETE FROM public.auth_security_events WHERE false',
   'UPDATE public.auth_security_events SET occurred_at=clock_timestamp() WHERE false',
   'DELETE FROM public.auth_invitations WHERE false',
   'INSERT INTO public.auth_invitations DEFAULT VALUES',
   'TRUNCATE public.bookmarks',
   'ALTER TABLE public.bookmarks ADD COLUMN forbidden_test text',
   'CREATE TABLE public.runtime_forbidden_test(id integer)',
   'SET ROLE smart_collection',
   'SET ROLE snapshot_maintenance',
   'ALTER ROLE smart_collection NOLOGIN',
   "SELECT * FROM public.run_snapshot_maintenance('expired',1)"
  ])await assert.rejects(pool.query(sql),e=>e.code==='42501');
  console.log('SOURCE-04a2a PASS: runtime login, bookmark transaction, and forbidden operations');
 }finally{await pool.end();}
})().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;});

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
  // Start an additional demo-mode API in the disposable API container, with
  // ONLY the runtime credential. Keep the regular CI API untouched.
  const {spawn}=require('node:child_process');
  const {once}=require('node:events');
  const {setTimeout:sleep}=require('node:timers/promises');
  const token='runtime-ci-'+randomUUID(),url='https://example.org/runtime-'+randomUUID();
  const child=spawn(process.execPath,['apps/api/dist/main.js'],{env:{
   PATH:process.env.PATH,NODE_ENV:'development',ALLOW_DEMO_AUTH:'true',DEMO_BEARER_TOKEN:token,
   PORT:'3098',DATABASE_URL:'postgres://collection_api_runtime:'+password+'@postgres:5432/smart_collection'
  },stdio:'ignore'});
  const exited=once(child,'exit');
  try{
   const origin='http://127.0.0.1:3098';
   let ready=false;
   for(let i=0;i<50;i++){
    if(child.exitCode!==null||child.signalCode!==null)break;
    try{if((await fetch(origin+'/health',{signal:AbortSignal.timeout(500)})).ok){ready=true;break;}}catch{}
    await sleep(200);
   }
   assert.ok(ready,'restricted runtime API did not start');
   const headers={'Content-Type':'application/json',Authorization:'Bearer '+token};
   const options={method:'POST',headers,body:JSON.stringify({url,clientRequestId:randomUUID()})};
   assert.equal((await fetch(origin+'/api/v1/bookmarks')).status,401);
   const first=await fetch(origin+'/api/v1/bookmarks',options);
   assert.equal(first.status,201);
   const saved=await first.json();assert.equal(saved.alreadySaved,false);
   const repeat=await fetch(origin+'/api/v1/bookmarks',options);
   assert.equal(repeat.status,201);assert.equal((await repeat.json()).data.id,saved.data.id);
   const list=await fetch(origin+'/api/v1/bookmarks?limit=100',{headers});
   assert.equal(list.status,200);assert.ok((await list.json()).data.some(x=>x.id===saved.data.id));
  }finally{
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
   const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
   try{await exited;}finally{clearTimeout(timer);}
   await pool.query("DELETE FROM bookmarks WHERE owner_id='00000000-0000-4000-8000-000000000001' AND canonical_url=$1",[url]);
  }
  console.log('SOURCE-04a2a PASS: runtime login, forbidden operations, and actual restricted NestJS bookmark API');
 }finally{await pool.end();}
})().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;});

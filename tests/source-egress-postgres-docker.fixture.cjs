'use strict';
// Disposable CI entrypoint, not a production launcher.
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {networkInterfaces}=require('node:os');
const {readFileSync}=require('node:fs');
const {createEgressBroker}=require('./apps/api/dist/source-egress-broker.cjs');
const mode=process.argv[2];
assert.ok(['allow','deny','disconnect','idle','snapshot','snapshot-deny'].includes(mode));
assert.equal(process.getuid(),1000);
assert.deepEqual(Object.keys(networkInterfaces()),['lo']);
const status=readFileSync('/proc/self/status','utf8');
for(const k of ['CapEff','CapPrm','CapBnd','CapAmb'])assert.match(status,new RegExp('^'+k+':\\s+0+$','m'));
assert.match(status,/^NoNewPrivs:\s+1$/m);
const password=process.env.CI_FETCH_DB_PASSWORD;
assert.match(password??'',/^[0-9a-f]{64}$/);
assert.ok(!Object.keys(process.env).some(k=>/^(AUTH_PRIVATE_|PRIVATE_.*PASSWORD|DATABASE_URL$|PGPASSWORD$|POSTGRES_PASSWORD$|SOURCE_.*DB_PASSWORD)/.test(k)));
const pool=new Pool({host:'127.0.0.1',port:5432,database:'smart_collection',user:'source_fetch_worker',password,max:1,connectionTimeoutMillis:3000,statement_timeout:5000,idle_in_transaction_session_timeout:10000});
async function main(){
 const r=(await pool.query("SELECT current_user AS who,session_user AS login,host(inet_server_addr()) AS address,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
 assert.deepEqual(r,{who:'source_fetch_worker',login:'source_fetch_worker',address:'127.0.0.1',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,rolbypassrls:false});
 for(const sql of ['SELECT * FROM public.auth_users','SELECT * FROM public.source_capture_jobs','SELECT * FROM public.source_read_evidence','SELECT * FROM public.bookmarks','SET ROLE smart_collection','SELECT * FROM public.claim_source_review()'])
  await assert.rejects(pool.query(sql),e=>e.code==='42501');
 const result=await createEgressBroker({pool,snapshotMode:mode.startsWith('snapshot')}).run({input:process.stdin,output:process.stdout});
 assert.deepEqual(result,{outcome:mode==='snapshot'?'CAPTURED':mode==='allow'?'VALIDATED':mode==='idle'?'IDLE':'REJECTED',networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
 process.exitCode=['allow','snapshot'].includes(mode)?0:mode==='idle'?4:3;
}
main().catch(()=>{process.exitCode=1;}).finally(()=>pool.end().catch(()=>{process.exitCode=1;}));

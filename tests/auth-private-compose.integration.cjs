'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {createClient}=require('@redis/client');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const {readAuthMode,PRIVATE_ISSUER,PRIVATE_AUDIENCE,PRIVATE_KID}=require('./apps/api/dist/auth-mode.js');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:4});
const mode=readAuthMode(process.env),prefix='private_'+randomBytes(5).toString('hex'),password='violet comet orchard 47',ids=[];
const restricted=process.env.CI_PRIVATE_RUNTIME_PASSWORD!==undefined;
const origin=restricted?'http://127.0.0.1:3098':'http://127.0.0.1:3000';
let child,exited;
async function startRestricted(){
 if(!restricted)return;
 const p=process.env.CI_PRIVATE_RUNTIME_PASSWORD;
 assert.match(p,/^[0-9a-f]{64}$/);
 // Explicit allowlist for a child running in the disposable legacy fixture.
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>k.startsWith('AUTH_PRIVATE_')||['NODE_ENV','AUTH_MODE','ALLOW_DEMO_AUTH','PRIVATE_API_ORIGIN','PRIVATE_WEB_ORIGIN','PRIVATE_REDIS_PASSWORD','PATH'].includes(k)));
 Object.assign(env,{AUTH_PRIVATE_RATE_SECRET_B64:randomBytes(32).toString('base64'),PORT:'3098',PRIVATE_DB_MODE:'runtime',PRIVATE_API_DB_PASSWORD:p,DATABASE_URL:'postgres://collection_api_runtime:'+p+'@postgres:5432/smart_collection'});
 assert.equal(readAuthMode(env).config.databaseRole,'collection_api_runtime');
 assert.throws(()=>readAuthMode({...env,PRIVATE_POSTGRES_PASSWORD:process.env.PRIVATE_POSTGRES_PASSWORD}),/privileged_database_secret/);
 assert.throws(()=>readAuthMode({...env,DATABASE_URL:process.env.DATABASE_URL}),/invalid_private_database_configuration/);
 const {assertRuntimeDatabase}=require('./apps/api/dist/auth-runtime-db.cjs');
 await assert.rejects(assertRuntimeDatabase(pool),/invalid_private_runtime_database_role/);
 const runtimePool=new Pool({connectionString:env.DATABASE_URL,max:1});
 try{await assertRuntimeDatabase(runtimePool);}finally{await runtimePool.end();}
 const {spawn}=require('node:child_process');
 const {once}=require('node:events');
 child=spawn(process.execPath,['apps/api/dist/main.js'],{env,stdio:'ignore'});
 exited=once(child,'exit');
 for(let i=0;i<80;i++){
  if(child.exitCode!==null||child.signalCode!==null)break;
  try{if((await fetch(origin+'/health',{signal:AbortSignal.timeout(500)})).ok)return;}catch{}
  await new Promise(r=>setTimeout(r,250));
 }
 throw Error('restricted private API startup failed');
}
async function stopRestricted(){
 if(!child)return;
 if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
 const timer=setTimeout(()=>child.kill('SIGKILL'),5000);
 try{await exited;}finally{clearTimeout(timer);}
}
let redis,anonymous;
async function req(path,body,token,extra={}){
 return fetch(origin+'/api/v1/'+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
}
async function status(res,expected){assert.equal(res.status,expected);return res.json();}
async function account(label,approved){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);if(approved)await approveAccount(pool,a.userId);return a;
}
async function login(a,label){
 const pair=await status(await req('auth/login',{email:a.email,password,deviceLabel:label}),200);
 assert.equal(pair.userId,a.userId);
 const [header,payload]=pair.accessToken.split('.').slice(0,2).map(v=>JSON.parse(Buffer.from(v,'base64url').toString('utf8')));
 assert.equal(header.kid,PRIVATE_KID);assert.equal(payload.iss,PRIVATE_ISSUER);assert.equal(payload.aud,PRIVATE_AUDIENCE);
 return pair;
}
async function main(){
 await startRestricted();
 assert.equal(mode.kind,'private');
 assert.equal((await (await fetch(origin+'/health')).json()).mode,'private');
 await status(await req('me'),401);
 await status(await req('auth/google/begin',{clientBinding:randomBytes(32).toString('base64url')}),404);
 // Actual Redis account can use rate-limit keys, not arbitrary keys or admin commands.
 redis=createClient({url:mode.redisUrl,disableOfflineQueue:true,socket:{reconnectStrategy:false}});redis.on('error',()=>{});await redis.connect();
 assert.equal(await redis.ping(),'PONG');
 await assert.rejects(redis.get('unrelated:key'),/NOPERM/);
 await assert.rejects(redis.sendCommand(['FLUSHALL']),/NOPERM/);
 anonymous=createClient({url:'redis://redis:6379',disableOfflineQueue:true,socket:{reconnectStrategy:false}});anonymous.on('error',()=>{});
 try{await anonymous.connect();await assert.rejects(anonymous.ping(),/NOAUTH/);}catch(e){assert.match(String(e),/NOAUTH/);}
 const a=await account('alice',true),b=await account('bob',true),pending=await account('pending',false);
 await status(await req('auth/login',{email:pending.email,password}),401);
 await status(await req('auth/login',{email:a.email,password},undefined,{Origin:'https://collection.example.com'}),403);
 const x=await login(a,'Private CI mobile'),y=await login(a,'Private CI Web'),z=await login(b,'Other account');
 assert.equal((await status(await req('me',undefined,x.accessToken),200)).data.userId,a.userId);
 const row=await status(await req('bookmarks',{url:'https://example.test/'+prefix},x.accessToken),201);
 const read=await status(await req('bookmarks',undefined,y.accessToken),200);assert.equal(read.data[0].id,row.data.id);
 assert.deepEqual((await status(await req('bookmarks',undefined,z.accessToken),200)).data,[]);
 const devices=await status(await req('auth/sessions',undefined,x.accessToken),200);assert.equal(devices.items.length,2);
 await status(await req('auth/sessions/revoke',{familyId:y.refreshFamilyId},x.accessToken),200);
 await status(await req('me',undefined,y.accessToken),401);
 await status(await req('auth/logout-all',{},x.accessToken),200);
 await status(await req('me',undefined,x.accessToken),401);
 await status(await req('me',undefined,z.accessToken),200);
 console.log('AUTH-08c1 PASS: production private runtime, Redis ACL, PostgreSQL ownership, admission, device revocation and logout-all.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-08c1 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 await stopRestricted();
 for(const c of [redis,anonymous])if(c?.isOpen)c.destroy();
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch{process.exitCode=1;}
 await pool.end();
}})();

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
const origin='http://127.0.0.1:3000';
const {assertRuntimeDatabase}=require('./apps/api/dist/auth-runtime-db.cjs');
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
 await assertRuntimeDatabase(pool);
 assert.equal(mode.config.databaseMode,'runtime');
 assert.equal(mode.config.databaseRole,'collection_api_runtime');
 for(const k of ['PRIVATE_POSTGRES_PASSWORD','PRIVATE_OPERATOR_DB_PASSWORD','POSTGRES_PASSWORD','PGPASSWORD','SNAPSHOT_MAINTENANCE_DB_PASSWORD'])assert.ok(!(k in process.env),'unexpected privileged credential');
 assert.throws(()=>readAuthMode({...process.env,PRIVATE_POSTGRES_PASSWORD:''}),/privileged_database_secret/);
 assert.throws(()=>readAuthMode({...process.env,DATABASE_URL:process.env.DATABASE_URL.replace('collection_api_runtime','smart_collection')}),/invalid_private_database_configuration/);
 await assert.rejects(pool.query('DELETE FROM auth_users WHERE false'),e=>e.code==='42501');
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
 // Real signed JWT and restricted PostgreSQL role in the compiled Nest service.
 require('reflect-metadata');
 const {Module}=require('@nestjs/common'),{NestFactory}=require('@nestjs/core');
 const {SourceRuntime}=require('./apps/api/dist/source-runtime.js');
 const {DbService}=require('./apps/api/dist/db.service.js');
 const {AuthRuntime}=require('./apps/api/dist/auth-runtime.js');
 const {AppModule}=require('./apps/api/dist/app.module.js');
 const {createAccessTokenService}=require('./apps/api/dist/auth-access-token.cjs');
 assert.ok(Reflect.getMetadata('providers',AppModule).includes(SourceRuntime));
 const tokens=createAccessTokenService({pool,limiter:{check:async()=>({allowed:false})},issuer:PRIVATE_ISSUER,audience:PRIVATE_AUDIENCE,activeKid:PRIVATE_KID,privateKey:mode.privateKey,publicKeys:{[PRIVATE_KID]:mode.publicKey}});
 const facade={mode,httpEnabled:true,verifier:()=>tokens.verifyDetailed};
 class SourceFixtureModule{}
 Module({providers:[SourceRuntime,{provide:DbService,useValue:{pool}},{provide:AuthRuntime,useValue:facade}]})(SourceFixtureModule);
 const context=await NestFactory.createApplicationContext(SourceFixtureModule,{logger:false,abortOnError:false});
 try{
  const source=context.get(SourceRuntime);
  const blocked={accessToken:y.accessToken,bookmarkId:row.data.id,operation:'INITIAL_CAPTURE'};
  assert.equal((await source.plan(blocked)).status,'BLOCKED_TARGET');
  const web=await status(await req('bookmarks',{url:'https://example.org/'+prefix},x.accessToken),201);
  const input={...blocked,bookmarkId:web.data.id};
  const plan=await source.plan(input);
  assert.equal(plan.platform,'WEB');assert.equal(plan.articleCaptureConfigured,false);assert.equal(plan.networkEnabled,false);
  assert.equal(plan.status,'CONSENT_AND_ADAPTER_REQUIRED');
  await assert.rejects(source.plan({...input,accessToken:z.accessToken}),{message:'source_runtime_rejected'});
  await assert.rejects(source.plan({...input,accessToken:'invalid'}),{message:'source_runtime_rejected'});
  await assert.rejects(source.captureArticle({...input,consent:'INITIAL_CAPTURE_PERMISSION'}),{message:'source_runtime_unavailable'});
  const {randomUUID}=require('node:crypto');
  const intent={...input,requestId:randomUUID(),consent:'INITIAL_CAPTURE_PERMISSION'};
  await assert.rejects(source.enqueueArticle({...intent,bookmarkId:row.data.id}),{message:'source_queue_rejected'});
  await assert.rejects(source.enqueueArticle({...intent,accessToken:z.accessToken}),{message:'source_queue_rejected'});
  await assert.rejects(source.enqueueArticle({...intent,consent:'EXPLICIT_REFRESH_PERMISSION'}),{message:'source_queue_rejected'});
  await assert.rejects(source.enqueueArticle({...intent,url:'https://attacker.example.org'}),{message:'source_queue_rejected'});
  const job=await source.enqueueArticle(intent);
  assert.equal(job.status,'AWAITING_POLICY');assert.equal(job.created,true);assert.equal(job.networkEnabled,false);
  assert.ok(Date.parse(job.expiresAt)>Date.now()&&Date.parse(job.expiresAt)<=Date.now()+300000);
  assert.deepEqual(Object.keys(job).sort(),['created','expiresAt','jobId','networkEnabled','status']);
  assert.deepEqual(await source.enqueueArticle(intent),{...job,created:false});
  await assert.rejects(source.enqueueArticle({...intent,accessToken:x.accessToken}),{message:'source_queue_rejected'});
  await assert.rejects(source.enqueueArticle({...intent,operation:'REFRESH_SOURCE',consent:'EXPLICIT_REFRESH_PERMISSION'}),{message:'source_queue_rejected'});
  await assert.rejects(pool.query('SELECT * FROM public.source_capture_jobs'),e=>e.code==='42501');
  await assert.rejects(pool.query("UPDATE public.source_capture_jobs SET expires_at=clock_timestamp() WHERE false"),e=>e.code==='42501');
  await assert.rejects(pool.query('DELETE FROM public.source_capture_jobs WHERE false'),e=>e.code==='42501');
  // Fill the per-owner bound using different request IDs, without activating work.
  for(let i=1;i<16;i++)assert.equal((await source.enqueueArticle({...intent,requestId:randomUUID()})).created,true);
  await assert.rejects(source.enqueueArticle({...intent,requestId:randomUUID()}),{message:'source_queue_unavailable'});
  assert.deepEqual(await source.enqueueArticle(intent),{...job,created:false});
  facade.httpEnabled=false;await assert.rejects(source.plan(input),{message:'source_runtime_unavailable'});facade.httpEnabled=true;
  facade.httpEnabled=false;await assert.rejects(source.enqueueArticle(intent),{message:'source_runtime_unavailable'});facade.httpEnabled=true;
  // Source plan is not a public HTTP endpoint.
  await status(await req('sources',undefined,x.accessToken),404);
  const devices=await status(await req('auth/sessions',undefined,x.accessToken),200);assert.equal(devices.items.length,2);
  await status(await req('auth/sessions/revoke',{familyId:y.refreshFamilyId},x.accessToken),200);
  await assert.rejects(source.plan(input),{message:'source_runtime_rejected'});
  await assert.rejects(source.enqueueArticle(intent),{message:'source_queue_rejected'});
  console.log('SOURCE-04b2a PASS: durable inert intent, bounded quota, idempotent replay, session binding and denied table access.');
 }finally{await context.close();}
 console.log('SOURCE-04b1 PASS: compiled Nest provider, signed JWT, live bookmark ACL, disabled capture and revocation.');

 await status(await req('me',undefined,y.accessToken),401);
 await status(await req('auth/logout-all',{},x.accessToken),200);
 await status(await req('me',undefined,x.accessToken),401);
 await status(await req('me',undefined,z.accessToken),200);
 console.log('AUTH-08c1 PASS: production private runtime, Redis ACL, PostgreSQL ownership, admission, device revocation and logout-all.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-08c1 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 for(const c of [redis,anonymous])if(c?.isOpen)c.destroy();
 // The disposable Compose orchestrator cleans these exact IDs as administrator.
 require('node:fs').writeFileSync('/tmp/collection-private-ci-ids',ids.join(','),{mode:0o600});
 await pool.end();
}})();

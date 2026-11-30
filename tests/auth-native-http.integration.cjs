'use strict';
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='http_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47';
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const env={...process.env,NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PREVIEW_HTTP:'true',AUTH_PREVIEW_REDIS_URL:'redis://redis:6379',AUTH_PREVIEW_RATE_SECRET_B64:randomBytes(32).toString('base64'),PORT:'3102'};
const demo=env.DEMO_BEARER_TOKEN;delete env.DEMO_BEARER_TOKEN;
let child,logs='';
const origin='http://127.0.0.1:3102';
async function account(label,approved=true){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);
 if(approved)await approveAccount(pool,a.userId);
 return a;
}
async function req(path,body,token,headers={}){
 return fetch(origin+'/api/v1/'+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
}
async function rejected(response,status){
 assert.equal(response.status,status);
 assert.equal(response.headers.get('cache-control'),'no-store');
 return response.json();
}
async function login(a){
 const res=await req('auth/login',{email:a.email,password,deviceLabel:'CI device'});
 assert.equal(res.status,200);
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.equal(res.headers.get('set-cookie'),null);
 const pair=await res.json();assert.equal(pair.userId,a.userId);assert.match(pair.refreshToken,/^[A-Za-z0-9_-]{43}$/);assert.equal(typeof pair.accessToken,'string');return pair;
}
async function main(){
 const {readAuthMode}=require('./apps/api/dist/auth-mode.js');
 assert.equal(readAuthMode(env).http,true);
 for(const bad of [{NODE_ENV:'production'},{ALLOW_DEMO_AUTH:'true'},{DEMO_BEARER_TOKEN:'not-allowed'},{AUTH_PREVIEW_RATE_SECRET_B64:'bad'},{AUTH_PREVIEW_REDIS_URL:''},{AUTH_PREVIEW_HTTP:'1'}])assert.throws(()=>readAuthMode({...env,...bad}));
 const unavailable=spawnSync(process.execPath,['apps/api/dist/main.js'],{env:{...env,AUTH_PREVIEW_REDIS_URL:'redis://127.0.0.1:1'},encoding:'utf8',timeout:15000});assert.equal(unavailable.status,1);
 const a=await account('alice'),b=await account('bob'),pending=await account('pending',false),limited=await account('limited');
 child=spawn(process.execPath,['apps/api/dist/main.js'],{env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-4000);});
 let ready=false;
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await fetch(origin+'/health',{signal:AbortSignal.timeout(500)})).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
 assert.ok(ready,'HTTP preview failed startup: '+logs);
 const body={email:a.email,password};
 await rejected(await req('auth/login',{...body,userId:b.userId}),400);
 await rejected(await req('auth/login',{...body,clientIp:'192.0.2.1'}),400);
 await rejected(await req('auth/login',body,undefined,{Origin:'https://example.test'}),403);
 await rejected(await req('auth/login',body,undefined,{Cookie:'session=fixture'}),403);
 await rejected(await req('auth/login',body,undefined,{'Content-Type':'text/plain'}),415);
 const wrong=await rejected(await req('auth/login',{email:a.email,password:'wrong password long enough'}),401);
 const unknown=await rejected(await req('auth/login',{email:prefix+'@example.test',password}),401);
 const notApproved=await rejected(await req('auth/login',{email:pending.email,password}),401);
 assert.deepEqual(wrong,unknown);assert.deepEqual(wrong,notApproved);
 await rejected(await req('me'),401);
 await rejected(await req('me',undefined,demo??'invalid-demo'),401);
 const x=await login(a),y=await login(a),z=await login(b);
 const me=await req('me',undefined,x.accessToken);assert.equal(me.status,200);assert.equal(me.headers.get('cache-control'),'no-store');
 assert.deepEqual((await me.json()).data,{userId:a.userId,username:prefix+'_alice',email:a.email,providers:['EMAIL']});
 const saved=await req('bookmarks',{url:'https://example.test/'+prefix},x.accessToken);assert.equal(saved.status,201);
 assert.deepEqual((await (await req('bookmarks',undefined,z.accessToken)).json()).data,[]);
 const refresh=await req('auth/refresh',{refreshToken:x.refreshToken});assert.equal(refresh.status,200);assert.equal(refresh.headers.get('cache-control'),'no-store');
 const next=await refresh.json();assert.equal(next.userId,a.userId);assert.equal(next.refreshFamilyId,x.refreshFamilyId);assert.notEqual(next.refreshToken,x.refreshToken);
 await rejected(await req('me',undefined,x.accessToken),401);
 assert.equal((await req('me',undefined,next.accessToken)).status,200);
 await rejected(await req('auth/refresh',{refreshToken:x.refreshToken}),401);
 await rejected(await req('me',undefined,next.accessToken),401);
 const extra=await login(a);
 assert.equal((await req('auth/logout',{},y.accessToken)).status,200);
 await rejected(await req('me',undefined,y.accessToken),401);
 assert.equal((await req('me',undefined,extra.accessToken)).status,200);
 const other=await login(a);
 assert.equal((await req('auth/logout-all',{},extra.accessToken)).status,200);
 await rejected(await req('me',undefined,other.accessToken),401);
 await rejected(await req('me',undefined,extra.accessToken),401);
 assert.equal((await req('me',undefined,z.accessToken)).status,200);
 // Real Redis subject limit; forwarded IP changes cannot bypass it.
 for(let i=0;i<10;i++)await rejected(await req('auth/login',{email:limited.email,password:'wrong password long enough'},undefined,{'X-Forwarded-For':'192.0.2.'+(i+1)}),401);
 await rejected(await req('auth/login',{email:limited.email,password}),401);
 assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE user_id=$1',[limited.userId])).rowCount,0);
 // The same routes are hidden in the original demo instance.
 const hidden=await fetch('http://127.0.0.1:3000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(hidden.status,404);
 console.log('AUTH-06a1 PASS: native Email login, real Redis limits, refresh replay, logout, profile ACL, no-store, transport restrictions, demo isolation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-06a1 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await ended;clearTimeout(timer);}
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();

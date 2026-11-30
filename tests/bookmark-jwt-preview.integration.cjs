'use strict';
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {Pool}=require('pg');
const {createAccessTokenService}=require('./apps/api/dist/auth-access-token.cjs');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const {readAuthMode,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID}=require('./apps/api/dist/auth-mode.js');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='acl_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const env={...process.env,NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(keys.privateKey).toString('base64'),PORT:'3101'};
const demo=env.DEMO_BEARER_TOKEN;delete env.DEMO_BEARER_TOKEN;
const tokens=createAccessTokenService({pool,limiter:{check:async()=>({allowed:true})},issuer:PREVIEW_ISSUER,audience:PREVIEW_AUDIENCE,activeKid:PREVIEW_KID,privateKey:keys.privateKey,publicKeys:{[PREVIEW_KID]:keys.publicKey}});
let child,logs='';
async function user(label){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);
 return tokens.login({email:a.email,password,clientIp});
}
const base='http://127.0.0.1:3101';
async function request(token,body,query=''){
 return fetch(base+'/api/v1/bookmarks'+query,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(8000)});
}
async function main(){
 assert.equal(readAuthMode(env).kind,'jwt-preview');
 for(const invalid of [{NODE_ENV:'production'},{NODE_ENV:'development'},{ALLOW_DEMO_AUTH:'true'},{DEMO_BEARER_TOKEN:'a'.repeat(24)},{AUTH_PREVIEW_PRIVATE_KEY_B64:''},{AUTH_MODE:'unknown'}])assert.throws(()=>readAuthMode({...env,...invalid}));
 const failed=spawnSync(process.execPath,['apps/api/dist/main.js'],{env:{...env,NODE_ENV:'production'},encoding:'utf8',timeout:10000});assert.equal(failed.status,1);
 const a=await user('alice'),b=await user('bob');
 child=spawn(process.execPath,['apps/api/dist/main.js'],{env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-6000);});
 let ready=false;for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{const h=await fetch(base+'/health',{signal:AbortSignal.timeout(500)});if(h.ok){assert.equal((await h.json()).mode,'jwt-preview');ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
 assert.ok(ready,'preview failed startup: '+logs);
 assert.equal((await request()).status,401);
 assert.equal((await request(demo??'ci-fake-demo-token-12345')).status,401);
 assert.equal((await request(a.accessToken.slice(0,-10)+'invalidsig')).status,401);
 assert.equal((await request(a.accessToken)).status,200);
 assert.deepEqual((await (await request(a.accessToken)).json()).data,[]);
 const url='https://example.test/'+prefix;
 assert.equal((await request(a.accessToken,{url,owner_id:b.userId})).status,400);
 assert.equal((await request(a.accessToken,{url,userId:b.userId})).status,400);
 const body={url,clientRequestId:'same-id'};
 const first=await request(a.accessToken,body),second=await request(b.accessToken,body);
 assert.equal(first.status,201);assert.equal(second.status,201);
 const x=await first.json(),y=await second.json();assert.notEqual(x.data.id,y.data.id);
 assert.equal(x.alreadySaved,false);assert.equal(y.alreadySaved,false);
 const repeat=await request(a.accessToken,body);assert.equal(repeat.status,201);assert.equal((await repeat.json()).data.id,x.data.id);
 const aList=await (await request(a.accessToken,undefined,'?owner_id='+b.userId)).json();
 assert.deepEqual(aList.data.map(x=>x.id),[x.data.id]);
 assert.deepEqual((await (await request(b.accessToken)).json()).data.map(x=>x.id),[y.data.id]);
 await suspendAccount(pool,a.userId);
 assert.equal((await request(a.accessToken)).status,401);assert.equal((await request(a.accessToken,{url:url+'/blocked'})).status,401);
 assert.equal((await request(b.accessToken)).status,200);
 const rows=await pool.query('SELECT owner_id,id FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);
 assert.equal(rows.rowCount,2);assert.ok(rows.rows.some(v=>v.owner_id===a.userId&&v.id===x.data.id));assert.ok(rows.rows.some(v=>v.owner_id===b.userId&&v.id===y.data.id));
 console.log('AUTH-05b PASS: test-only startup, JWT guard, no demo fallback, owner isolation, idempotency, spoofing and suspension.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-05b FAIL:',e.name,e.message);process.exitCode=1;}finally{
 if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await ended;clearTimeout(timer);}
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();

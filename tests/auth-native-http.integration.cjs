'use strict';
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,randomUUID,generateKeyPairSync}=require('node:crypto');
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
 const devices=async(token,query='')=>{const response=await req('auth/sessions'+query,undefined,token);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');return response.json();};
 await rejected(await req('auth/sessions'),401);
 await rejected(await req('auth/sessions?limit=0',undefined,x.accessToken),400);
 await rejected(await req('auth/sessions?limit=101',undefined,x.accessToken),400);
 await rejected(await req('auth/sessions?limit=1&limit=2',undefined,x.accessToken),400);
 await rejected(await req('auth/sessions?after=invalid',undefined,x.accessToken),400);
 await rejected(await req('auth/sessions?userId='+b.userId,undefined,x.accessToken),400);
 await rejected(await req('auth/sessions',undefined,x.accessToken,{Origin:'https://example.test'}),403);
 const initial=await devices(x.accessToken);
 assert.equal(initial.items.length,2);assert.equal(initial.nextCursor,null);
 assert.deepEqual(new Set(initial.items.map(i=>i.familyId)),new Set([x.refreshFamilyId,y.refreshFamilyId]));
 assert.equal(initial.items.filter(i=>i.current).length,1);
 assert.equal(initial.items.find(i=>i.current).familyId,x.refreshFamilyId);
 for(const i of initial.items){
  assert.deepEqual(Object.keys(i).sort(),['createdAt','current','deviceLabel','expiresAt','familyId','lastRefreshAt']);
  assert.equal(i.deviceLabel,'CI device');
 }
 const page=await devices(x.accessToken,'?limit=1');
 assert.equal(page.items.length,1);assert.equal(page.nextCursor,page.items[0].familyId);
 const rest=await devices(x.accessToken,'?limit=1&after='+page.nextCursor);
 assert.equal(rest.items.length,1);assert.equal(rest.nextCursor,null);assert.notEqual(rest.items[0].familyId,page.items[0].familyId);
 assert.deepEqual((await devices(z.accessToken)).items.map(i=>i.familyId),[z.refreshFamilyId]);
 const revoke=(familyId,token=x.accessToken)=>req('auth/sessions/revoke',{familyId},token);
 await rejected(await revoke(x.refreshFamilyId),401);
 await rejected(await revoke('invalid'),400);
 await rejected(await req('auth/sessions/revoke',{familyId:y.refreshFamilyId,userId:b.userId},x.accessToken),400);
 const foreign=await revoke(z.refreshFamilyId),unknownDevice=await revoke(randomUUID());
 assert.equal(foreign.status,200);assert.equal(unknownDevice.status,200);assert.deepEqual(await foreign.json(),await unknownDevice.json());
 assert.equal((await devices(z.accessToken)).items.length,1);
 const me=await req('me',undefined,x.accessToken);assert.equal(me.status,200);assert.equal(me.headers.get('cache-control'),'no-store');
 assert.deepEqual((await me.json()).data,{userId:a.userId,username:prefix+'_alice',email:a.email,providers:['EMAIL']});
 const saved=await req('bookmarks',{url:'https://example.test/'+prefix},x.accessToken);assert.equal(saved.status,201);
 assert.deepEqual((await (await req('bookmarks',undefined,z.accessToken)).json()).data,[]);
 const refresh=await req('auth/refresh',{refreshToken:x.refreshToken});assert.equal(refresh.status,200);assert.equal(refresh.headers.get('cache-control'),'no-store');
 const next=await refresh.json();assert.equal(next.userId,a.userId);assert.equal(next.refreshFamilyId,x.refreshFamilyId);assert.notEqual(next.refreshToken,x.refreshToken);
 await rejected(await req('me',undefined,x.accessToken),401);
 assert.equal((await req('me',undefined,next.accessToken)).status,200);
 const rotatedDevices=await devices(next.accessToken);assert.equal(rotatedDevices.items.length,2);assert.equal(rotatedDevices.items.find(i=>i.current).familyId,x.refreshFamilyId);
 await rejected(await req('auth/refresh',{refreshToken:x.refreshToken}),401);
 await rejected(await req('me',undefined,next.accessToken),401);
 const extra=await login(a);
 assert.equal((await req('auth/logout',{},y.accessToken)).status,200);
 await rejected(await req('me',undefined,y.accessToken),401);
 assert.equal((await req('me',undefined,extra.accessToken)).status,200);
 const remote=await login(a);
 const remoteNext=await req('auth/refresh',{refreshToken:remote.refreshToken});assert.equal(remoteNext.status,200);
 const remotePair=await remoteNext.json();assert.equal(remotePair.refreshFamilyId,remote.refreshFamilyId);
 const revokeResult=await revoke(remote.refreshFamilyId,extra.accessToken);assert.equal(revokeResult.status,200);assert.deepEqual(await revokeResult.json(),{accepted:true});
 assert.equal((await revoke(remote.refreshFamilyId,extra.accessToken)).status,200);
 await rejected(await req('me',undefined,remotePair.accessToken),401);
 await rejected(await req('auth/refresh',{refreshToken:remotePair.refreshToken}),401);
 assert.deepEqual((await devices(extra.accessToken)).items.map(i=>i.familyId),[extra.refreshFamilyId]);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='DEVICE_REVOKED' AND target_family_id=$2",[a.userId,remote.refreshFamilyId])).rowCount,1);
 const other=await login(a);
 assert.equal((await req('auth/logout-all',{},extra.accessToken)).status,200);
 await rejected(await req('me',undefined,other.accessToken),401);
 await rejected(await req('me',undefined,extra.accessToken),401);
 assert.equal((await req('me',undefined,z.accessToken)).status,200);
 // Authenticated password change: dedicated fixtures avoid consuming login budgets above.
 const pwAccount=await account('change'),pwOther=await account('change_other'),pw1=await login(pwAccount),pw2=await login(pwAccount),pwZ=await login(pwOther);
 for(const p of [pw1,pw2,pwZ])assert.equal((await req('me',undefined,p.accessToken)).status,200);
 const replacement='lantern meadow copper orbit 82';
 const changeBody={currentPassword:password,newPassword:replacement};
 const change=(body=changeBody,token=pw1.accessToken)=>req('auth/password/change',body,token);
 await rejected(await req('auth/password/change',changeBody),401);
 await rejected(await change({...changeBody,userId:pwOther.userId}),400);
 await rejected(await req('auth/password/change',changeBody,pw1.accessToken,{Origin:'https://example.test'}),403);
 await rejected(await change({...changeBody,currentPassword:'wrong password long enough'}),401);
 await rejected(await change({...changeBody,newPassword:'password password'}),401);
 await rejected(await change({...changeBody,newPassword:password}),401);
 assert.equal((await req('me',undefined,pw2.accessToken)).status,200);
 const changed=await change();assert.equal(changed.status,200);assert.equal(changed.headers.get('cache-control'),'no-store');assert.deepEqual(await changed.json(),{accepted:true,requiresLogin:true});
 for(const p of [pw1,pw2]){
  await rejected(await req('me',undefined,p.accessToken),401);
  await rejected(await req('auth/refresh',{refreshToken:p.refreshToken}),401);
 }
 await rejected(await change(),401);
 await rejected(await req('auth/login',{email:pwAccount.email,password}),401);
 const newLogin=await req('auth/login',{email:pwAccount.email,password:replacement});assert.equal(newLogin.status,200);assert.equal((await newLogin.json()).userId,pwAccount.userId);
 assert.equal((await req('me',undefined,pwZ.accessToken)).status,200);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='PASSWORD_CHANGED' AND actor_family_id=$2",[pwAccount.userId,pw1.refreshFamilyId])).rowCount,1);
 const hiddenChange=await fetch('http://127.0.0.1:3000/api/v1/auth/password/change',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(changeBody)});assert.equal(hiddenChange.status,404);
 // Real Redis subject limit; forwarded IP changes cannot bypass it.
 for(let i=0;i<10;i++)await rejected(await req('auth/login',{email:limited.email,password:'wrong password long enough'},undefined,{'X-Forwarded-For':'192.0.2.'+(i+1)}),401);
 await rejected(await req('auth/login',{email:limited.email,password}),401);
 assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE user_id=$1',[limited.userId])).rowCount,0);
 // The same routes are hidden in the original demo instance.
 const hidden=await fetch('http://127.0.0.1:3000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(hidden.status,404);
 console.log('AUTH-06a1/06a4a PASS: native login and device list/revoke, owner isolation, pagination, rotation, replay, logout and transport restrictions.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-06a1/06a4a FAIL:',e.name,e.message);process.exitCode=1;}finally{
 if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await ended;clearTimeout(timer);}
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();

'use strict';
// CI-only: actual native client and Web BFF, same real API, DB and Redis.
require('reflect-metadata');
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {createServer}=require('node:https');
const {request}=require('node:http');
const {readFileSync}=require('node:fs');
const {pathToFileURL}=require('node:url');
const {join}=require('node:path');
const {Pool}=require('pg');
const {NestFactory}=require('@nestjs/core');
const {AppModule}=require('./apps/api/dist/app.module.js');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const root=process.env.AUTH_CROSS_PLATFORM_DIR;
assert.ok(root);
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const prefix='cross_'+randomBytes(6).toString('hex'),ids=[],password='violet comet orchard 47',replacement='lantern meadow copper orbit 82';
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const opaque=()=>randomBytes(32).toString('base64url');
const publicOrigin='https://web.example.test';
let app,proxy;
function store(){
 let raw=null;
 return {read:async()=>raw,write:async value=>{raw=value;},clear:async()=>{raw=null;}};
}
async function account(label){
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email:prefix+'_'+label+'@example.test',password});ids.push(a.userId);
 const proof=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,proof.token,password);await approveAccount(pool,a.userId);return a;
}
function headers(session={}){
 return new Headers({'x-smart-collection-web':'1',origin:publicOrigin,'content-type':'application/json',...session});
}
async function main(){
 Object.assign(process.env,{NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PREVIEW_HTTP:'true',AUTH_PREVIEW_REDIS_URL:'redis://redis:6379',AUTH_PREVIEW_RATE_SECRET_B64:opaqueBase64()});delete process.env.DEMO_BEARER_TOKEN;
 const {createAuthClient,createSessionManager}=await import(pathToFileURL(join(root,'apps/mobile/src/auth-client.ts')).href);
 const {createWebAuthService}=await import(pathToFileURL(join(root,'apps/web/server/lib/web-auth-service.mjs')).href);
 const a=await account('alice'),b=await account('bob');
 app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});app.setGlobalPrefix('api/v1',{exclude:['health']});await app.listen(0,'127.0.0.1');
 const port=app.getHttpServer().address().port;
 proxy=createServer({key:readFileSync(join(root,'key.pem')),cert:readFileSync(join(root,'cert.pem'))},(req,res)=>{
  const u=request({host:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
  u.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(u);
 });
 await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve);});
 const apiOrigin='https://127.0.0.1:'+proxy.address().port;
 const native=createAuthClient(apiOrigin),web=createWebAuthService({publicOrigin,apiOrigin}),sa=store(),sb=store(),ma=createSessionManager(native,sa),mb=createSessionManager(native,sb);
 const loginWeb=async(account,secret=password)=>{
  const r=await web.login(headers(),{email:account.email,password:secret});assert.equal(r.status,200);
  assert.equal(r.body.profile.userId,account.userId);assert.deepEqual(r.body.profile.providers,['EMAIL']);
  assert.deepEqual(Object.keys(r.body).sort(),['csrfToken','profile']);
  return {cookie:r.headers['Set-Cookie'].split(';')[0],'x-csrf-token':r.body.csrfToken};
 };
 const av=await ma.signIn(a.email,password,'Android fixture'),bv=await mb.signIn(b.email,password,'iOS fixture');
 assert.equal(av.userId,a.userId);assert.equal(bv.userId,b.userId);
 const ah=await loginWeb(a),bh=await loginWeb(b);
 const aRow={id:opaque(),originalUrl:'https://example.test/'+prefix+'/native?utm_source=mobile',canonicalUrl:'https://example.test/'+prefix+'/native'};
 const uploaded=await ma.accountUpload(av,async()=>aRow,async result=>assert.equal(result.ok,true));
 assert.equal(uploaded.result.ok,true);
 const wa=await web.listBookmarks(headers(ah),{});assert.equal(wa.status,200);assert.equal(wa.body.data.length,1);assert.equal(wa.body.data[0].id,uploaded.result.remoteId);
 const wUrl='https://example.test/'+prefix+'/web';
 const created=await web.createBookmark(headers(ah),{url:wUrl,clientRequestId:opaque(),intent:'Web fixture'});assert.equal(created.status,200);
 const downloaded=await ma.accountDownload(av,async(origin,session,rows)=>{assert.equal(origin,apiOrigin);assert.equal(session.userId,a.userId);return rows.map(row=>row.id);});
 assert.equal(downloaded.result.ok,true);assert.deepEqual(new Set(downloaded.merged),new Set([uploaded.result.remoteId,created.body.data.id]));
 assert.deepEqual((await web.listBookmarks(headers(bh),{})).body.data,[]);
 const foreign=await mb.accountDownload(bv,async(_origin,_session,rows)=>rows.length);assert.equal(foreign.merged,0);
 assert.equal((await web.listBookmarks(headers({...bh,'x-csrf-token':ah['x-csrf-token']}),{})).status,403);
 const devices=await web.listDevices(headers(ah),{});assert.equal(devices.status,200);assert.equal(devices.body.items.length,2);
 const mobile=devices.body.items.find(v=>v.deviceLabel==='Android fixture'),browser=devices.body.items.find(v=>v.current);
 assert.ok(mobile&&!mobile.current&&browser&&browser.deviceLabel==='Web browser');
 assert.equal((await web.revokeDevice(headers(ah),{familyId:mobile.familyId})).status,200);
 const denied=await ma.accountDownload(av,async()=>assert.fail('revoked mobile must not merge'));
 assert.deepEqual(denied.result,{ok:false,error:'UNAUTHORIZED'});assert.equal(await sa.read(),null);assert.equal(ma.snapshot(),null);
 assert.equal((await web.session(headers(ah))).status,200);
 const anew=await ma.signIn(a.email,password,'Android fixture');
 const stored=JSON.parse(await sa.read()).pair;
 // Use the native client to revoke the other family (Web); preserve native and Bob.
 await native.revokeDevice(stored,browser.familyId);
 assert.equal((await web.session(headers(ah))).status,401);
 assert.equal((await ma.restore()).userId,a.userId);
 assert.equal((await mb.restore()).userId,b.userId);
 const ah2=await loginWeb(a);
 const changed=await web.changePassword(headers(ah2),{currentPassword:password,newPassword:replacement});
 assert.deepEqual(changed.body,{signedOut:true,remoteConfirmed:true,requiresLogin:true});
 const revoked=await ma.accountDownload(anew,async()=>assert.fail('old credentials must not merge'));
 assert.deepEqual(revoked.result,{ok:false,error:'UNAUTHORIZED'});assert.equal(await sa.read(),null);
 assert.equal((await web.session(headers(ah2))).status,401);
 await assert.rejects(ma.signIn(a.email,password),/invalid/);
 const fresh=await ma.signIn(a.email,replacement,'Android fixture');
 const freshWeb=await loginWeb(a,replacement);
 const persisted=await web.listBookmarks(headers(freshWeb),{});assert.deepEqual(new Set(persisted.body.data.map(v=>v.id)),new Set(downloaded.merged));
 const all=await web.logoutAll(headers(freshWeb),{});assert.deepEqual(all.body,{signedOut:true,remoteConfirmed:true,requiresLogin:true});
 assert.equal((await ma.accountDownload(fresh,async()=>assert.fail())).result.error,'UNAUTHORIZED');
 assert.equal(await sa.read(),null);assert.equal((await web.session(headers(freshWeb))).status,401);
 assert.equal((await web.session(headers(bh))).status,200);assert.equal((await mb.restore()).userId,b.userId);
 assert.deepEqual((await web.listBookmarks(headers(bh),{})).body.data,[]);
 console.log('AUTH-07g3 PASS: real native client and Web BFF, same TLS API/PostgreSQL/Redis, bidirectional bookmarks, owner isolation, device revocation, password change and logout-all.');
}
function opaqueBase64(){return randomBytes(32).toString('base64');}
(async()=>{try{await main();}catch(e){console.error('AUTH-07g3 FAIL:',e.name,e.message,e.stack?.split('\n').filter(x=>x.includes('[stdin]')).slice(0,3).join('\n'));process.exitCode=1;}finally{
 if(proxy){proxy.closeAllConnections();await new Promise(r=>proxy.close(r));}
 if(app)await app.close();
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}
 await pool.end();
}})();

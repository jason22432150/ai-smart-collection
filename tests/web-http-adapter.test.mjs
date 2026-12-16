import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {browserHeaders,readWebJson,createWebHttpAdapter} from '../apps/web/server/lib/web-http-adapter.mjs';
function req(method,body='',headers=[]){
 const stream=Readable.from([Buffer.from(body)]);stream.method=method;stream.rawHeaders=['Content-Type','application/json',...headers];return stream;
}
test('disabled Web preview fails closed and does not instantiate service',async()=>{
 const dispatch=createWebHttpAdapter({env:{},makeService:()=>assert.fail()});
 const result=await dispatch(req('POST','{}'),'login');
 assert.equal(result.status,404);assert.equal(result.headers['Cache-Control'],'no-store');
});
test('adapter rejects duplicate security headers and oversized or invalid bodies',async()=>{
 assert.throws(()=>browserHeaders(['Cookie','a=1','cookie','a=2']),e=>e.status===400);
 const headers=new Headers({'content-type':'application/json'});
 assert.deepEqual(await readWebJson(req('POST','{"x":1}'),headers),{x:1});
 for(const body of ['{','x'.repeat(4097)])await assert.rejects(readWebJson(req('POST',body),headers),e=>e.status===400);
 await assert.rejects(readWebJson(req('POST','{}'),new Headers({'content-type':'text/plain'})),e=>e.status===403);
});
test('adapter allows only fixed action and exact method, reuses one server service',async()=>{
 let created=0,calls=0;
 const dispatch=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>{
  created++;return {login:async(h,b)=>{calls++;assert.deepEqual(b,{email:'a@example.test'});return {status:200};},session:async()=>({status:200})};
 }});
 assert.equal((await dispatch(req('GET'),'login')).status,405);
 assert.equal((await dispatch(req('POST','{}'),'arbitrary')).status,405);
 assert.equal((await dispatch(req('POST','{"email":"a@example.test"}'),'login')).status,200);
 assert.equal((await dispatch(req('GET'),'session')).status,200);
 assert.equal(created,1);assert.equal(calls,1);
});

test('all four enrollment routes are hidden by default and POST-only when enabled',async()=>{
 const disabled=createWebHttpAdapter({env:{},makeService:()=>assert.fail()});
 const actions=['inviteRequest','inviteActivate','forgotPassword','resetPassword'];
 const enabled=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>Object.fromEntries(actions.map(action=>[action,async()=>({status:202})]))});
 for(const action of actions){
  assert.equal((await disabled(req('POST','{}'),action)).status,404);
  assert.equal((await enabled(req('GET'),action)).status,405);
  assert.equal((await enabled(req('POST','{}'),action)).status,202);
 }
});

test('Google routes require independent opt-in and exact method',async()=>{
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 for(const action of ['googleBegin','googleCallback','googleFinish'])assert.equal((await off(req('POST','{}'),action)).status,404);
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'},makeService:()=>({googleCallback:async(h,u)=>({status:303,url:u}),googleBegin:async()=>({status:200}),googleFinish:async()=>({status:200})})});
 const callback=req('GET');callback.url='/api/web/google/callback?state=fixture';
 assert.equal((await on(callback,'googleCallback')).url,callback.url);
 assert.equal((await on(req('POST','{}'),'googleCallback')).status,405);
 assert.equal((await on(req('POST','{}'),'googleBegin')).status,200);
 assert.equal((await on(req('POST','{}'),'googleFinish')).status,200);
});

test('bookmark routes are disabled by default and require POST',async()=>{
 const off=createWebHttpAdapter({env:{},makeService:()=>assert.fail()});
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>({listBookmarks:async()=>({status:200}),createBookmark:async()=>({status:200})})});
 for(const action of ['listBookmarks','createBookmark']){
  assert.equal((await off(req('POST','{}'),action)).status,404);
  assert.equal((await on(req('GET'),action)).status,405);
  assert.equal((await on(req('POST','{}'),action)).status,200);
 }
});

test('account security routes are POST-only and disabled by default',async()=>{
 const off=createWebHttpAdapter({env:{},makeService:()=>assert.fail()});
 const actions=['listDevices','revokeDevice','logoutAll','changePassword'];
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>Object.fromEntries(actions.map(action=>[action,async()=>({status:200})]))});
 for(const action of actions){
  assert.equal((await off(req('POST','{}'),action)).status,404);
  assert.equal((await on(req('GET'),action)).status,405);
  assert.equal((await on(req('POST','{}'),action)).status,200);
 }
});

test('Web Google unlink requires both preview flags and POST',async()=>{
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 assert.equal((await off(req('POST','{}'),'unlinkGoogle')).status,404);
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'},makeService:()=>({unlinkGoogle:async()=>({status:200})})});
 assert.equal((await on(req('GET'),'unlinkGoogle')).status,405);
 assert.equal((await on(req('POST','{}'),'unlinkGoogle')).status,200);
});

test('Google link routes require both preview flags and exact methods',async()=>{
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 for(const action of ['linkGoogleBegin','linkGoogleCallback','linkGoogleFinish'])assert.equal((await off(req('POST','{}'),action)).status,404);
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'},makeService:()=>({linkGoogleBegin:async()=>({status:200}),linkGoogleCallback:async(h,u)=>({status:303,url:u}),linkGoogleFinish:async()=>({status:200})})});
 const callback=req('GET');callback.url='/api/web/security/link-google/callback?state=fixture';
 assert.equal((await on(callback,'linkGoogleCallback')).url,callback.url);
 assert.equal((await on(req('POST','{}'),'linkGoogleCallback')).status,405);
 assert.equal((await on(req('POST','{}'),'linkGoogleBegin')).status,200);
 assert.equal((await on(req('POST','{}'),'linkGoogleFinish')).status,200);
});

test('Email link routes require Web and Google preview and exact methods',async()=>{
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 const actions=['linkEmailBegin','linkEmailCallback','linkEmailRequest','linkEmailActivate'];
 for(const action of actions)assert.equal((await off(req('POST','{}'),action)).status,404);
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'},makeService:()=>Object.fromEntries(actions.map(action=>[action,async()=>({status:200})]))});
 for(const action of actions){
  const method=action==='linkEmailCallback'?'GET':'POST';
  assert.equal((await on(req(method),' '+action)).status,405);
  assert.equal((await on(req(method==='GET'?'POST':'GET','{}'),action)).status,405);
  assert.equal((await on(req(method,method==='GET'?'':'{}'),action)).status,200);
 }
});

test('Email unlink routes require both Web flags and exact HTTP method',async()=>{
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 const actions=['unlinkEmailBegin','unlinkEmailCallback','unlinkEmailFinish'];
 for(const action of actions)assert.equal((await off(req('POST','{}'),action)).status,404);
 const on=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'},makeService:()=>Object.fromEntries(actions.map(action=>[action,async()=>({status:200})]))});
 for(const action of actions){
  const method=action==='unlinkEmailCallback'?'GET':'POST';
  assert.equal((await on(req(method==='GET'?'POST':'GET','{}'),action)).status,405);
  assert.equal((await on(req(method,method==='GET'?'':'{}'),action)).status,200);
 }
});

const privateEnv={NODE_ENV:'production',WEB_AUTH_MODE:'private',WEB_AUTH_PREVIEW:'false',WEB_GOOGLE_PREVIEW:'false',PRIVATE_WEB_ORIGIN:'https://collection.example.com',WEB_PRIVATE_GOOGLE:'false'};
function gatewayReq(method='POST',peer='172.30.239.2',headers=['X-Collection-Client-IP','203.0.113.42']){
 const r=req(method,method==='GET'?'':'{}',headers);r.socket={remoteAddress:peer};return r;
}
test('production Web mode uses fixed upstream and only exact gateway peer',async()=>{
 let calls=0;
 const dispatch=createWebHttpAdapter({env:privateEnv,makeService:opts=>{
  assert.equal(opts.apiOrigin,'http://172.30.239.3:3000');assert.equal(opts.publicOrigin,'https://collection.example.com');
  assert.equal(opts.privateTransport,true);assert.equal(opts.googleClientId,null);
  return {login:async()=>{calls++;return {status:200};}};
 }});
 assert.equal((await dispatch(gatewayReq(),'login')).status,200);
 assert.equal((await dispatch(gatewayReq('POST','172.30.239.5'),'login')).status,403);
 assert.equal((await dispatch(gatewayReq('POST','172.30.239.2',[]),'login')).status,403);
 assert.equal((await dispatch(gatewayReq('POST','172.30.239.2',['X-Collection-Client-IP','1.2.3.4','x-collection-client-ip','5.6.7.8']),'login')).status,400);
 assert.equal((await dispatch(gatewayReq(),'googleBegin')).status,404);assert.equal(calls,1);
});
test('private adapter rejects preview mixing, invalid origins and Google settings',async()=>{
 for(const patch of [{NODE_ENV:'test'},{WEB_AUTH_PREVIEW:'true'},{WEB_GOOGLE_PREVIEW:'true'},{WEB_API_ORIGIN:'https://evil.example.com'},{PRIVATE_WEB_ORIGIN:'http://collection.example.com'},{PRIVATE_WEB_ORIGIN:'https://127.0.0.1'},{WEB_PRIVATE_GOOGLE:'true'},{WEB_PRIVATE_GOOGLE_CLIENT_ID:'unexpected'}]){
  const dispatch=createWebHttpAdapter({env:{...privateEnv,...patch},makeService:()=>assert.fail()});
  assert.equal((await dispatch(gatewayReq(),'login')).status,503);
 }
});

test('concurrent BFF requests keep validated client IP separate and never forward browser cookies',async()=>{
 const sent=[];
 let release;const gate=new Promise(r=>{release=r;});
 let entered=0;
 const dispatch=createWebHttpAdapter({env:privateEnv,
  privateHttp:async(url,options)=>{sent.push({url,ip:options.headers.get('x-collection-client-ip'),cookie:options.headers.get('cookie'),origin:options.headers.get('origin'),redirect:options.redirect});return {status:200};},
  makeService:({http,apiOrigin})=>({login:async()=>{
   if(++entered===2)release();await gate;
   return http(apiOrigin+'/api/v1/auth/login',{headers:{Accept:'application/json'},redirect:'error'});
  }})
 });
 const requests=['203.0.113.10','203.0.113.11'].map(ip=>gatewayReq('POST','172.30.239.2',['X-Collection-Client-IP',ip,'Cookie','fixture=private','Origin','https://collection.example.com']));
 const result=await Promise.all(requests.map(r=>dispatch(r,'login')));
 assert.deepEqual(result.map(r=>r.status),[200,200]);
 assert.deepEqual(sent.map(v=>v.ip).sort(),['203.0.113.10','203.0.113.11']);
 assert.ok(sent.every(v=>v.url==='http://172.30.239.3:3000/api/v1/auth/login'&&v.cookie===null&&v.origin===null&&v.redirect==='error'));
});

test('source routes require private gateway and exact POST method',async()=>{
 const actions=['createSourceTask','getSourceTask','listSourceSnapshots','readSourceSnapshot','listSourceAnalyses','createSourceAiJob','getSourceAiJob'];
 const off=createWebHttpAdapter({env:{WEB_AUTH_PREVIEW:'true'},makeService:()=>assert.fail()});
 const on=createWebHttpAdapter({env:privateEnv,makeService:()=>Object.fromEntries(actions.map(a=>[a,async()=>({status:200})]))});
 for(const action of actions){
  assert.equal((await off(req('POST','{}'),action)).status,404);
  assert.equal((await on(gatewayReq('GET'),action)).status,405);
  assert.equal((await on(gatewayReq('POST','172.30.239.5'),action)).status,403);
  assert.equal((await on(gatewayReq(),action)).status,200);
 }
});

test('private manual activation keeps gateway, origin and session protections, without mail',async()=>{
 const env={...privateEnv,WEB_PRIVATE_EMAIL_DELIVERY:'manual'};
 const headers=['X-Smart-Collection-Web','1','X-Collection-Client-IP','203.0.113.42','Origin',env.PRIVATE_WEB_ORIGIN];
 const activation={email:'recipient@example.com',invitationToken:'A'.repeat(43),username:'recipient',password:'randomized test fixture passphrase'};
 const request=(body,origin=env.PRIVATE_WEB_ORIGIN)=>{
  const r=req('POST',JSON.stringify(body),[...headers.slice(0,-1),origin]);r.socket={remoteAddress:'172.30.239.2'};return r;
 };
 let sent=0;
 const dispatch=createWebHttpAdapter({env,privateHttp:async(url,options)=>{
  sent++;
  assert.equal(url,'http://172.30.239.3:3000/api/v1/auth/invite/email/activate');
  assert.deepEqual(JSON.parse(options.body),activation);
  assert.equal(options.headers.get('x-collection-client-ip'),'203.0.113.42');
  return Response.json({userId:'00000000-0000-4000-8000-000000000001',email:activation.email,requiresVerification:false});
 }});
 const session=await dispatch(gatewayReq('GET','172.30.239.2',headers),'session');
 assert.equal(session.status,401);assert.equal(session.body.manualInvitation,true);
 for(const action of ['inviteRequest','forgotPassword','resetPassword','googleBegin','linkEmailRequest']){
  assert.equal((await dispatch(request({}),action)).status,404);
 }
 assert.equal((await dispatch(request(activation,'https://other.example.com'),'inviteActivate')).status,403);
 assert.equal((await dispatch(request({...activation,verificationToken:'A'.repeat(43)}),'inviteActivate')).status,400);
 assert.equal((await dispatch(request({...activation,invitationToken:''}),'inviteActivate')).status,400);
 const result=await dispatch(request(activation),'inviteActivate');
 assert.equal(result.status,200);assert.deepEqual(result.body,{accepted:true,requiresLogin:true});
 assert.equal(result.headers['Set-Cookie'],undefined);assert.equal(sent,1);
 const smtp=createWebHttpAdapter({env:privateEnv,privateHttp:()=>assert.fail()});
 assert.equal((await smtp(request(activation),'inviteActivate')).status,400);
 for(const patch of [{WEB_PRIVATE_EMAIL_DELIVERY:'false'},{WEB_PRIVATE_EMAIL_DELIVERY:''},{WEB_PRIVATE_GOOGLE:'true',WEB_PRIVATE_GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com'}]){
  const invalid=createWebHttpAdapter({env:{...env,...patch},makeService:()=>assert.fail()});
  assert.equal((await invalid(request(activation),'inviteActivate')).status,503);
 }
});

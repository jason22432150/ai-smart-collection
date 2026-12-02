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

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {COOKIE_NAME,newHandle,handleKey,configuredOrigin,createWebRequestPolicy,sessionCookie,clearSessionCookie,privateResponseHeaders} from '../apps/web/server/lib/web-auth-policy.mjs';
import {createWebSessionVault} from '../apps/web/server/lib/web-session-vault.mjs';
const origin='https://collection.example.test';
const policy=createWebRequestPolicy(origin);
const handle=newHandle();
function headers(extra={}){return new Headers({'x-smart-collection-web':'1',origin,'sec-fetch-site':'same-origin','content-type':'application/json',...extra});}
const denied=status=>e=>e.status===status;
test('configured exact HTTPS origin only; no host or proxy derived origin',()=>{
 assert.equal(configuredOrigin(origin),origin);
 for(const v of ['http://collection.example.test',origin+'/',origin+'/api',origin+'?x=1','https://u:p@collection.example.test','https://COLLECTION.example.test'])assert.throws(()=>configuredOrigin(v),denied(503));
 assert.doesNotThrow(()=>policy.verify('POST',headers({'x-forwarded-host':'evil.test',host:'evil.test'})));
});
test('browser request boundary rejects cross-site, sibling origin, null origin, forms and bearer',()=>{
 for(const extra of [{origin:'https://evil.test'},{origin:'https://other.example.test'},{origin:'null'},{'sec-fetch-site':'same-site'},{'content-type':'application/x-www-form-urlencoded'},{'content-type':'text/plain'},{authorization:'Bearer fixture'},{'x-smart-collection-web':'0'}])assert.throws(()=>policy.verify('POST',headers(extra)),denied(403));
 const missing=headers();missing.delete('origin');assert.throws(()=>policy.verify('POST',missing),denied(403));
 assert.doesNotThrow(()=>policy.verify('GET',missing));
 assert.throws(()=>policy.verify('OPTIONS',headers()),denied(403));
});
test('host-only HttpOnly secure strict cookie with bounded TTL; duplicate and encoded handles rejected',()=>{
 const cookie=sessionCookie(handle,86400);
 assert.equal(cookie,COOKIE_NAME+'='+handle+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=86400');
 assert.equal(clearSessionCookie(),COOKIE_NAME+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');
 assert.equal(policy.readHandle(headers({cookie:'other=abc; '+COOKIE_NAME+'='+handle})),handle);
 assert.equal(policy.readHandle(headers({cookie:'other=abc'})),null);
 for(const value of [COOKIE_NAME+'='+handle+'; '+COOKIE_NAME+'='+handle,COOKIE_NAME+'=%61',COOKIE_NAME+'=bad',COOKIE_NAME+' ='+handle])assert.throws(()=>policy.readHandle(headers({cookie:value})),denied(401));
 assert.throws(()=>sessionCookie(handle,86401),denied(503));
 assert.equal(privateResponseHeaders['Cache-Control'],'no-store');
});
test('authenticated POST requires cookie and bound CSRF token, not a different session or process',()=>{
 const cookie=COOKIE_NAME+'='+handle,csrf=policy.csrfFor(handle);
 const options={authenticated:true,handle};
 assert.doesNotThrow(()=>policy.verify('POST',headers({cookie,'x-csrf-token':csrf}),options));
 for(const invalid of [undefined,policy.csrfFor(newHandle()),createWebRequestPolicy(origin).csrfFor(handle)])assert.throws(()=>policy.verify('POST',headers({cookie,...(invalid?{'x-csrf-token':invalid}:{})}),options),denied(403));
 assert.throws(()=>policy.verify('POST',headers({cookie:COOKIE_NAME+'='+newHandle(),'x-csrf-token':csrf}),options),denied(401));
 assert.doesNotThrow(()=>policy.verify('GET',headers({cookie}),options));
 assert.notEqual(handleKey(handle),handle);
});
const start=Date.parse('2026-01-01T00:00:00Z');
const pair=(overrides={})=>({userId:randomUUID(),sessionId:randomUUID(),refreshFamilyId:randomUUID(),accessToken:'eyJ.fixture.sig',refreshToken:newHandle(),expiresAt:new Date(start+172800000).toISOString(),accessExpiresAt:new Date(start+900000).toISOString(),confirmBy:new Date(start+300000).toISOString(),...overrides});
test('vault issues opaque unique handles; exposes no API credentials in issue response',async()=>{
 const vault=createWebSessionVault({now:()=>start});
 const p=pair(),a=vault.issue(p),b=vault.issue(p);
 assert.notEqual(a.handle,b.handle);assert.deepEqual(Object.keys(a).sort(),['handle','maxAge']);assert.equal(a.maxAge,86400);
 assert.equal(await vault.operate(a.handle,s=>s.pair.userId),p.userId);
 await assert.rejects(vault.operate(newHandle(),()=>assert.fail()),denied(401));
 assert.throws(()=>vault.issue(pair({userId:'00000000-0000-4000-8000-000000000001'})),denied(503));
});
test('serialized refresh and logout: no stale access after discard',async()=>{
 const vault=createWebSessionVault({now:()=>start});
 const p=pair(),h=vault.issue(p).handle,next=pair({userId:p.userId,refreshFamilyId:p.refreshFamilyId});
 let enter,release;const entered=new Promise(r=>{enter=r;}),gate=new Promise(r=>{release=r;});
 const rotate=vault.operate(h,async s=>{enter();await gate;s.replace(next);});
 await entered;
 const following=vault.operate(h,s=>s.pair.sessionId),logout=vault.discard(h),late=assert.rejects(vault.operate(h,()=>assert.fail()),denied(401));
 release();await rotate;assert.equal(await following,next.sessionId);await logout;await late;
});
test('invalid rotation discards handle and old operation capabilities expire',async()=>{
 const vault=createWebSessionVault({now:()=>start}),p=pair(),h=vault.issue(p).handle;
 const stale=await vault.operate(h,s=>s);
 assert.throws(()=>stale.discard(),denied(401));
 await assert.rejects(vault.operate(h,s=>s.replace(pair())),denied(503));
 await assert.rejects(vault.operate(h,()=>assert.fail()),denied(401));
});
test('absolute expiry and capacity fail closed; process restart has no old sessions',async()=>{
 let now=start;const vault=createWebSessionVault({now:()=>now,maxSessions:1}),p=pair(),h=vault.issue(p).handle;
 assert.throws(()=>vault.issue(pair()),denied(503));
 await assert.rejects(createWebSessionVault({now:()=>now}).operate(h,()=>assert.fail()),denied(401));
 now=start+86400001;await assert.rejects(vault.operate(h,()=>assert.fail()),denied(401));
 assert.ok(vault.issue(pair({accessExpiresAt:new Date(now+900000).toISOString()})).handle);
});

import {createGoogleWebAttempts,validateGoogleAuthorization,webGoogleRedirect,clearGoogleWebAttempt} from '../apps/web/server/lib/web-google-attempt.mjs';
test('Web Google profile requires exact HTTPS Web callback, fixed provider and S256',()=>{
 const publicOrigin='https://web.example.test',clientId='fixture.apps.googleusercontent.com';
 const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 u.search=new URLSearchParams({client_id:clientId,redirect_uri:webGoogleRedirect(publicOrigin),response_type:'code',scope:'openid email',state:newHandle(),nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online'});
 assert.equal(validateGoogleAuthorization(u.href,{publicOrigin,clientId}).state,u.searchParams.get('state'));
 for(const [key,value] of [['redirect_uri','https://api.example.test/api/v1/auth/google/callback'],['code_challenge_method','plain'],['client_id','other.apps.googleusercontent.com']]){
  const bad=new URL(u);bad.searchParams.set(key,value);assert.throws(()=>validateGoogleAuthorization(bad.href,{publicOrigin,clientId}),e=>e.status===503);
 }
 const duplicate=new URL(u);duplicate.searchParams.append('state',newHandle());assert.throws(()=>validateGoogleAuthorization(duplicate.href,{publicOrigin,clientId}));
});
test('Web Google attempt is browser-bound, bounded, expires and consumes once',()=>{
 let now=1000;const store=createGoogleWebAttempts({now:()=>now,maxAttempts:1});
 const state=newHandle(),clientBinding=newHandle(),invitationToken=newHandle();
 const input={state,clientBinding,invitationToken,expiresAt:now+300000};
 const a=store.issue(input);
 assert.match(a.cookie,/Secure; HttpOnly; SameSite=Lax/);
 assert.throws(()=>store.issue(input),e=>e.status===503);
 assert.throws(()=>store.consume(newHandle(),state),e=>e.status===401);
 assert.throws(()=>store.consume(a.handle,newHandle()),e=>e.status===401);
 assert.equal(store.consume(a.handle,state).clientBinding,clientBinding);
 assert.throws(()=>store.consume(a.handle,state),e=>e.status===401);
 const b=store.issue(input);now+=300001;
 assert.throws(()=>store.consume(b.handle,state),e=>e.status===401);
 assert.match(clearGoogleWebAttempt(),/Max-Age=0/);
});

import {parseGoogleCallback} from '../apps/web/server/lib/web-google-attempt.mjs';
import {createBrowserSessionCoordinator} from '../apps/web/app/lib/browser-session-coordinator.mjs';
test('callback rejects malformed percent and UTF-8 sequences for every purpose',()=>{
 for(const [purpose,path] of [['LOGIN','/api/web/google/callback'],['LINK_GOOGLE','/api/web/security/link-google/callback'],['LINK_EMAIL','/api/web/security/link-email/callback'],['UNLINK_EMAIL','/api/web/security/unlink-email/callback']]){
  const state=newHandle();
  for(const code of ['%','%zz','%ff','%c0%af'])assert.throws(()=>parseGoogleCallback(path+'?state='+state+'&code='+code,purpose),e=>e.status===400);
  assert.deepEqual(parseGoogleCallback(path+'?state='+state+'&code=abc%2Bdef',purpose),{state,code:'abc+def'});
 }
});
test('browser peer change invalidates in-flight response and queued operations, broadcasts no secrets',async()=>{
 let listener,changes=0,release;
 const posted=[],channel={addEventListener:(type,cb)=>{listener=cb;},removeEventListener:()=>{},close:()=>{},postMessage:v=>posted.push(v)};
 const gate=new Promise(resolve=>{release=resolve;});
 const coordinator=createBrowserSessionCoordinator({channel,onChange:()=>changes++});
 const pending=coordinator.execute('bookmarks/list',async()=>{await gate;return {status:200,data:{private:'fixture'}};});
 listener({data:{secret:'ignored'}});assert.equal(changes,0);
 listener({data:'session-changed'});assert.equal(changes,1);
 release();await assert.rejects(pending,/session_changed/);
 await coordinator.execute('login',async()=>({status:200,data:{csrfToken:'never broadcast'}}));
 assert.deepEqual(posted,['session-changed']);
 coordinator.close();
 await assert.rejects(coordinator.execute('login',()=>assert.fail()),/session_changed/);
});
test('browser auth mutations serialize through Web Locks and reject stale queued mutation',async()=>{
 let listener,release;const gate=new Promise(r=>{release=r;});
 let tail=Promise.resolve(),calls=0;
 const locks={request:(name,options,work)=>{assert.equal(name,'smart-collection-session-v1');assert.equal(options.mode,'exclusive');const task=tail.then(work);tail=task.catch(()=>{});return task;}};
 const channel={addEventListener:(type,cb)=>{listener=cb;},removeEventListener:()=>{},close:()=>{},postMessage:()=>{}};
 const coordinator=createBrowserSessionCoordinator({locks,channel});
 const first=coordinator.execute('login',async()=>{calls++;await gate;return {status:200,data:{}};});
 await Promise.resolve();
 const second=coordinator.execute('google/finish',()=>{calls++;return {status:200,data:{}};});
 listener({data:'session-changed'});release();
 await assert.rejects(first,/session_changed/);await assert.rejects(second,/session_changed/);
 assert.equal(calls,1);
 coordinator.close();
});

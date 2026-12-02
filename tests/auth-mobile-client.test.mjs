import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {authOrigin,createAuthClient,createSessionManager,googleBinding,launchGoogleBrowser} from '../apps/mobile/src/auth-client.ts';
const origin='https://example.test',start=Date.parse('2026-01-01T00:00:00Z'),owner=randomUUID(),family=randomUUID();
function tokens(n=1){return {userId:owner,sessionId:randomUUID(),refreshFamilyId:family,accessToken:'eyJ.test.sig'+n,refreshToken:String(n).repeat(43),expiresAt:new Date(start+86400000).toISOString(),accessExpiresAt:new Date(start+900000*n).toISOString(),confirmBy:new Date(start+300000).toISOString()};}
function fixture(){
 let raw=null,time=start,first=tokens(),second=tokens(2),events=[],deviceResponse=null,revoked=[],failRefresh=false,failWrite=false,failClear=false,failMe=false,wrongOwner=false,failLogout=false;
 const store={read:async()=>raw,write:async v=>{events.push('write');if(failWrite)throw Error('native keychain error');raw=v;},clear:async()=>{events.push('clear');if(failClear)throw Error('native keychain error');raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.ok(url.startsWith(origin+'/api/v1/'));const path=url.split('/api/v1/')[1];events.push(path);
  if(path==='auth/login')return json(first);
  if(path==='auth/refresh'){assert.equal(raw,null);assert.equal(JSON.parse(opts.body).refreshToken,first.refreshToken);if(failRefresh)throw Error('secret network error');return json(wrongOwner?{...second,userId:randomUUID()}:second);}
  if(path==='me'){assert.ok(raw,'persist before confirmation');if(failMe)throw Error('private error');return json({data:{userId:owner,username:'fixture',email:null,providers:['GOOGLE']}});}
  if(path.startsWith('auth/sessions?')){assert.ok(opts.headers.Authorization);assert.equal(opts.method,'GET');return json(deviceResponse??{items:[],nextCursor:null});}
  if(path==='auth/sessions/revoke'){assert.ok(opts.headers.Authorization);revoked.push(JSON.parse(opts.body));return json({accepted:true});}
  if(path==='auth/logout'){assert.equal(raw,null);if(failLogout)throw Error('offline');return json({accepted:true});}
  throw Error('unexpected route');
 };
 const client=createAuthClient(origin,{http}),manager=()=>createSessionManager(client,store,()=>time);
 return {store,manager,first,second,events,revoked,set deviceResponse(v){deviceResponse=v;},get raw(){return raw;},set raw(v){raw=v;},set time(v){time=v;},set failRefresh(v){failRefresh=v;},set failWrite(v){failWrite=v;},set failClear(v){failClear=v;},set failMe(v){failMe=v;},set wrongOwner(v){wrongOwner=v;},set failLogout(v){failLogout=v;}};
}
test('HTTPS origin only, explicit loopback, no credentials or paths',()=>{
 assert.equal(authOrigin('https://example.test/'),origin);
 assert.equal(authOrigin('http://10.0.2.2:3000',true),'http://10.0.2.2:3000');
 for(const url of ['http://example.test','http://localhost','https://u:p@example.test','https://example.test/a','https://example.test/?x=1','https://example.test/#x'])assert.throws(()=>authOrigin(url),/configuration/);
});
test('login persists before confirmation; restored view has no tokens; no silent replacement',async()=>{
 const f=fixture(),m=f.manager();const v=await m.signIn('user@example.test','fixture password');
 assert.deepEqual(f.events,['auth/login','write','me']);assert.equal(v.userId,owner);assert.equal(v.accessToken,undefined);assert.ok(!f.raw.includes('fixture password'));
 await assert.rejects(m.signIn('other@example.test','fixture password'),/session_exists/);
 const restored=await f.manager().restore();assert.equal(restored.sessionId,f.first.sessionId);
});
test('parallel access refreshes once; stale invalidation cannot clear successor',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');f.time=start+890000;
 const result=await Promise.all(Array.from({length:8},()=>m.credential()));assert.ok(result.every(t=>t.accessToken===f.second.accessToken&&t.sessionId===f.second.sessionId&&t.userId===owner));assert.equal(f.events.filter(x=>x==='auth/refresh').length,1);
 await m.invalidate(f.first.sessionId);assert.equal(m.snapshot().sessionId,f.second.sessionId);
 await m.invalidate(f.second.sessionId);assert.equal(f.raw,null);assert.equal(m.snapshot(),null);
});
test('ambiguous refresh never retried even after restart',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');f.time=start+890000;f.failRefresh=true;
 await assert.rejects(m.credential(),/unavailable/);assert.equal(f.raw,null);
 await assert.rejects(m.credential(),/signed_out/);assert.equal(await f.manager().restore(),null);
 assert.equal(f.events.filter(x=>x==='auth/refresh').length,1);
});
test('failed durable clear prevents refresh dispatch; failed write prevents confirmation',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');f.time=start+890000;f.failClear=true;
 await assert.rejects(m.credential(),/storage/);assert.equal(f.events.filter(x=>x==='auth/refresh').length,0);
 const g=fixture();g.failWrite=true;await assert.rejects(g.manager().signIn('user@example.test','fixture password'),/storage/);assert.ok(!g.events.includes('me'));
});
test('confirmation network failure preserves new record for safe restoration',async()=>{
 const f=fixture(),m=f.manager();f.failMe=true;await assert.rejects(m.signIn('user@example.test','fixture password'),/unavailable/);
 assert.ok(f.raw);assert.equal(m.snapshot(),null);f.failMe=false;assert.equal((await f.manager().restore()).userId,owner);
});
test('foreign refresh identity rejected and old token stays deleted',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');f.time=start+890000;f.wrongOwner=true;
 await assert.rejects(m.credential(),/unavailable/);assert.equal(f.raw,null);
});
test('logout clears before remote request; wrong server refuses stored credentials',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');
 let calls=0;const wrong=createSessionManager(createAuthClient('https://other.example.test',{http:async()=>{calls++;throw Error('must not send');}}),f.store);
 await assert.rejects(wrong.restore(),/configuration/);assert.ok(f.raw);assert.equal(calls,0);
 assert.deepEqual(await m.logout(),{remoteRevoked:true});assert.equal(f.raw,null);assert.equal(m.snapshot(),null);
});
test('offline logout reports remote revocation unconfirmed but never restores local record',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','fixture password');f.failLogout=true;
 assert.deepEqual(await m.logout(),{remoteRevoked:false});assert.equal(await f.manager().restore(),null);
});
test('corrupt record clears without contacting API',async()=>{
 const f=fixture();f.raw='broken record';assert.equal(await f.manager().restore(),null);assert.deepEqual(f.events,['clear']);
});

test('private invitation and recovery use exact routes without bearer, cookies or credential persistence',async()=>{
 const calls=[],uid=randomUUID();
 const client=createAuthClient(origin,{http:async(url,opts)=>{
  const path=url.split('/api/v1/')[1];calls.push([path,JSON.parse(opts.body)]);
  assert.equal(opts.headers.Authorization,undefined);assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
  return new Response(JSON.stringify(path.endsWith('/activate')?{userId:uid,email:'user@example.test',requiresVerification:false}:{accepted:true}),{status:200});
 }});
 await client.requestInvitation('user@example.test','invite');
 await client.activateInvitation('user@example.test','invite','proof','user','private password');
 await client.forgotPassword('user@example.test');await client.resetPassword('reset','new password');
 assert.deepEqual(calls,[
 ['auth/invite/email/request',{email:'user@example.test',invitationToken:'invite'}],
 ['auth/invite/email/activate',{email:'user@example.test',invitationToken:'invite',verificationToken:'proof',username:'user',password:'private password'}],
 ['auth/password/forgot',{email:'user@example.test'}],
 ['auth/password/reset',{resetToken:'reset',password:'new password'}]]);
});
test('private flow rejects invalid or malformed responses without exposing server detail',async()=>{
 const invalid=createAuthClient(origin,{http:async()=>new Response('secret server error',{status:401})});
 await assert.rejects(invalid.requestInvitation('user@example.test','secret invite'),e=>e.kind==='invalid'&&e.message==='invalid');
 const malformed=createAuthClient(origin,{http:async()=>new Response(JSON.stringify({accepted:false,secret:'private'}))});
 await assert.rejects(malformed.forgotPassword('user@example.test'),e=>e.kind==='unavailable'&&e.message==='unavailable');
 await assert.rejects(malformed.activateInvitation('user@example.test','i','p','user','secret'),/unavailable/);
});

const binding=googleBinding(new Uint8Array(32).fill(17)),state=googleBinding(new Uint8Array(32).fill(23)),nonce=googleBinding(new Uint8Array(32).fill(39)),challenge=googleBinding(new Uint8Array(32).fill(65));
const invite=googleBinding(new Uint8Array(32).fill(7));
const entropy=async()=>new Uint8Array(32).fill(17);
function googleFixture(){
 let raw=null,time=start,mode='pending',beginOverride={},calls=[];
 const issued=tokens();
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const authUrl=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 for(const [k,v] of Object.entries({state,nonce,code_challenge:challenge,code_challenge_method:'S256',response_type:'code',redirect_uri:origin+'/api/v1/auth/google/callback',client_id:'fixture.apps.googleusercontent.com'}))authUrl.searchParams.set(k,v);
 const http=async(url,opts)=>{
  const route=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;calls.push({route,body});
  assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
  if(route==='auth/google/begin'){assert.deepEqual(body,{clientBinding:binding});assert.equal(opts.headers.Authorization,undefined);return new Response(JSON.stringify({authorizationUrl:authUrl.href,expiresAt:new Date(start+300000).toISOString(),...beginOverride}));}
  if(route==='auth/google/complete'){
   assert.equal(body.state,state);assert.equal(body.clientBinding,binding);assert.equal(Object.hasOwn(body,'code'),false);assert.equal(opts.headers.Authorization,undefined);
   if(mode==='offline')throw Error('private transport error');
   if(mode==='pending')return new Response('{}',{status:409});
   if(mode==='rejected')return new Response('{}',{status:401});
   return new Response(JSON.stringify(issued));
  }
  if(route==='me'){assert.ok(raw);return new Response(JSON.stringify({data:{userId:owner,username:'fixture',email:null,providers:['GOOGLE']}}));}
  throw Error('unexpected route');
 };
 const manager=()=>createSessionManager(createAuthClient(origin,{http}),store,()=>time);
 return {manager,authUrl,calls,get raw(){return raw;},set mode(v){mode=v;},set time(v){time=v;},set beginOverride(v){beginOverride=v;}};
}
test('32-byte base64url matches Node, rejects invalid entropy length',()=>{
 for(let i=0;i<40;i++){const bytes=new Uint8Array(32).map((_,j)=>(i*73+j*23)%256);assert.equal(googleBinding(bytes),Buffer.from(bytes).toString('base64url'));}
 assert.throws(()=>googleBinding(new Uint8Array(31)),/configuration/);
});
test('Google relay keeps binding/invite private, 409 can resume, persist then confirm',async()=>{
 const f=googleFixture(),m=f.manager();const a=await m.beginGoogleSignIn(entropy,invite);
 assert.equal(a.authorizationUrl,f.authUrl.href);assert.equal(a.clientBinding,undefined);assert.equal(a.state,undefined);assert.ok(!a.authorizationUrl.includes(binding));assert.ok(!a.authorizationUrl.includes(invite));assert.equal(f.raw,null);
 await assert.rejects(m.signIn('other@example.test','password'),/session_exists/);
 await assert.rejects(m.completeGoogleSignIn(),/pending/);assert.ok(m.googlePending());assert.equal(f.raw,null);
 f.mode='success';const v=await m.completeGoogleSignIn();assert.equal(v.userId,owner);assert.equal(m.googlePending(),null);
 assert.deepEqual(f.calls.filter(x=>x.route==='auth/google/complete').map(x=>x.body),[{state,clientBinding:binding,invitationToken:invite},{state,clientBinding:binding,invitationToken:invite}]);
 assert.ok(!f.raw.includes(invite));assert.ok(!f.raw.includes(binding));assert.equal(v.accessToken,undefined);
 await assert.rejects(m.completeGoogleSignIn(),/invalid/);await assert.rejects(m.beginGoogleSignIn(entropy),/session_exists/);
});
test('ambiguous Google completion never repeats and process restart loses pending attempt',async()=>{
 const f=googleFixture(),m=f.manager();await m.beginGoogleSignIn(entropy);
 await assert.rejects(f.manager().completeGoogleSignIn(),/invalid/);
 f.mode='offline';await assert.rejects(m.completeGoogleSignIn(),/unavailable/);
 assert.equal(m.googlePending(),null);await assert.rejects(m.completeGoogleSignIn(),/invalid/);assert.equal(f.calls.filter(x=>x.route==='auth/google/complete').length,1);
});
test('cancel, expiry, rejection and entropy failure cannot redeem',async()=>{
 const f=googleFixture(),m=f.manager();
 await assert.rejects(m.beginGoogleSignIn(async()=>{throw Error('native unavailable');}),/configuration/);assert.equal(f.calls.length,0);
 await m.beginGoogleSignIn(entropy);await m.cancelGoogleSignIn();await assert.rejects(m.completeGoogleSignIn(),/invalid/);
 await m.beginGoogleSignIn(entropy);f.time=start+300001;await assert.rejects(m.completeGoogleSignIn(),/invalid/);assert.equal(f.calls.filter(x=>x.route==='auth/google/complete').length,0);
 f.time=start;await m.beginGoogleSignIn(entropy);f.mode='rejected';await assert.rejects(m.completeGoogleSignIn(),/invalid/);assert.equal(m.googlePending(),null);
});
test('Google browser allowlist rejects wrong provider, callback, duplicate state and missing PKCE',async()=>{
 for(const mutate of [u=>u.hostname='evil.test',u=>u.searchParams.set('redirect_uri','https://evil.test/api/v1/auth/google/callback'),u=>u.searchParams.append('state',state),u=>u.searchParams.delete('code_challenge')]){
  const f=googleFixture(),m=f.manager();const u=new URL(f.authUrl);mutate(u);f.beginOverride={authorizationUrl:u.href};
  await assert.rejects(m.beginGoogleSignIn(entropy),/unavailable/);assert.equal(m.googlePending(),null);
 }
});

test('system browser launch failure cancels pending attempt and never redeems',async()=>{
 const f=googleFixture(),m=f.manager();await assert.rejects(launchGoogleBrowser(m,entropy,async url=>{assert.equal(url,f.authUrl.href);throw Error('private browser error');},invite),/unavailable/);
 assert.equal(m.googlePending(),null);assert.equal(f.calls.filter(x=>x.route==='auth/google/complete').length,0);
 await launchGoogleBrowser(m,entropy,async url=>assert.equal(url,f.authUrl.href));assert.ok(m.googlePending());assert.equal(f.calls.filter(x=>x.route==='auth/google/complete').length,0);
});
test('expired Google attempt does not block later Email login',async()=>{
 const f=googleFixture(),m=f.manager();await m.beginGoogleSignIn(entropy);f.time=start+300001;
 await assert.rejects(m.signIn('user@example.test','fixture password'),/unavailable/);assert.ok(f.calls.some(x=>x.route==='auth/login'));assert.equal(m.googlePending(),null);
});

function device(familyId,current=false){return {familyId,deviceLabel:'CI device',createdAt:new Date(start).toISOString(),lastRefreshAt:new Date(start).toISOString(),expiresAt:new Date(start+86400000).toISOString(),current};}
test('devices are owner scoped, validated, and current family cannot be revoked',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','password');const other=randomUUID();
 f.deviceResponse={items:[device(family,true),device(other)],nextCursor:null};
 const page=await m.devices(owner);assert.equal(page.items.length,2);assert.equal(page.items[0].current,true);assert.equal(page.items[0].accessToken,undefined);
 await assert.rejects(m.devices(randomUUID()),/signed_out/);
 await assert.rejects(m.revokeDevice(owner,family),/invalid/);assert.equal(f.revoked.length,0);
 await m.revokeDevice(owner,other);assert.deepEqual(f.revoked,[{familyId:other}]);assert.ok(f.raw);
 await m.logout();await assert.rejects(m.revokeDevice(owner,other),/signed_out/);assert.equal(f.revoked.length,1);
});
test('device list rejects wrong current flag, duplicate IDs, invalid cursors and malformed rows',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','password');const other=randomUUID();
 for(const response of [
  {items:[device(family,false)],nextCursor:null},
  {items:[device(other),device(other)],nextCursor:null},
  {items:[device(other)],nextCursor:other},
  {items:[{...device(other),lastRefreshAt:'not a date'}],nextCursor:null},
  {items:[device(other,true)],nextCursor:null}
 ]){f.deviceResponse=response;await assert.rejects(m.devices(owner),/unavailable/);}
 await assert.rejects(m.devices(owner,'invalid'),/configuration/);
});
test('device pagination and refresh preserve family scope',async()=>{
 const f=fixture(),m=f.manager();await m.signIn('user@example.test','password');const items=Array.from({length:20},()=>device(randomUUID()));const cursor=items[19].familyId;
 f.deviceResponse={items,nextCursor:cursor};assert.equal((await m.devices(owner)).nextCursor,cursor);
 f.time=start+890000;f.deviceResponse={items:[device(family,true)],nextCursor:null};
 assert.equal((await m.devices(owner,cursor)).items[0].current,true);
 assert.ok(f.events.includes('auth/sessions?limit=20&after='+cursor));assert.equal(f.events.filter(x=>x==='auth/refresh').length,1);
});

function linkFixture(){
 let raw=null,time=start,mode='pending',calls=[],wrongRedirect=false,wrongOwner=false,providers=['EMAIL'];
 const issued=tokens(),grant=googleBinding(new Uint8Array(32).fill(61));
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;
  calls.push({path,body});assert.equal(opts.credentials,'omit');
  if(path==='auth/login')return json(issued);
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);
  if(path==='me')return json({data:{userId:owner,username:'fixture',email:'user@example.test',providers}});
  if(path==='auth/link/google/reauth'){assert.deepEqual(body,{password:'fixture password'});return json({grant,expiresAt:new Date(start+300000).toISOString()});}
  if(path==='auth/link/google/begin'){assert.deepEqual(body,{grant,clientBinding:binding});const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');for(const [k,v] of Object.entries({state,nonce,code_challenge:challenge,code_challenge_method:'S256',response_type:'code',redirect_uri:origin+(wrongRedirect?'/api/v1/auth/google/callback':'/api/v1/auth/link/google/callback'),client_id:'fixture.apps.googleusercontent.com'}))u.searchParams.set(k,v);return json({authorizationUrl:u.href,expiresAt:new Date(start+300000).toISOString()});}
  if(path==='auth/link/google/complete'){assert.deepEqual(body,{grant,state,clientBinding:binding});if(mode==='pending')return json({},409);if(mode==='offline')throw Error('private failure');return json({userId:wrongOwner?randomUUID():owner,provider:'GOOGLE',requiresLogin:true});}
  if(path==='auth/logout')return json({accepted:true});
  throw Error('unexpected path');
 };
 const manager=()=>createSessionManager(createAuthClient(origin,{http}),store,()=>time);
 return {manager,calls,get raw(){return raw;},set time(v){time=v;},set mode(v){mode=v;},set wrongRedirect(v){wrongRedirect=v;},set wrongOwner(v){wrongOwner=v;},set providers(v){providers=v;}};
}
test('Google link uses explicit purpose and session, retains pending only on 409, clears local pair on success',async()=>{
 const f=linkFixture(),m=f.manager();await m.signIn('user@example.test','fixture password');
 await assert.rejects(m.beginGoogleLink(randomUUID(),'fixture password',entropy),/signed_out/);
 const a=await m.beginGoogleLink(owner,'fixture password',entropy);
 assert.equal(a.grant,undefined);assert.equal(a.clientBinding,undefined);assert.ok(m.googleLinkPending());
 await assert.rejects(m.credential(),/session_exists/);
 await assert.rejects(m.completeGoogleLink(randomUUID()),/invalid/);assert.ok(m.googleLinkPending());
 await assert.rejects(m.completeGoogleLink(owner),/pending/);assert.ok(m.googleLinkPending());assert.ok(f.raw);
 f.mode='success';await m.completeGoogleLink(owner);assert.equal(f.raw,null);assert.equal(m.snapshot(),null);assert.equal(m.googleLinkPending(),null);
 await assert.rejects(m.completeGoogleLink(owner),/invalid/);assert.equal(f.calls.filter(c=>c.path==='auth/link/google/complete').length,2);
});
test('Google link rejects login callback, wrong retained provider, expiry, cancellation and restart',async()=>{
 const f=linkFixture(),m=f.manager();await m.signIn('user@example.test','fixture password');
 f.wrongRedirect=true;await assert.rejects(m.beginGoogleLink(owner,'fixture password',entropy),/unavailable/);assert.equal(m.googleLinkPending(),null);
 f.wrongRedirect=false;await m.beginGoogleLink(owner,'fixture password',entropy);
 await assert.rejects(f.manager().completeGoogleLink(owner),/invalid/);
 await m.cancelGoogleLink();await assert.rejects(m.completeGoogleLink(owner),/invalid/);
 await m.beginGoogleLink(owner,'fixture password',entropy);f.time=start+300001;
 await assert.rejects(m.completeGoogleLink(owner),/invalid/);assert.ok(f.raw);assert.ok(await m.credential());
 f.time=start;f.providers=['EMAIL','GOOGLE'];await m.restore();await assert.rejects(m.beginGoogleLink(owner,'fixture password',entropy),/invalid/);
 assert.equal(f.calls.filter(c=>c.path==='auth/link/google/complete').length,0);
});
test('Google link ambiguous or invalid success response clears pair and never replays',async()=>{
 for(const kind of ['offline','wrong-owner']){
  const f=linkFixture(),m=f.manager();await m.signIn('user@example.test','fixture password');await m.beginGoogleLink(owner,'fixture password',entropy);
  if(kind==='offline')f.mode='offline';else{f.mode='success';f.wrongOwner=true;}
  await assert.rejects(m.completeGoogleLink(owner),/unavailable/);assert.equal(f.raw,null);assert.equal(m.googleLinkPending(),null);
  await assert.rejects(m.completeGoogleLink(owner),/invalid/);assert.equal(f.calls.filter(c=>c.path==='auth/link/google/complete').length,1);
 }
});

function reverseLinkFixture(){
 let raw=null,time=start,mode='pending',activation='success',wrongRedirect=false,calls=[];
 const issued=tokens(),target='new@example.test',proof=googleBinding(new Uint8Array(32).fill(91));
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;calls.push({path,body});
  if(path==='auth/login')return json(issued);
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);
  if(path==='me')return json({data:{userId:owner,username:'fixture',email:null,providers:['GOOGLE']}});
  if(path==='auth/link/email/begin'){assert.deepEqual(body,{email:target,clientBinding:binding});const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');for(const [k,v] of Object.entries({state,nonce,code_challenge:challenge,code_challenge_method:'S256',response_type:'code',redirect_uri:origin+(wrongRedirect?'/api/v1/auth/link/google/callback':'/api/v1/auth/link/email/callback'),client_id:'fixture.apps.googleusercontent.com'}))u.searchParams.set(k,v);return json({authorizationUrl:u.href,expiresAt:new Date(start+300000).toISOString()});}
  if(path==='auth/link/email/request'){assert.deepEqual(body,{email:target,state,clientBinding:binding});if(mode==='pending')return json({},409);if(mode==='offline')throw Error('offline');return json({accepted:true},202);}
  if(path==='auth/link/email/activate'){assert.deepEqual(body,{email:target,verificationToken:proof,password:'fixture password'});if(activation==='invalid')return json({},401);if(activation==='offline')throw Error('offline');return json({userId:owner,provider:'EMAIL',requiresLogin:true});}
  throw Error('unexpected path');
 };
 const manager=()=>createSessionManager(createAuthClient(origin,{http}),store,()=>time);
 return {manager,calls,target,proof,get raw(){return raw;},set time(v){time=v;},set mode(v){mode=v;},set activation(v){activation=v;},set wrongRedirect(v){wrongRedirect=v;}};
}
test('reverse Email link requires same owner, Google proof then mailbox proof; successful activation clears pair',async()=>{
 const f=reverseLinkFixture(),m=f.manager();await m.signIn('user@example.test','password');
 await assert.rejects(m.beginEmailLink(randomUUID(),f.target,entropy),/signed_out/);
 await m.beginEmailLink(owner,f.target,entropy);assert.equal(m.emailLinkPending().phase,'google');
 await assert.rejects(m.credential(),/session_exists/);
 await assert.rejects(m.activateEmailLink(owner,f.proof,'fixture password'),/invalid/);
 await assert.rejects(m.requestEmailLinkProof(owner),/pending/);assert.equal(m.emailLinkPending().phase,'google');
 f.mode='success';await m.requestEmailLinkProof(owner);assert.equal(m.emailLinkPending().phase,'mail');
 await assert.rejects(m.requestEmailLinkProof(owner),/invalid/);
 await assert.rejects(m.activateEmailLink(randomUUID(),f.proof,'fixture password'),/invalid/);
 f.activation='invalid';await assert.rejects(m.activateEmailLink(owner,f.proof,'fixture password'),/invalid/);assert.equal(m.emailLinkPending().phase,'mail');
 f.activation='success';await m.activateEmailLink(owner,f.proof,'fixture password');assert.equal(f.raw,null);assert.equal(m.snapshot(),null);assert.equal(m.emailLinkPending(),null);
});
test('reverse link rejects callback confusion, restart, cancellation and expiry without sending proof',async()=>{
 const f=reverseLinkFixture(),m=f.manager();await m.signIn('user@example.test','password');
 f.wrongRedirect=true;await assert.rejects(m.beginEmailLink(owner,f.target,entropy),/unavailable/);
 f.wrongRedirect=false;await m.beginEmailLink(owner,f.target,entropy);
 await assert.rejects(f.manager().requestEmailLinkProof(owner),/invalid/);
 await m.cancelEmailLink();await assert.rejects(m.requestEmailLinkProof(owner),/invalid/);
 await m.beginEmailLink(owner,f.target,entropy);f.time=start+300001;await assert.rejects(m.requestEmailLinkProof(owner),/invalid/);
 assert.ok(await m.credential());assert.equal(f.calls.filter(c=>c.path==='auth/link/email/request').length,0);
});
test('reverse link uncertain mail request or activation never automatically replays',async()=>{
 const f=reverseLinkFixture(),m=f.manager();await m.signIn('user@example.test','password');await m.beginEmailLink(owner,f.target,entropy);
 f.mode='offline';await assert.rejects(m.requestEmailLinkProof(owner),/unavailable/);await assert.rejects(m.requestEmailLinkProof(owner),/invalid/);assert.ok(f.raw);
 f.mode='success';await m.beginEmailLink(owner,f.target,entropy);await m.requestEmailLinkProof(owner);
 f.activation='offline';await assert.rejects(m.activateEmailLink(owner,f.proof,'fixture password'),/unavailable/);assert.equal(f.raw,null);await assert.rejects(m.activateEmailLink(owner,f.proof,'fixture password'),/invalid/);
 assert.equal(f.calls.filter(c=>c.path==='auth/link/email/activate').length,1);
});

function unlinkGoogleFixture(providers=['EMAIL','GOOGLE']){
 let raw=null,mode='success',calls=[];
 const issued=tokens();
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;calls.push({path,body});
  if(path==='auth/login')return json(issued);
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);
  if(path==='me')return json({data:{userId:owner,username:'fixture',email:'user@example.test',providers}});
  if(path==='auth/unlink/google'){
   assert.deepEqual(body,{password:'fixture password'});assert.equal(opts.credentials,'omit');
   if(mode==='invalid')return json({},401);
   if(mode==='offline')throw Error('offline');
   return json({userId:mode==='wrong-owner'?randomUUID():owner,provider:'GOOGLE',requiresLogin:true});
  }
  throw Error('unexpected path');
 };
 const manager=createSessionManager(createAuthClient(origin,{http}),store,()=>start);
 return {manager,calls,get raw(){return raw;},set mode(v){mode=v;}};
}
test('Google unlink requires both login methods, same account and retained Email password',async()=>{
 for(const providers of [['EMAIL'],['GOOGLE']]){
  const f=unlinkGoogleFixture(providers),m=f.manager;await m.signIn('user@example.test','password');
  await assert.rejects(m.unlinkGoogle(owner,'fixture password'),/invalid/);
  assert.equal(f.calls.filter(c=>c.path==='auth/unlink/google').length,0);assert.ok(f.raw);
 }
 const f=unlinkGoogleFixture(),m=f.manager;await m.signIn('user@example.test','password');
 await assert.rejects(m.unlinkGoogle(randomUUID(),'fixture password'),/signed_out/);
 await assert.rejects(m.unlinkGoogle(owner,''),/invalid/);
 assert.equal(f.calls.filter(c=>c.path==='auth/unlink/google').length,0);
 f.mode='invalid';await assert.rejects(m.unlinkGoogle(owner,'fixture password'),/invalid/);assert.ok(f.raw);
 f.mode='success';await m.unlinkGoogle(owner,'fixture password');assert.equal(f.raw,null);assert.equal(m.snapshot(),null);
 await assert.rejects(m.unlinkGoogle(owner,'fixture password'),/signed_out/);
 assert.equal(f.calls.filter(c=>c.path==='auth/unlink/google').length,2);
});
test('Google unlink uncertain response clears local credentials and cannot replay',async()=>{
 for(const mode of ['offline','wrong-owner']){
  const f=unlinkGoogleFixture(),m=f.manager;await m.signIn('user@example.test','password');f.mode=mode;
  await assert.rejects(m.unlinkGoogle(owner,'fixture password'),/unavailable/);assert.equal(f.raw,null);
  await assert.rejects(m.unlinkGoogle(owner,'fixture password'),/signed_out/);
  assert.equal(f.calls.filter(c=>c.path==='auth/unlink/google').length,1);
 }
});

function unlinkEmailFixture(providers=['EMAIL','GOOGLE']){
 let raw=null,time=start,mode='pending',wrongRedirect=false,calls=[];
 const issued=tokens();
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;calls.push({path,body});
  if(path==='auth/login')return json(issued);
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);assert.equal(opts.credentials,'omit');
  if(path==='me')return json({data:{userId:owner,username:'fixture',email:'user@example.test',providers}});
  if(path==='auth/unlink/email/begin'){
   assert.deepEqual(body,{clientBinding:binding});const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   for(const [k,v] of Object.entries({state,nonce,code_challenge:challenge,code_challenge_method:'S256',response_type:'code',redirect_uri:origin+(wrongRedirect?'/api/v1/auth/link/email/callback':'/api/v1/auth/unlink/email/callback'),client_id:'fixture.apps.googleusercontent.com'}))u.searchParams.set(k,v);
   return json({authorizationUrl:u.href,expiresAt:new Date(start+300000).toISOString()});
  }
  if(path==='auth/unlink/email/complete'){
   assert.deepEqual(body,{state,clientBinding:binding});
   if(mode==='pending')return json({},409);
   if(mode==='invalid')return json({},401);
   if(mode==='offline')throw Error('offline');
   return json({userId:mode==='wrong-owner'?randomUUID():owner,provider:'EMAIL',requiresLogin:true});
  }
  if(path==='auth/logout')return json({accepted:true});
  throw Error('unexpected path');
 };
 const manager=()=>createSessionManager(createAuthClient(origin,{http}),store,()=>time);
 return {manager,calls,get raw(){return raw;},set time(v){time=v;},set mode(v){mode=v;},set wrongRedirect(v){wrongRedirect=v;}};
}
test('Email unlink requires both providers and the same owner; pending then success clears local pair',async()=>{
 for(const providers of [['EMAIL'],['GOOGLE']]){
  const f=unlinkEmailFixture(providers),m=f.manager();await m.signIn('user@example.test','password');
  await assert.rejects(m.beginEmailUnlink(owner,entropy),/invalid/);assert.equal(f.calls.filter(c=>c.path==='auth/unlink/email/begin').length,0);
 }
 const f=unlinkEmailFixture(),m=f.manager();await m.signIn('user@example.test','password');
 await assert.rejects(m.beginEmailUnlink(randomUUID(),entropy),/signed_out/);
 await m.beginEmailUnlink(owner,entropy);assert.ok(m.emailUnlinkPending());
 await assert.rejects(m.credential(),/session_exists/);
 await assert.rejects(m.unlinkGoogle(owner,'password'),/session_exists/);
 await assert.rejects(m.completeEmailUnlink(randomUUID()),/invalid/);assert.ok(m.emailUnlinkPending());
 await assert.rejects(m.completeEmailUnlink(owner),/pending/);assert.ok(m.emailUnlinkPending());assert.ok(f.raw);
 f.mode='success';await m.completeEmailUnlink(owner);assert.equal(f.raw,null);assert.equal(m.snapshot(),null);assert.equal(m.emailUnlinkPending(),null);
 await assert.rejects(m.completeEmailUnlink(owner),/invalid/);
 assert.equal(f.calls.filter(c=>c.path==='auth/unlink/email/complete').length,2);
});
test('Email unlink rejects wrong callback, restart, cancellation, expiry and logout',async()=>{
 const f=unlinkEmailFixture(),m=f.manager();await m.signIn('user@example.test','password');
 f.wrongRedirect=true;await assert.rejects(m.beginEmailUnlink(owner,entropy),/unavailable/);
 f.wrongRedirect=false;await m.beginEmailUnlink(owner,entropy);
 await assert.rejects(f.manager().completeEmailUnlink(owner),/invalid/);
 await m.cancelEmailUnlink();await assert.rejects(m.completeEmailUnlink(owner),/invalid/);
 await m.beginEmailUnlink(owner,entropy);f.time=start+300001;await assert.rejects(m.completeEmailUnlink(owner),/invalid/);
 assert.ok(await m.credential());f.time=start;await m.beginEmailUnlink(owner,entropy);await m.logout();
 await assert.rejects(m.completeEmailUnlink(owner),/invalid/);
 assert.equal(f.calls.filter(c=>c.path==='auth/unlink/email/complete').length,0);
});
test('Email unlink non-pending rejection or uncertain result clears pair without replay',async()=>{
 for(const mode of ['invalid','offline','wrong-owner']){
  const f=unlinkEmailFixture(),m=f.manager();await m.signIn('user@example.test','password');await m.beginEmailUnlink(owner,entropy);f.mode=mode;
  await assert.rejects(m.completeEmailUnlink(owner),mode==='invalid'?/invalid/:/unavailable/);assert.equal(f.raw,null);assert.equal(m.emailUnlinkPending(),null);
  await assert.rejects(m.completeEmailUnlink(owner),/invalid/);assert.equal(f.calls.filter(c=>c.path==='auth/unlink/email/complete').length,1);
 }
});

function changePasswordFixture(providers=['EMAIL']){
 let raw=null,mode='success',calls=[];
 const issued=tokens(),old='fixture password old',next='fixture password new';
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;calls.push({path,body});
  if(path==='auth/login')return json(issued);
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);assert.equal(opts.credentials,'omit');
  if(path==='me')return json({data:{userId:owner,username:'fixture',email:'user@example.test',providers}});
  if(path==='auth/password/change'){
   assert.deepEqual(body,{currentPassword:old,newPassword:next});
   if(mode==='invalid')return json({},401);
   if(mode==='offline')throw Error('offline');
   return json({accepted:true,requiresLogin:mode==='success'});
  }
  throw Error('unexpected path');
 };
 const manager=createSessionManager(createAuthClient(origin,{http}),store,()=>start);
 return {manager,calls,old,next,get raw(){return raw;},set mode(v){mode=v;}};
}
test('password change requires Email identity, owner, distinct nonempty passwords; success revokes local pair',async()=>{
 const denied=changePasswordFixture(['GOOGLE']);await denied.manager.signIn('user@example.test','password');
 await assert.rejects(denied.manager.changePassword(owner,denied.old,denied.next),/invalid/);
 assert.equal(denied.calls.filter(c=>c.path==='auth/password/change').length,0);
 for(const providers of [['EMAIL'],['EMAIL','GOOGLE']]){
  const f=changePasswordFixture(providers),m=f.manager;await m.signIn('user@example.test','password');
  await assert.rejects(m.changePassword(randomUUID(),f.old,f.next),/signed_out/);
  await assert.rejects(m.changePassword(owner,f.old,f.old),/invalid/);
  await assert.rejects(m.changePassword(owner,'',f.next),/invalid/);
  assert.equal(f.calls.filter(c=>c.path==='auth/password/change').length,0);
  f.mode='invalid';await assert.rejects(m.changePassword(owner,f.old,f.next),/invalid/);assert.ok(f.raw);
  f.mode='success';await m.changePassword(owner,f.old,f.next);assert.equal(f.raw,null);assert.equal(m.snapshot(),null);
  await assert.rejects(m.changePassword(owner,f.old,f.next),/signed_out/);
  assert.equal(f.calls.filter(c=>c.path==='auth/password/change').length,2);
 }
});
test('password change ambiguous response or missing requiresLogin clears local credentials and never replays',async()=>{
 for(const mode of ['offline','malformed']){
  const f=changePasswordFixture(),m=f.manager;await m.signIn('user@example.test','password');f.mode=mode;
  await assert.rejects(m.changePassword(owner,f.old,f.next),/unavailable/);assert.equal(f.raw,null);
  await assert.rejects(m.changePassword(owner,f.old,f.next),/signed_out/);
  assert.equal(f.calls.filter(c=>c.path==='auth/password/change').length,1);
 }
});
test('password change cannot race an outstanding account link or unlink',async()=>{
 const g=linkFixture(),m=g.manager();await m.signIn('user@example.test','fixture password');await m.beginGoogleLink(owner,'fixture password',entropy);
 await assert.rejects(m.changePassword(owner,'old password fixture','new password fixture'),/session_exists/);
 const e=unlinkEmailFixture(),n=e.manager();await n.signIn('user@example.test','password');await n.beginEmailUnlink(owner,entropy);
 await assert.rejects(n.changePassword(owner,'old password fixture','new password fixture'),/session_exists/);
});

test('device operations bind exact displayed session and report the verified rotated session',async()=>{
 const f=fixture(),m=f.manager(),s=await m.signIn('user@example.test','fixture password');
 f.time=start+890000;
 const result=await m.devicesForSession(s);
 assert.equal(result.session.sessionId,f.second.sessionId);
 assert.deepEqual(result.page,{items:[],nextCursor:null});
 const count=f.events.filter(e=>e.startsWith('auth/sessions?')).length;
 await assert.rejects(m.devicesForSession(s),/signed_out/);
 await assert.rejects(m.revokeDeviceForSession(s,randomUUID()),/signed_out/);
 assert.equal(f.events.filter(e=>e.startsWith('auth/sessions?')).length,count);
 assert.equal(f.revoked.length,0);
 const target=randomUUID();assert.equal((await m.revokeDeviceForSession(result.session,target)).sessionId,result.session.sessionId);
 assert.deepEqual(f.revoked,[{familyId:target}]);
});
test('expired refresh lifetime hides snapshot even before next async local operation',async()=>{
 const f=fixture(),m=f.manager(),s=await m.signIn('user@example.test','fixture password');
 f.time=start+86400001;
 assert.equal(m.snapshot(),null);
 await assert.rejects(m.accountLocal(s,async()=>{throw Error('must not read');}),/signed_out/);
 assert.equal(f.raw,null);assert.equal(f.events.filter(e=>e==='auth/refresh').length,0);
});

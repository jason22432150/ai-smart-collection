import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {authOrigin,createAuthClient,createSessionManager} from '../apps/mobile/src/auth-client.ts';
const origin='https://example.test',start=Date.parse('2026-01-01T00:00:00Z'),owner=randomUUID(),family=randomUUID();
function tokens(n=1){return {userId:owner,sessionId:randomUUID(),refreshFamilyId:family,accessToken:'eyJ.test.sig'+n,refreshToken:String(n).repeat(43),expiresAt:new Date(start+86400000).toISOString(),accessExpiresAt:new Date(start+900000*n).toISOString(),confirmBy:new Date(start+300000).toISOString()};}
function fixture(){
 let raw=null,time=start,first=tokens(),second=tokens(2),events=[],failRefresh=false,failWrite=false,failClear=false,failMe=false,wrongOwner=false,failLogout=false;
 const store={read:async()=>raw,write:async v=>{events.push('write');if(failWrite)throw Error('native keychain error');raw=v;},clear:async()=>{events.push('clear');if(failClear)throw Error('native keychain error');raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.ok(url.startsWith(origin+'/api/v1/'));const path=url.split('/api/v1/')[1];events.push(path);
  if(path==='auth/login')return json(first);
  if(path==='auth/refresh'){assert.equal(raw,null);assert.equal(JSON.parse(opts.body).refreshToken,first.refreshToken);if(failRefresh)throw Error('secret network error');return json(wrongOwner?{...second,userId:randomUUID()}:second);}
  if(path==='me'){assert.ok(raw,'persist before confirmation');if(failMe)throw Error('private error');return json({data:{userId:owner,username:'fixture',email:null,providers:['GOOGLE']}});}
  if(path==='auth/logout'){assert.equal(raw,null);if(failLogout)throw Error('offline');return json({accepted:true});}
  throw Error('unexpected route');
 };
 const client=createAuthClient(origin,{http}),manager=()=>createSessionManager(client,store,()=>time);
 return {store,manager,first,second,events,get raw(){return raw;},set raw(v){raw=v;},set time(v){time=v;},set failRefresh(v){failRefresh=v;},set failWrite(v){failWrite=v;},set failClear(v){failClear=v;},set failMe(v){failMe=v;},set wrongOwner(v){wrongOwner=v;},set failLogout(v){failLogout=v;}};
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

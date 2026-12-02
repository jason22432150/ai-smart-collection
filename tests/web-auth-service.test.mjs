import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {newHandle,COOKIE_NAME} from '../apps/web/server/lib/web-auth-policy.mjs';
import {createWebAuthService} from '../apps/web/server/lib/web-auth-service.mjs';
const origin='https://web.example.test',api='https://api.example.test';
const start=Date.parse('2026-01-01T00:00:00Z');
function fixture(googleClientId=null){
 let now=start,mode='normal',pair,refreshes=0,linkGrant,linkBinding,linkState,mailBinding,mailState,mailEmail,unlinkBinding,unlinkState;
 const userId=randomUUID(),family=randomUUID(),calls=[],bookmarkRows=Array.from({length:21},(_,i)=>({id:randomUUID(),originalUrl:'https://example.test/'+i+'?utm_source=fixture',canonicalUrl:'https://example.test/'+i,intent:null,status:'UNREAD',createdAt:new Date(start-i*1000).toISOString()}));
 const deviceRows=[family,...Array.from({length:20},()=>randomUUID())].sort().map(id=>({familyId:id,deviceLabel:id===family?'Web browser':'Test device',createdAt:new Date(start).toISOString(),lastRefreshAt:new Date(start).toISOString(),expiresAt:new Date(start+86400000).toISOString(),current:id===family}));
 const mint=()=>({userId,sessionId:randomUUID(),refreshFamilyId:family,accessToken:'eyJ.fixture.'+newHandle(),refreshToken:newHandle(),expiresAt:new Date(now+86400000).toISOString(),accessExpiresAt:new Date(now+900000).toISOString(),confirmBy:new Date(now+300000).toISOString()});
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 const http=async(url,options)=>{
  const path=url.slice(api.length);assert.ok(url.startsWith(api+'/api/v1/'));
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  for(const k of ['Cookie','Origin','X-Forwarded-For','X-CSRF-Token'])assert.equal(options.headers[k],undefined);
  const body=options.body===undefined?undefined:JSON.parse(options.body);
  calls.push(path);
  if(['/api/v1/auth/invite/email/request','/api/v1/auth/invite/email/activate','/api/v1/auth/password/forgot','/api/v1/auth/password/reset'].includes(path)){
   assert.equal(options.headers.Authorization,undefined);
   if(mode==='rejectProof')return json({secret:'private proof detail'},401);
   if(mode==='mailOffline')throw Error('private mail diagnostic');
   if(path.endsWith('/activate'))return json({userId,email:body.email,requiresVerification:false,secret:'private'});
   return json({accepted:true,secret:'private'},path.endsWith('/request')||path.endsWith('/forgot')?202:200);
  }
  if(path==='/api/v1/auth/web/google/begin'){
   assert.ok(googleClientId);const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   u.search=new URLSearchParams({client_id:googleClientId,redirect_uri:origin+'/api/web/google/callback',response_type:'code',scope:'openid email',state:newHandle(),nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online'});
   return json({authorizationUrl:u.href,expiresAt:new Date(now+300000).toISOString()});
  }
  if(path==='/api/v1/auth/login'){
   assert.deepEqual(body,{email:'a@example.test',password:'fixture password',deviceLabel:'Web browser'});
   if(mode==='invalidLogin')return json({secret:'private upstream error'},401);
   if(mode==='oversize')return json({large:'a'.repeat(17000)});
   pair=mint();return json(pair);
  }
  if(path==='/api/v1/auth/refresh'){
   assert.equal(body.refreshToken,pair.refreshToken);refreshes++;
   if(mode==='ambiguous')throw Error('private token diagnostic');
   pair=mint();if(mode==='wrongFamily')pair={...pair,refreshFamilyId:randomUUID()};return json(pair);
  }
  assert.equal(options.headers.Authorization,'Bearer '+pair.accessToken);
  if(path.startsWith('/api/v1/auth/sessions?')){
   const q=new URL(url).searchParams;assert.equal(q.get('limit'),'20');
   const after=q.get('after'),items=deviceRows.filter(v=>after===null||v.familyId>after).slice(0,20);
   return json({items:mode==='badDevice'?[{...items[0],current:!items[0].current}]:items.map(v=>({...v,refreshToken:pair.refreshToken})),nextCursor:items.length===20&&deviceRows.at(-1).familyId!==items.at(-1).familyId?items.at(-1).familyId:null});
  }
  if(path==='/api/v1/auth/sessions/revoke'){
   assert.notEqual(body.familyId,family);
   return json({accepted:true,secret:'private'});
  }
  if(path==='/api/v1/auth/web/unlink/email/begin'){
   assert.deepEqual(Object.keys(body),['clientBinding']);unlinkBinding=body.clientBinding;unlinkState=newHandle();
   const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   u.search=new URLSearchParams({client_id:googleClientId,redirect_uri:origin+'/api/web/security/unlink-email/callback',response_type:'code',scope:'openid email',state:unlinkState,nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online',prompt:'select_account'});
   return json({authorizationUrl:u.href,expiresAt:new Date(now+300000).toISOString()});
  }
  if(path==='/api/v1/auth/web/unlink/email/complete'){
   assert.deepEqual(body,{state:unlinkState,clientBinding:unlinkBinding,code:'fixture-code'});
   if(mode==='securityOffline')throw Error('private failure');
   if(mode==='securityDenied')return json({},401);
   return json({userId:mode==='wrongOwner'?randomUUID():userId,provider:'EMAIL',requiresLogin:true});
  }
  if(path==='/api/v1/auth/web/link/email/begin'){
   mailEmail=body.email;mailBinding=body.clientBinding;mailState=newHandle();
   const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   u.search=new URLSearchParams({client_id:googleClientId,redirect_uri:origin+'/api/web/security/link-email/callback',response_type:'code',scope:'openid email',state:mailState,nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online',prompt:'select_account'});
   return json({authorizationUrl:u.href,expiresAt:new Date(now+300000).toISOString()});
  }
  if(path==='/api/v1/auth/web/link/email/request'){
   assert.deepEqual(body,{email:mailEmail,state:mailState,clientBinding:mailBinding,code:'fixture-code'});
   if(mode==='mailOffline')throw Error('private mail failure');
   return json({accepted:true,secret:'private'},202);
  }
  if(path==='/api/v1/auth/web/link/email/activate'){
   assert.equal(body.email,mailEmail);assert.ok(body.verificationToken);assert.equal(body.password,'new fixture password');
   if(mode==='securityDenied')return json({},401);
   if(mode==='securityOffline')throw Error('private failure');
   return json({userId:mode==='wrongOwner'?randomUUID():userId,provider:'EMAIL',requiresLogin:true});
  }
  if(path==='/api/v1/auth/web/link/google/reauth'){
   assert.deepEqual(body,{password:'fixture password'});
   if(mode==='securityDenied')return json({},401);
   linkGrant=newHandle();return json({grant:linkGrant,expiresAt:new Date(now+300000).toISOString()});
  }
  if(path==='/api/v1/auth/web/link/google/begin'){
   assert.equal(body.grant,linkGrant);linkBinding=body.clientBinding;linkState=newHandle();
   const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   u.search=new URLSearchParams({client_id:googleClientId,redirect_uri:origin+'/api/web/security/link-google/callback',response_type:'code',scope:'openid email',state:linkState,nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online',prompt:'select_account'});
   return json({authorizationUrl:u.href,expiresAt:new Date(now+300000).toISOString()});
  }
  if(path==='/api/v1/auth/web/link/google/complete'){
   assert.deepEqual(body,{grant:linkGrant,clientBinding:linkBinding,state:linkState,code:'fixture-code'});
   if(mode==='securityOffline')throw Error('private security diagnostic');
   if(mode==='securityDenied')return json({},401);
   return json({userId:mode==='wrongOwner'?randomUUID():userId,provider:'GOOGLE',requiresLogin:true});
  }
  if(path==='/api/v1/auth/web/unlink/google'){
   assert.deepEqual(body,{password:'fixture password'});
   if(mode==='securityOffline')throw Error('private security diagnostic');
   if(mode==='securityDenied')return json({},401);
   return json({userId:mode==='wrongOwner'?randomUUID():userId,provider:'GOOGLE',requiresLogin:true});
  }
  if(path==='/api/v1/auth/logout-all'||path==='/api/v1/auth/password/change'){
   if(mode==='securityOffline')throw Error('private security diagnostic');
   if(mode==='securityDenied')return json({secret:'private'},401);
   if(path.endsWith('/change')){assert.deepEqual(body,{currentPassword:'old fixture password',newPassword:'new fixture password'});return json({accepted:true,requiresLogin:true});}
   assert.deepEqual(body,{});return json({accepted:true});
  }
  if(path.startsWith('/api/v1/bookmarks?')){
   if(mode==='bookmarkRevoked')return json({},401);
   const q=new URL(url).searchParams;assert.equal(q.get('limit'),'20');
   const after=q.get('after'),offset=after===null?0:bookmarkRows.findIndex(v=>v.id===after)+1;
   const data=bookmarkRows.slice(offset,offset+20);
   return json({data:mode==='badBookmark'?[{...data[0],canonicalUrl:'javascript:alert(1)'}]:data.map(v=>({...v,ownerId:userId,token:pair.accessToken})),nextCursor:offset+20<bookmarkRows.length?data.at(-1).id:null});
  }
  if(path==='/api/v1/bookmarks'){
   if(mode==='bookmarkConflict')return json({secret:'private'},409);
   assert.ok(body.clientRequestId);return json({data:{...bookmarkRows[0],originalUrl:body.url,canonicalUrl:'https://example.test/new',intent:body.intent??null},alreadySaved:false},201);
  }
  if(path==='/api/v1/me'){
   if(mode==='revoked')return json({},401);
   return json({data:{userId:mode==='wrongOwner'?randomUUID():userId,username:'fixture',email:null,providers:['EMAIL'],accessToken:pair.accessToken}});
  }
  if(path==='/api/v1/auth/logout'){
   if(mode==='logoutOffline')throw Error('private network diagnostic');
   return json({accepted:true});
  }
  assert.fail('unexpected endpoint');
 };
 const service=createWebAuthService({publicOrigin:origin,apiOrigin:api,http,now:()=>now,googleClientId});
 return {service,calls,bookmarkRows,deviceRows,get pair(){return pair;},get refreshes(){return refreshes;},set time(v){now=v;},set mode(v){mode=v;}};
}
function headers(extra={}){return new Headers({'x-smart-collection-web':'1',origin,'sec-fetch-site':'same-origin','content-type':'application/json',...extra});}
const credentials={email:'a@example.test',password:'fixture password'};
async function login(f){
 const result=await f.service.login(headers({'x-forwarded-for':'untrusted'}),credentials);
 assert.equal(result.status,200);assert.equal(result.headers['Cache-Control'],'no-store');
 assert.deepEqual(Object.keys(result.body).sort(),['csrfToken','profile']);
 assert.deepEqual(Object.keys(result.body.profile).sort(),['email','providers','userId','username']);
 const cookie=result.headers['Set-Cookie'].split(';')[0];
 assert.ok(cookie.startsWith(COOKIE_NAME+'='));
 assert.ok(!JSON.stringify(result).includes(f.pair.accessToken));assert.ok(!JSON.stringify(result).includes(f.pair.refreshToken));
 return {cookie,'x-csrf-token':result.body.csrfToken};
}
test('login confirms owner before issuing cookie; fixed transport never exposes API credentials',async()=>{
 const f=fixture(),h=await login(f);
 assert.deepEqual(f.calls,['/api/v1/auth/login','/api/v1/me']);
 assert.equal((await f.service.session(headers(h))).status,200);
 assert.equal((await f.service.login(headers(h),credentials)).status,409);
 assert.equal(f.calls.filter(p=>p.endsWith('/login')).length,1);
});
test('cross-origin, CSRF and owner injection fail before upstream dispatch',async()=>{
 const f=fixture();
 assert.equal((await f.service.login(headers({origin:'https://evil.example.test'}),credentials)).status,403);
 assert.equal((await f.service.login(headers(),{...credentials,ownerId:randomUUID()})).status,400);
 assert.equal(f.calls.length,0);
 const h=await login(f),count=f.calls.length;
 assert.equal((await f.service.logout(headers({cookie:h.cookie}),{})).status,403);
 assert.equal((await f.service.logout(headers({...h,origin:'https://evil.example.test'}),{})).status,403);
 assert.equal(f.calls.length,count);
});
test('wrong owner, oversize response and invalid login never issue a browser cookie',async()=>{
 for(const mode of ['wrongOwner','oversize','invalidLogin']){
  const f=fixture();f.mode=mode;
  const result=await f.service.login(headers(),credentials);
  assert.equal(result.status,mode==='invalidLogin'?401:503);
  assert.equal(result.headers['Set-Cookie'],undefined);
  assert.doesNotMatch(JSON.stringify(result),/private upstream error|eyJ.fixture/);
 }
});
test('concurrent session requests rotate once; same opaque cookie and CSRF retained',async()=>{
 const f=fixture(),h=await login(f);f.time=start+890000;
 const result=await Promise.all([f.service.session(headers(h)),f.service.session(headers(h))]);
 assert.ok(result.every(r=>r.status===200&&r.body.csrfToken===h['x-csrf-token']));
 assert.equal(f.refreshes,1);assert.ok(result.every(r=>r.headers['Set-Cookie']===undefined));
});
test('ambiguous refresh or wrong family discards local handle, without retry',async()=>{
 for(const mode of ['ambiguous','wrongFamily']){
  const f=fixture(),h=await login(f);f.time=start+890000;f.mode=mode;
  assert.equal((await f.service.session(headers(h))).status,503);
  assert.equal((await f.service.session(headers(h))).status,401);
  assert.equal(f.refreshes,1);
 }
});
test('remote 401 invalidates local handle; logout clears local handle even if remote fails',async()=>{
 const f=fixture(),h=await login(f);f.mode='revoked';
 assert.equal((await f.service.session(headers(h))).status,401);
 f.mode='normal';assert.equal((await f.service.session(headers(h))).status,401);
 for(const mode of ['normal','logoutOffline']){
  const g=fixture(),k=await login(g);g.mode=mode;
  const result=await g.service.logout(headers(k),{});
  assert.equal(result.status,200);assert.deepEqual(result.body,{signedOut:true,remoteRevoked:mode==='normal'});
  assert.match(result.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal((await g.service.session(headers(k))).status,401);
 }
});

test('invitation and recovery use only fixed anonymous endpoints; no credentials or automatic session',async()=>{
 const f=fixture(),invitationToken=newHandle(),verificationToken=newHandle(),resetToken=newHandle(),email='a@example.test';
 const a=await f.service.inviteRequest(headers(),{email,invitationToken});
 const b=await f.service.inviteActivate(headers(),{email,invitationToken,verificationToken,username:'fixture',password:'new fixture password'});
 const c=await f.service.forgotPassword(headers(),{email});
 const d=await f.service.resetPassword(headers(),{resetToken,password:'new fixture password'});
 assert.deepEqual([a.status,b.status,c.status,d.status],[202,200,202,200]);
 assert.deepEqual(a.body,{accepted:true});assert.deepEqual(c.body,{accepted:true});
 assert.deepEqual(b.body,{accepted:true,requiresLogin:true});assert.deepEqual(d.body,b.body);
 for(const result of [a,b,c,d]){assert.equal(result.headers['Set-Cookie'],undefined);assert.equal(result.headers['Cache-Control'],'no-store');}
 assert.deepEqual(f.calls,['/api/v1/auth/invite/email/request','/api/v1/auth/invite/email/activate','/api/v1/auth/password/forgot','/api/v1/auth/password/reset']);
});
test('anonymous enrollment rejects cross-origin, missing proof, owner injection and existing browser login',async()=>{
 const f=fixture(),email='a@example.test',invitationToken=newHandle();
 assert.equal((await f.service.inviteRequest(headers({origin:'https://evil.example.test'}),{email,invitationToken})).status,403);
 assert.equal((await f.service.inviteRequest(headers(),{email,invitationToken:'invalid'})).status,400);
 assert.equal((await f.service.inviteActivate(headers(),{email,invitationToken,username:'fixture',password:'test'})).status,400);
 assert.equal((await f.service.forgotPassword(headers(),{email,ownerId:randomUUID()})).status,400);
 assert.equal(f.calls.length,0);
 const h=await login(f),count=f.calls.length;
 assert.equal((await f.service.forgotPassword(headers(h),{email})).status,409);
 assert.equal((await f.service.resetPassword(headers(h),{resetToken:newHandle(),password:'test'})).status,409);
 assert.equal(f.calls.length,count);
});
test('mail acceptance is generic, rejected proof and unavailable backend never expose details',async()=>{
 const f=fixture();
 const a=await f.service.forgotPassword(headers(),{email:'a@example.test'}),b=await f.service.forgotPassword(headers(),{email:'unknown@example.test'});
 assert.deepEqual(a,b);
 f.mode='rejectProof';const rejected=await f.service.resetPassword(headers(),{resetToken:newHandle(),password:'test'});
 assert.equal(rejected.status,401);assert.doesNotMatch(JSON.stringify(rejected),/private proof detail/);
 f.mode='mailOffline';const failed=await f.service.forgotPassword(headers(),{email:'a@example.test'});
 assert.equal(failed.status,503);assert.doesNotMatch(JSON.stringify(failed),/private mail diagnostic/);
});

test('Google callback captures only, same-origin finish confirms account and consumes once',async()=>{
 const googleOrigin='https://web.example.test',clientId='fixture.apps.googleusercontent.com',state=newHandle(),invite=newHandle();
 const calls=[],p={userId:randomUUID(),sessionId:randomUUID(),refreshFamilyId:randomUUID(),accessToken:'eyJ.fixture.sig',refreshToken:newHandle(),expiresAt:new Date(start+86400000).toISOString(),accessExpiresAt:new Date(start+900000).toISOString(),confirmBy:new Date(start+300000).toISOString()};
 let binding;
 const auth=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 auth.search=new URLSearchParams({client_id:clientId,redirect_uri:googleOrigin+'/api/web/google/callback',response_type:'code',scope:'openid email',state,nonce:newHandle(),code_challenge:newHandle(),code_challenge_method:'S256',access_type:'online'});
 const json=v=>new Response(JSON.stringify(v),{headers:{'Content-Type':'application/json'}});
 const service=createWebAuthService({publicOrigin:googleOrigin,apiOrigin:api,googleClientId:clientId,now:()=>start,http:async(url,opts)=>{
  const path=url.slice(api.length);calls.push(path);
  const body=opts.body&&JSON.parse(opts.body);
  if(path.endsWith('/begin')){binding=body.clientBinding;return json({authorizationUrl:auth.href,expiresAt:new Date(start+300000).toISOString()});}
  if(path.endsWith('/complete')){assert.deepEqual(body,{state,clientBinding:binding,code:'provider-code',invitationToken:invite});return json(p);}
  assert.equal(path,'/api/v1/me');assert.equal(opts.headers.Authorization,'Bearer '+p.accessToken);
  return json({data:{userId:p.userId,username:'fixture',email:null,providers:['GOOGLE']}});
 }});
 const started=await service.googleBegin(headers(),{invitationToken:invite});
 assert.equal(started.status,200);
 const cookie=started.headers['Set-Cookie'].split(';')[0];assert.match(started.headers['Set-Cookie'],/SameSite=Lax/);
 assert.deepEqual(started.body,{authorizationUrl:auth.href});
 assert.ok(!JSON.stringify(started).includes(binding));assert.ok(!JSON.stringify(started).includes(invite));
 const url='/api/web/google/callback?state='+state+'&code=provider-code';
 const before=await service.googleFinish(headers({cookie}),{});
 assert.equal(before.status,401);
 assert.equal(service.googleCallback(new Headers(),url).headers.Location,'/?google=failed');
 assert.equal(service.googleCallback(new Headers({cookie}),url+'&state='+state).headers.Location,'/?google=failed');
 const cb=service.googleCallback(new Headers({cookie,'sec-fetch-site':'cross-site'}),url);
 assert.equal(cb.status,303);assert.equal(cb.headers.Location,'/?google=return');assert.equal(cb.headers['Set-Cookie'],undefined);
 assert.equal(service.googleCallback(new Headers({cookie}),url).headers.Location,'/?google=failed');
 assert.equal(calls.length,1);
 assert.equal((await service.googleFinish(headers({cookie,origin:'https://evil.test'}),{})).status,403);
 const result=await service.googleFinish(headers({cookie}),{});
 assert.equal(result.status,200);assert.equal(result.body.profile.userId,p.userId);
 assert.equal(result.headers['Set-Cookie'].length,2);
 assert.match(result.headers['Set-Cookie'][0],/SameSite=Strict/);assert.match(result.headers['Set-Cookie'][1],/Max-Age=0/);
 assert.ok(!JSON.stringify(result).includes(p.refreshToken));assert.ok(!JSON.stringify(result).includes(p.accessToken));
 assert.equal((await service.googleFinish(headers({cookie}),{})).status,401);
 assert.deepEqual(calls,['/api/v1/auth/web/google/begin','/api/v1/auth/web/google/complete','/api/v1/me']);
});
test('Google pending callback cannot replace an existing Web login at finish',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com');
 const started=await f.service.googleBegin(headers(),{});assert.equal(started.status,200);
 const cookie=started.headers['Set-Cookie'].split(';')[0],state=new URL(started.body.authorizationUrl).searchParams.get('state');
 const h=await login(f);
 const cb=f.service.googleCallback(new Headers({cookie}),'/api/web/google/callback?state='+state+'&code=fixture-code');
 assert.equal(cb.headers.Location,'/?google=return');
 const count=f.calls.length;
 const finish=await f.service.googleFinish(headers({cookie:h.cookie+'; '+cookie}),{});
 assert.equal(finish.status,409);assert.equal(finish.headers['Set-Cookie'],undefined);assert.equal(f.calls.length,count);
 const still=await f.service.session(headers(h));assert.equal(still.status,200);assert.equal(still.body.profile.userId,f.pair.userId);
 assert.equal((await f.service.googleFinish(headers({cookie}),{})).status,401);
});
test('cancelled Google callback is consumed once without provider exchange',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com');
 const started=await f.service.googleBegin(headers(),{});assert.equal(started.status,200);
 const cookie=started.headers['Set-Cookie'].split(';')[0],state=new URL(started.body.authorizationUrl).searchParams.get('state');
 const cb=f.service.googleCallback(new Headers({cookie}),'/api/web/google/callback?state='+state+'&error=access_denied');
 assert.equal(cb.headers.Location,'/?google=return');
 const result=await f.service.googleFinish(headers({cookie}),{});
 assert.equal(result.status,401);assert.match(result.headers['Set-Cookie'],/Max-Age=0/);
 assert.equal((await f.service.googleFinish(headers({cookie}),{})).status,401);
 assert.deepEqual(f.calls,['/api/v1/auth/web/google/begin']);
});

test('bookmark list binds exact cookie and CSRF, validates fixed cursor, strips extra upstream fields',async()=>{
 const f=fixture(),h=await login(f),count=f.calls.length;
 assert.equal((await f.service.listBookmarks(headers({cookie:h.cookie}),{})).status,403);
 assert.equal((await f.service.listBookmarks(headers({...h,'x-csrf-token':newHandle()}),{})).status,403);
 assert.equal((await f.service.listBookmarks(headers(h),{ownerId:randomUUID()})).status,400);
 assert.equal((await f.service.listBookmarks(headers(h),{after:'https://evil.test'})).status,400);
 assert.equal(f.calls.length,count);
 const first=await f.service.listBookmarks(headers(h),{after:null});
 assert.equal(first.status,200);assert.equal(first.body.data.length,20);
 assert.equal(first.body.nextCursor,f.bookmarkRows[19].id);
 assert.deepEqual(first.body.data[0],f.bookmarkRows[0]);
 const last=await f.service.listBookmarks(headers(h),{after:first.body.nextCursor});
 assert.deepEqual(last.body,{data:[f.bookmarkRows[20]],nextCursor:null});
 f.mode='badBookmark';assert.equal((await f.service.listBookmarks(headers(h),{})).status,503);
});
test('bookmark create requires same-origin CSRF, valid URL and idempotency key; upstream errors sanitized',async()=>{
 const f=fixture(),h=await login(f),body={url:'https://example.test/new?utm_source=fixture',intent:'read later',clientRequestId:newHandle()};
 const count=f.calls.length;
 assert.equal((await f.service.createBookmark(headers({...h,origin:'https://evil.test'}),body)).status,403);
 for(const invalid of [{...body,url:'javascript:alert(1)'},{...body,clientRequestId:'bad'},{...body,ownerId:randomUUID()}])assert.equal((await f.service.createBookmark(headers(h),invalid)).status,400);
 assert.equal(f.calls.length,count);
 const result=await f.service.createBookmark(headers(h),body);
 assert.equal(result.status,200);assert.equal(result.body.data.canonicalUrl,'https://example.test/new');assert.equal(result.body.alreadySaved,false);
 f.mode='bookmarkConflict';assert.equal((await f.service.createBookmark(headers(h),body)).status,409);
 f.mode='bookmarkRevoked';assert.equal((await f.service.listBookmarks(headers(h),{})).status,401);
 f.mode='normal';assert.equal((await f.service.listBookmarks(headers(h),{})).status,401);
});
test('bookmark reads refresh once and reject a stale tab CSRF paired with another login cookie',async()=>{
 const f=fixture(),h=await login(f);f.time=start+890000;
 assert.equal((await f.service.listBookmarks(headers(h),{})).status,200);assert.equal(f.refreshes,1);
 const other=await login(f);
 const count=f.calls.length;
 assert.equal((await f.service.listBookmarks(headers({...other,'x-csrf-token':h['x-csrf-token']}),{})).status,403);
 assert.equal(f.calls.length,count);
});

test('device pagination and revoke use exact session, strip secrets, reject current family',async()=>{
 const f=fixture(),h=await login(f),count=f.calls.length;
 assert.equal((await f.service.listDevices(headers({cookie:h.cookie}),{})).status,403);
 assert.equal((await f.service.listDevices(headers(h),{after:'bad'})).status,400);
 assert.equal((await f.service.revokeDevice(headers(h),{familyId:f.pair.refreshFamilyId})).status,400);
 assert.equal((await f.service.revokeDevice(headers(h),{familyId:randomUUID(),ownerId:randomUUID()})).status,400);
 assert.equal(f.calls.length,count);
 const first=await f.service.listDevices(headers(h),{});
 assert.deepEqual(first.body,{items:f.deviceRows.slice(0,20),nextCursor:f.deviceRows[19].familyId});
 const last=await f.service.listDevices(headers(h),{after:first.body.nextCursor});
 assert.deepEqual(last.body,{items:f.deviceRows.slice(20),nextCursor:null});
 const target=f.deviceRows.find(v=>!v.current);
 assert.deepEqual((await f.service.revokeDevice(headers(h),{familyId:target.familyId})).body,{accepted:true});
 f.mode='badDevice';assert.equal((await f.service.listDevices(headers(h),{})).status,503);
});
test('logout-all and password change invalidate local handle on success, denied or ambiguous outcome',async()=>{
 for(const action of ['logoutAll','changePassword'])for(const mode of ['normal','securityDenied','securityOffline']){
  const f=fixture(),h=await login(f),body=action==='logoutAll'?{}:{currentPassword:'old fixture password',newPassword:'new fixture password'};
  const count=f.calls.length;
  assert.equal((await f.service[action](headers({...h,'x-csrf-token':newHandle()}),body)).status,403);
  assert.equal(f.calls.length,count);
  f.mode=mode;
  const result=await f.service[action](headers(h),body);
  assert.equal(result.status,mode==='normal'?200:mode==='securityDenied'?401:503);
  assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:mode==='normal',requiresLogin:true});
  assert.match(result.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal((await f.service.session(headers(h))).status,401);
  assert.doesNotMatch(JSON.stringify(result),/fixture password|private security diagnostic/);
 }
});
test('invalid password input never dispatches or clears a live session',async()=>{
 const f=fixture(),h=await login(f),count=f.calls.length;
 assert.equal((await f.service.changePassword(headers(h),{currentPassword:'same',newPassword:'same'})).status,400);
 assert.equal(f.calls.length,count);
 assert.equal((await f.service.session(headers(h))).status,200);
});

test('Web Google unlink requires retained password and CSRF, confirms exact owner and ends local session',async()=>{
 for(const mode of ['normal','securityDenied','securityOffline','wrongOwner']){
  const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),body={password:'fixture password'},count=f.calls.length;
  assert.equal((await f.service.unlinkGoogle(headers({...h,'x-csrf-token':newHandle()}),body)).status,403);
  assert.equal((await f.service.unlinkGoogle(headers(h),{password:''})).status,400);
  assert.equal((await f.service.unlinkGoogle(headers(h),{...body,userId:randomUUID()})).status,400);
  assert.equal(f.calls.length,count);
  f.mode=mode;
  const result=await f.service.unlinkGoogle(headers(h),body);
  assert.equal(result.status,mode==='normal'?200:mode==='securityDenied'?401:503);
  assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:mode==='normal',requiresLogin:true});
  assert.match(result.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal((await f.service.session(headers(h))).status,401);
 }
 const off=fixture(),h=await login(off),count=off.calls.length;
 assert.equal((await off.service.unlinkGoogle(headers(h),{password:'fixture password'})).status,503);
 assert.equal(off.calls.length,count);
});

async function beginLink(f,h){
 const result=await f.service.linkGoogleBegin(headers(h),{password:'fixture password'});
 assert.equal(result.status,200);assert.deepEqual(Object.keys(result.body),['authorizationUrl']);
 assert.match(result.headers['Set-Cookie'],/^__Host-smart_collection_google_link=/);
 const cookie=result.headers['Set-Cookie'].split(';')[0],state=new URL(result.body.authorizationUrl).searchParams.get('state');
 return {h:{...h,cookie:h.cookie+'; '+cookie},cookie,state,url:'/api/web/security/link-google/callback?state='+state+'&code=fixture-code'};
}
test('Google link uses isolated callback, captured once, exact cookie/CSRF and explicit finish',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),count=f.calls.length;
 assert.equal((await f.service.linkGoogleBegin(headers({...h,'x-csrf-token':newHandle()}),{password:'fixture password'})).status,403);
 assert.equal(f.calls.length,count);
 const link=await beginLink(f,h);
 assert.equal((await f.service.linkGoogleFinish(headers(link.h),{})).status,409);
 assert.equal(f.service.googleCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?google=failed');
 assert.equal(f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),link.url+'&state='+link.state).headers.Location,'/?linkGoogle=failed');
 assert.equal(f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkGoogle=return');
 assert.equal(f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkGoogle=failed');
 assert.equal((await f.service.linkGoogleFinish(headers({...link.h,origin:'https://evil.test'}),{})).status,403);
 const other=await login(f);
 assert.equal((await f.service.linkGoogleFinish(headers({...other,cookie:other.cookie+'; '+link.cookie}),{})).status,409);
 // Restore a fresh fixture for success; the other login changes the mock pair.
 const g=fixture('fixture.apps.googleusercontent.com'),gh=await login(g),good=await beginLink(g,gh);
 assert.equal(g.service.linkGoogleCallback(new Headers({cookie:good.cookie}),good.url).headers.Location,'/?linkGoogle=return');
 const result=await g.service.linkGoogleFinish(headers(good.h),{});
 assert.equal(result.status,200);assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:true,requiresLogin:true});
 assert.equal(result.headers['Set-Cookie'].length,2);assert.ok(result.headers['Set-Cookie'].every(v=>v.includes('Max-Age=0')));
 assert.equal((await g.service.linkGoogleFinish(headers(good.h),{})).status,401);
});
test('Google link cancellation does not revoke current session; rotation cannot move a pending grant',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),link=await beginLink(f,h);
 const url='/api/web/security/link-google/callback?state='+link.state+'&error=access_denied';
 assert.equal(f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),url).headers.Location,'/?linkGoogle=return');
 assert.deepEqual((await f.service.linkGoogleFinish(headers(link.h),{})).body,{cancelled:true});
 assert.equal((await f.service.session(headers(h))).status,200);
 const g=fixture('fixture.apps.googleusercontent.com'),gh=await login(g);
 g.time=start+600000;const pending=await beginLink(g,gh);
 assert.equal(g.service.linkGoogleCallback(new Headers({cookie:pending.cookie}),pending.url).headers.Location,'/?linkGoogle=return');
 g.time=start+875000;assert.equal((await g.service.session(headers(gh))).status,200);assert.equal(g.refreshes,1);
 const before=g.calls.length;
 assert.equal((await g.service.linkGoogleFinish(headers(pending.h),{})).status,409);
 assert.equal(g.calls.length,before);
});
test('Google link ambiguous exchange or invalid returned owner invalidates local session without retry',async()=>{
 for(const mode of ['securityOffline','securityDenied','wrongOwner']){
  const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),link=await beginLink(f,h);
  f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),link.url);
  f.mode=mode;const result=await f.service.linkGoogleFinish(headers(link.h),{});
  assert.equal(result.status,mode==='securityDenied'?401:503);
  assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:false,requiresLogin:true});
  assert.equal((await f.service.session(headers(h))).status,401);
  assert.equal(f.calls.filter(v=>v.endsWith('/link/google/complete')).length,1);
 }
});

async function beginMail(f,h){
 const result=await f.service.linkEmailBegin(headers(h),{email:'New@Example.test'});
 assert.equal(result.status,200);assert.deepEqual(Object.keys(result.body),['authorizationUrl']);
 assert.match(result.headers['Set-Cookie'],/^__Host-smart_collection_email_link=/);
 const cookie=result.headers['Set-Cookie'].split(';')[0],state=new URL(result.body.authorizationUrl).searchParams.get('state');
 return {cookie,state,h:{...h,cookie:h.cookie+'; '+cookie},url:'/api/web/security/link-email/callback?state='+state+'&code=fixture-code'};
}
async function requestMail(f,h){
 const link=await beginMail(f,h);
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkEmail=return');
 const result=await f.service.linkEmailRequest(headers(link.h),{});
 assert.equal(result.status,202);assert.equal(result.body.email,'new@example.test');
 assert.deepEqual(Object.keys(result.body).sort(),['accepted','challengeId','email']);
 return {...link,body:{email:result.body.email,challengeId:result.body.challengeId,verificationToken:newHandle(),password:'new fixture password'}};
}
test('Email link separates callback purpose, consumes code once, binds mailbox and challenge to original session',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),link=await beginMail(f,h);
 assert.equal((await f.service.linkEmailRequest(headers(link.h),{})).status,409);
 assert.equal(f.service.linkGoogleCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkGoogle=failed');
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:link.cookie}),link.url+'&state='+link.state).headers.Location,'/?linkEmail=failed');
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkEmail=return');
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:link.cookie}),link.url).headers.Location,'/?linkEmail=failed');
 assert.equal((await f.service.linkEmailRequest(headers({...link.h,origin:'https://evil.test'}),{})).status,403);
 const sent=await f.service.linkEmailRequest(headers(link.h),{});
 assert.equal(sent.status,202);assert.match(sent.headers['Set-Cookie'],/Max-Age=0/);
 assert.equal((await f.service.linkEmailRequest(headers(link.h),{})).status,409);
 const body={email:sent.body.email,challengeId:sent.body.challengeId,verificationToken:newHandle(),password:'new fixture password'};
 assert.equal((await f.service.linkEmailActivate(headers(h),{...body,email:'other@example.test'})).status,409);
 assert.equal((await f.service.linkEmailActivate(headers(h),{...body,challengeId:newHandle()})).status,409);
 assert.equal((await f.service.linkEmailActivate(headers({...h,'x-csrf-token':newHandle()}),body)).status,403);
 f.mode='securityDenied';assert.deepEqual((await f.service.linkEmailActivate(headers(h),body)).body,{error:'verification_rejected'});
 f.mode='normal';const done=await f.service.linkEmailActivate(headers(h),body);
 assert.deepEqual(done.body,{signedOut:true,remoteConfirmed:true,requiresLogin:true});
 assert.equal((await f.service.session(headers(h))).status,401);
 assert.equal(f.calls.filter(p=>p.endsWith('/link/email/request')).length,1);
});
test('Email mailbox challenge cannot move to new session or survive rotation; ambiguous activation signs out',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),link=await requestMail(f,h),other=await login(f);
 const count=f.calls.length;assert.equal((await f.service.linkEmailActivate(headers(other),link.body)).status,409);assert.equal(f.calls.length,count);
 const g=fixture('fixture.apps.googleusercontent.com'),gh=await login(g),pending=await requestMail(g,gh);
 g.time=start+875000;assert.equal((await g.service.session(headers(gh))).status,200);assert.equal(g.refreshes,1);
 assert.equal((await g.service.linkEmailActivate(headers(gh),pending.body)).status,409);
 for(const mode of ['securityOffline','wrongOwner']){
  const k=fixture('fixture.apps.googleusercontent.com'),kh=await login(k),proof=await requestMail(k,kh);
  k.mode=mode;const result=await k.service.linkEmailActivate(headers(kh),proof.body);
  assert.equal(result.status,503);assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:false,requiresLogin:true});
  assert.equal((await k.service.session(headers(kh))).status,401);
 }
});
test('Email link cancellation and unconfirmed mail do not create a continuation',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),link=await beginMail(f,h);
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:link.cookie}),'/api/web/security/link-email/callback?state='+link.state+'&error=access_denied').headers.Location,'/?linkEmail=return');
 assert.deepEqual((await f.service.linkEmailRequest(headers(link.h),{})).body,{cancelled:true});
 const retry=await beginMail(f,h);f.service.linkEmailCallback(new Headers({cookie:retry.cookie}),retry.url);
 f.mode='mailOffline';assert.equal((await f.service.linkEmailRequest(headers(retry.h),{})).status,503);
 assert.equal((await f.service.linkEmailActivate(headers(h),{email:'new@example.test',challengeId:newHandle(),verificationToken:newHandle(),password:'new fixture password'})).status,409);
});

async function beginUnlink(f,h){
 const result=await f.service.unlinkEmailBegin(headers(h),{});
 assert.equal(result.status,200);assert.deepEqual(Object.keys(result.body),['authorizationUrl']);
 assert.match(result.headers['Set-Cookie'],/^__Host-smart_collection_email_unlink=/);
 const cookie=result.headers['Set-Cookie'].split(';')[0],state=new URL(result.body.authorizationUrl).searchParams.get('state');
 return {cookie,state,h:{...h,cookie:h.cookie+'; '+cookie},url:'/api/web/security/unlink-email/callback?state='+state+'&code=fixture-code'};
}
test('Email unlink requires separate captured callback, exact cookie and CSRF; success discards session',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),count=f.calls.length;
 assert.equal((await f.service.unlinkEmailBegin(headers({...h,'x-csrf-token':newHandle()}),{})).status,403);
 assert.equal((await f.service.unlinkEmailBegin(headers(h),{userId:randomUUID()})).status,400);
 assert.equal(f.calls.length,count);
 const unlink=await beginUnlink(f,h);
 assert.equal((await f.service.unlinkEmailFinish(headers(unlink.h),{})).status,409);
 assert.equal(f.service.linkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url).headers.Location,'/?linkEmail=failed');
 assert.equal(f.service.unlinkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url+'&state='+unlink.state).headers.Location,'/?unlinkEmail=failed');
 assert.equal(f.service.unlinkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url).headers.Location,'/?unlinkEmail=return');
 assert.equal(f.service.unlinkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url).headers.Location,'/?unlinkEmail=failed');
 assert.equal((await f.service.unlinkEmailFinish(headers({...unlink.h,origin:'https://evil.test'}),{})).status,403);
 const result=await f.service.unlinkEmailFinish(headers(unlink.h),{});
 assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:true,requiresLogin:true});
 assert.equal(result.status,200);assert.equal(result.headers['Set-Cookie'].length,2);
 assert.ok(result.headers['Set-Cookie'].every(v=>v.includes('Max-Age=0')));
 assert.equal((await f.service.unlinkEmailFinish(headers(unlink.h),{})).status,401);
 assert.equal(f.calls.filter(v=>v.endsWith('/unlink/email/complete')).length,1);
});
test('Email unlink cannot transfer to another session or rotate proof; cancellation preserves login',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),unlink=await beginUnlink(f,h);
 f.service.unlinkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url);
 const other=await login(f),before=f.calls.length;
 assert.equal((await f.service.unlinkEmailFinish(headers({...other,cookie:other.cookie+'; '+unlink.cookie}),{})).status,409);
 assert.equal(f.calls.length,before);
 const g=fixture('fixture.apps.googleusercontent.com'),gh=await login(g);g.time=start+600000;
 const pending=await beginUnlink(g,gh);
 g.service.unlinkEmailCallback(new Headers({cookie:pending.cookie}),pending.url);
 g.time=start+875000;assert.equal((await g.service.session(headers(gh))).status,200);
 assert.equal(g.refreshes,1);const count=g.calls.length;
 assert.equal((await g.service.unlinkEmailFinish(headers(pending.h),{})).status,409);assert.equal(g.calls.length,count);
 const k=fixture('fixture.apps.googleusercontent.com'),kh=await login(k),cancel=await beginUnlink(k,kh);
 assert.equal(k.service.unlinkEmailCallback(new Headers({cookie:cancel.cookie}),'/api/web/security/unlink-email/callback?state='+cancel.state+'&error=access_denied').headers.Location,'/?unlinkEmail=return');
 assert.deepEqual((await k.service.unlinkEmailFinish(headers(cancel.h),{})).body,{cancelled:true});
 assert.equal((await k.service.session(headers(kh))).status,200);
});
test('Email unlink rejected or ambiguous completion invalidates local session without retry',async()=>{
 for(const mode of ['securityDenied','securityOffline','wrongOwner']){
  const f=fixture('fixture.apps.googleusercontent.com'),h=await login(f),unlink=await beginUnlink(f,h);
  f.service.unlinkEmailCallback(new Headers({cookie:unlink.cookie}),unlink.url);
  f.mode=mode;const result=await f.service.unlinkEmailFinish(headers(unlink.h),{});
  assert.equal(result.status,mode==='securityDenied'?401:503);
  assert.deepEqual(result.body,{signedOut:true,remoteConfirmed:false,requiresLogin:true});
  assert.equal((await f.service.session(headers(h))).status,401);
  assert.equal(f.calls.filter(v=>v.endsWith('/unlink/email/complete')).length,1);
 }
});

test('Email login supersedes captured Google login proof even on bad password',async()=>{
 for(const mode of ['normal','invalidLogin']){
  const f=fixture('fixture.apps.googleusercontent.com');
  const begun=await f.service.googleBegin(headers(),{}),cookie=begun.headers['Set-Cookie'].split(';')[0],state=new URL(begun.body.authorizationUrl).searchParams.get('state');
  assert.equal(f.service.googleCallback(new Headers({cookie}),'/api/web/google/callback?state='+state+'&code=fixture-code').headers.Location,'/?google=return');
  f.mode=mode;
  const result=await f.service.login(headers({cookie}),credentials);
  assert.equal(result.status,mode==='normal'?200:401);
  if(mode==='normal')assert.match(result.headers['Set-Cookie'][1],/Max-Age=0/);
  assert.equal((await f.service.googleFinish(headers({cookie}),{})).status,401);
  assert.equal(f.calls.filter(v=>v.endsWith('/web/google/complete')).length,0);
 }
});
test('logout invalidates pending Google attempt even when it was not sent during Email login',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),begun=await f.service.googleBegin(headers(),{}),cookie=begun.headers['Set-Cookie'].split(';')[0],state=new URL(begun.body.authorizationUrl).searchParams.get('state');
 const h=await login(f);
 const result=await f.service.logout(headers({...h,cookie:h.cookie+'; '+cookie}),{});
 assert.equal(result.status,200);assert.match(result.headers['Set-Cookie'][1],/Max-Age=0/);
 assert.equal(f.service.googleCallback(new Headers({cookie}),'/api/web/google/callback?state='+state+'&code=fixture-code').headers.Location,'/?google=failed');
});
test('simultaneous Email login and Google finish with same attempt cookie reject competing operation',async()=>{
 const f=fixture('fixture.apps.googleusercontent.com'),begun=await f.service.googleBegin(headers(),{}),cookie=begun.headers['Set-Cookie'].split(';')[0],state=new URL(begun.body.authorizationUrl).searchParams.get('state');
 f.service.googleCallback(new Headers({cookie}),'/api/web/google/callback?state='+state+'&code=fixture-code');
 const [first,second]=await Promise.all([f.service.login(headers({cookie}),credentials),f.service.googleFinish(headers({cookie}),{})]);
 assert.equal(first.status,200);assert.equal(second.status,409);
 assert.equal(f.calls.filter(v=>v.endsWith('/web/google/complete')).length,0);
});

test('all-session logout and password change discard a pending Google login proof',async()=>{
 for(const action of ['logoutAll','changePassword'])for(const mode of ['normal','securityOffline']){
  const f=fixture('fixture.apps.googleusercontent.com');
  const begun=await f.service.googleBegin(headers(),{}),cookie=begun.headers['Set-Cookie'].split(';')[0],state=new URL(begun.body.authorizationUrl).searchParams.get('state');
  const h=await login(f),url='/api/web/google/callback?state='+state+'&code=fixture-code';
  assert.equal(f.service.googleCallback(new Headers({cookie}),url).headers.Location,'/?google=return');
  const body=action==='logoutAll'?{}:{currentPassword:'old fixture password',newPassword:'new fixture password'};
  const browserHeaders=headers({...h,cookie:h.cookie+'; '+cookie});
  f.mode=mode;
  const result=await f.service[action](browserHeaders,body);
  assert.equal(result.status,mode==='normal'?200:503);
  assert.ok(result.headers['Set-Cookie'].every(v=>v.includes('Max-Age=0')));
  assert.equal(result.headers['Set-Cookie'].length,2);
  assert.equal((await f.service.googleFinish(headers({cookie}),{})).status,401);
  assert.equal(f.calls.filter(v=>v.endsWith('/web/google/complete')).length,0);
 }
});

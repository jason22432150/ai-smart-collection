import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {newHandle,COOKIE_NAME} from '../apps/web/server/lib/web-auth-policy.mjs';
import {createWebAuthService} from '../apps/web/server/lib/web-auth-service.mjs';
const origin='https://web.example.test',api='https://api.example.test';
const start=Date.parse('2026-01-01T00:00:00Z');
function fixture(){
 let now=start,mode='normal',pair,refreshes=0;
 const userId=randomUUID(),family=randomUUID(),calls=[];
 const mint=()=>({userId,sessionId:randomUUID(),refreshFamilyId:family,accessToken:'eyJ.fixture.'+newHandle(),refreshToken:newHandle(),expiresAt:new Date(now+86400000).toISOString(),accessExpiresAt:new Date(now+900000).toISOString(),confirmBy:new Date(now+300000).toISOString()});
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 const http=async(url,options)=>{
  const path=url.slice(api.length);assert.ok(url.startsWith(api+'/api/v1/'));
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  for(const k of ['Cookie','Origin','X-Forwarded-For','X-CSRF-Token'])assert.equal(options.headers[k],undefined);
  const body=options.body===undefined?undefined:JSON.parse(options.body);
  calls.push(path);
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
 const service=createWebAuthService({publicOrigin:origin,apiOrigin:api,http,now:()=>now});
 return {service,calls,get pair(){return pair;},get refreshes(){return refreshes;},set time(v){now=v;},set mode(v){mode=v;}};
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

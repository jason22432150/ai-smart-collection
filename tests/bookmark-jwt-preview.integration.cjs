'use strict';
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,randomUUID,generateKeyPairSync,createPrivateKey}=require('node:crypto');
const {Pool}=require('pg');
const {createAccessTokenService}=require('./apps/api/dist/auth-access-token.cjs');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {createSessionManager}=require('./apps/api/dist/auth-session-manager.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const {readAuthMode,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID}=require('./apps/api/dist/auth-mode.js');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='acl_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const env={...process.env,NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(keys.privateKey).toString('base64'),PORT:'3101'};
const demo=env.DEMO_BEARER_TOKEN;delete env.DEMO_BEARER_TOKEN;
const tokens=createAccessTokenService({pool,limiter:{check:async()=>({allowed:true})},issuer:PREVIEW_ISSUER,audience:PREVIEW_AUDIENCE,activeKid:PREVIEW_KID,privateKey:keys.privateKey,publicKeys:{[PREVIEW_KID]:keys.publicKey}});
const manager=createSessionManager({pool,accessTokens:tokens,limiter:{check:async()=>({allowed:true})}});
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
// A real HTTP request waits on the account lock after signature verification.
// Poll PostgreSQL rather than guessing with sleeps; fail if no waiter appears.
async function waitBlocked(pid){
 const deadline=Date.now()+1500;
 while(Date.now()<deadline){
  const q=await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE 'SELECT id FROM auth_users WHERE id=%FOR UPDATE%'",[pid]);
  if(q.rowCount)return;
  await new Promise(r=>setTimeout(r,20));
 }
 throw Error('expected account lock waiter not observed');
}
async function revokeDuringRequest(session,url){
 await tokens.verify(session.accessToken); // avoid initial delivery confirmation locking first
 const c=await pool.connect();let pending;
 try{
  await c.query('BEGIN');
  await c.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[session.userId]);
  const pid=(await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  pending=request(session.accessToken,{url,clientRequestId:'revocation-race'}).then(v=>({v}),e=>({e}));
  await waitBlocked(pid);
  // Model the committed state transition used by logout/refresh/suspension.
  await c.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',[session.sessionId]);
  await c.query('COMMIT');
  const result=await pending;if(result.e)throw result.e;assert.equal(result.v.status,401);
  assert.equal((await pool.query('SELECT id FROM bookmarks WHERE owner_id=$1 AND canonical_url=$2',[session.userId,url])).rowCount,0);
  assert.equal((await pool.query("SELECT bookmark_id FROM bookmark_ingest_requests WHERE owner_id=$1 AND client_request_id='revocation-race'",[session.userId])).rowCount,0);
 }finally{try{await c.query('ROLLBACK');}finally{c.release();}if(pending)await pending;}
}
async function forged(session,overrides={}){
 const {SignJWT}=await import('jose'),now=Math.floor(Date.now()/1000);
 const {sid=session.sessionId,sub=session.userId,iss=PREVIEW_ISSUER,aud=PREVIEW_AUDIENCE,iat=now,exp=now+60}=overrides;
 return new SignJWT({sid}).setProtectedHeader({alg:'ES256',typ:'at+jwt',kid:PREVIEW_KID}).setSubject(sub).setIssuer(iss).setAudience(aud).setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(exp).sign(createPrivateKey(keys.privateKey));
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
 // Independently scoped concurrent retries must return precisely one row per owner.
 const parallelBody={url:url+'/parallel',clientRequestId:'parallel-id'};
 const parallel=await Promise.all([a,b,a,b,a,b].map(s=>request(s.accessToken,parallelBody)));
 assert.ok(parallel.every(v=>v.status===201));
 const payloads=await Promise.all(parallel.map(v=>v.json()));
 for(const indices of [[0,2,4],[1,3,5]]){
  assert.equal(new Set(indices.map(i=>payloads[i].data.id)).size,1);
  assert.equal(indices.filter(i=>payloads[i].alreadySaved===false).length,1);
 }
 assert.notEqual(payloads[0].data.id,payloads[1].data.id);
 // Positive control: the fixture signer must produce an otherwise valid token.
 assert.equal((await request(await forged(a))).status,200);
 const now=Math.floor(Date.now()/1000);
 for(const wrong of [{sub:b.userId},{sid:b.sessionId},{sid:randomUUID()},{iss:'wrong-issuer'},{aud:'wrong-audience'},{iat:now-120,exp:now-1}]){
  assert.equal((await request(await forged(a,wrong))).status,401);
 }
 const aList=await (await request(a.accessToken,undefined,'?owner_id='+b.userId)).json();
 assert.deepEqual(new Set(aList.data.map(x=>x.id)),new Set([x.data.id,payloads[0].data.id]));
 assert.deepEqual(new Set((await (await request(b.accessToken)).json()).data.map(x=>x.id)),new Set([y.data.id,payloads[1].data.id]));
 // More than one page, exact timestamp ties and microsecond differences.
 await pool.query("INSERT INTO bookmarks(owner_id,original_url,canonical_url,created_at) SELECT $1,$2||g::text,$2||g::text,'2026-01-01T00:00:00.123456Z'::timestamptz + (g % 2) * interval '1 microsecond' FROM generate_series(1,105) g",[a.userId,url+'/page-']);
 const expected=(await pool.query('SELECT id FROM bookmarks WHERE owner_id=$1 ORDER BY created_at DESC,id DESC',[a.userId])).rows.map(r=>r.id);
 let after=null,received=[],pages=0;
 do{
  const res=await request(a.accessToken,undefined,'?limit=100'+(after?'&after='+after:''));
  assert.equal(res.status,200);const page=await res.json();assert.ok(page.data.length<=100);
  received.push(...page.data.map(r=>r.id));pages++;assert.ok(pages<=3);
  if(page.nextCursor!==null)assert.equal(page.nextCursor,page.data.at(-1).id);
  after=page.nextCursor;
 }while(after!==null);
 assert.equal(pages,2);assert.deepEqual(received,expected);
 for(const cursor of [y.data.id,randomUUID(),'not-a-uuid']){
  const res=await request(a.accessToken,undefined,'?after='+encodeURIComponent(cursor));
  assert.equal(res.status,400);assert.equal((await res.json()).message,'invalid cursor');
 }
 const final=await (await request(a.accessToken,undefined,'?after='+expected.at(-1))).json();
 assert.deepEqual(final,{data:[],nextCursor:null});
 assert.equal((await request(a.accessToken,undefined,'?after='+expected[0]+'&after='+expected[1])).status,400);
 // Real refresh and logout invalidate the old exact sid; no successor fallback.
 const rotated=await tokens.refresh({refreshToken:b.refreshToken,clientIp});
 assert.equal((await request(b.accessToken)).status,401);
 assert.equal((await request(rotated.accessToken)).status,200);
 await manager.logoutCurrent({accessToken:rotated.accessToken,clientIp});
 assert.equal((await request(rotated.accessToken,{url:url+'/logout'})).status,401);
 const race=await user('race');await revokeDuringRequest(race,url+'/race');
 const safe=await user('safe');
 // Hold the lock long enough to hit the request transaction lock timeout.
 await tokens.verify(safe.accessToken);
 const held=await pool.connect();
 try{
  await held.query('BEGIN');await held.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[safe.userId]);
  const unavailable=await request(safe.accessToken,{url:url+'/timeout'});
  assert.equal(unavailable.status,503);
  assert.equal((await unavailable.json()).message,'Service Unavailable');
 }finally{await held.query('ROLLBACK');held.release();}
 assert.equal((await request(safe.accessToken)).status,200);
 await suspendAccount(pool,a.userId);
 assert.equal((await request(a.accessToken)).status,401);assert.equal((await request(a.accessToken,{url:url+'/blocked'})).status,401);
 assert.equal((await request(safe.accessToken)).status,200);
 const rows=await pool.query('SELECT owner_id,id FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);
 // Verify exact owner/ID pairs, including every pagination fixture, and no writes from denied operations.
 const expectedPairs=[...expected.map(id=>a.userId+':'+id),b.userId+':'+y.data.id,b.userId+':'+payloads[1].data.id].sort();
 assert.equal(expected.length,107);
 assert.equal(rows.rowCount,109);
 assert.deepEqual(rows.rows.map(v=>v.owner_id+':'+v.id).sort(),expectedPairs);
 console.log('AUTH-05c PASS: JWT preview, owner isolation, parallel retries, signed invalid claims, rotation, logout, locked revocation race, timeout and suspension.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-05c FAIL:',e.name,e.message);process.exitCode=1;}finally{
 if(child&&child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await ended;clearTimeout(timer);}
 try{await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();
}})();

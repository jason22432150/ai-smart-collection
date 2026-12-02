import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createAuthClient,createSessionManager} from '../apps/mobile/src/auth-client.ts';
import {createAccountStore,accountScope} from '../apps/mobile/src/account-store.ts';
import {createAccountCollection} from '../apps/mobile/src/account-sync.ts';
import {normalizeSharedUrl} from '../apps/mobile/src/share-utils.ts';
const origin='https://example.test',a=randomUUID(),b=randomUUID(),start=Date.parse('2026-01-01T00:00:00Z');
function fixture(){
 let raw=null,now=start,owner=a,mode='success',onUpload=null,issued,refreshCount=0,remoteRows=[],onDownload=null;
 const db=new DatabaseSync(':memory:'),calls=[],downloads=[];
 const adapter={execAsync:async s=>{db.exec(s);},runAsync:async(s,...p)=>({changes:Number(db.prepare(s).run(...p).changes)}),getAllAsync:async(s,...p)=>db.prepare(s).all(...p)};
 function pair(userId,family=randomUUID()){return {userId,sessionId:randomUUID(),refreshFamilyId:family,accessToken:'eyJ.test.'+randomBytes(12).toString('hex'),refreshToken:randomBytes(32).toString('base64url'),expiresAt:new Date(now+86400000).toISOString(),accessExpiresAt:new Date(now+900000).toISOString(),confirmBy:new Date(now+300000).toISOString()};}
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
 const http=async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(url.startsWith(origin+'/api/v1/'));
  const path=url.split('/api/v1/')[1],body=opts.body?JSON.parse(opts.body):undefined;
  if(path==='auth/login'){issued=pair(owner);return json(issued);}
  if(path==='auth/refresh'){refreshCount++;assert.equal(raw,null);issued=pair(issued.userId,issued.refreshFamilyId);return json(issued);}
  assert.equal(opts.headers.Authorization,'Bearer '+issued.accessToken);
  if(path==='me')return json({data:{userId:issued.userId,username:'fixture',email:null,providers:['GOOGLE']}});
  if(path==='auth/logout')return json({accepted:true});
  if(path.startsWith('bookmarks?limit=100')){
   assert.equal(opts.method,'GET');assert.equal(opts.body,undefined);downloads.push(issued.userId);
   if(onDownload)await onDownload();
   if(mode==='offline')throw Error('private network error');
   if(mode==='unauthorized')return json({},401);
   const after=new URL(url).searchParams.get('after');
   const offset=after===null?0:remoteRows.findIndex(r=>r.id===after)+1;
   const data=remoteRows.slice(offset,offset+100);
   if(mode==='badCursor')return json({data,nextCursor:randomUUID()});
   return json({data,nextCursor:offset+100<remoteRows.length?data.at(-1).id:null});
  }
  if(path==='bookmarks'){
   calls.push({owner:issued.userId,body});
   if(onUpload)await onUpload();
   if(mode==='offline')throw Error('private network diagnostic');
   if(mode==='unauthorized')return json({},401);
   if(mode==='conflict')return json({},409);
   if(mode==='malformed')return json({data:{id:randomUUID(),canonicalUrl:'https://wrong.test/'},alreadySaved:false},201);
   return json({data:{id:randomUUID(),canonicalUrl:normalizeSharedUrl(body.url)},alreadySaved:false},201);
  }
  throw Error('unexpected route');
 };
 const manager=createSessionManager(createAuthClient(origin,{http}),{read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}},()=>now);
 const open=async(o,s)=>createAccountStore(adapter,accountScope(o,s.userId),normalizeSharedUrl,async()=>randomBytes(32).toString('base64url'));
 return {manager,collection:createAccountCollection(manager,open),open,calls,downloads,set remoteRows(v){remoteRows=v;},set onDownload(v){onDownload=v;},close:()=>db.close(),set owner(v){owner=v;},set mode(v){mode=v;},set time(v){now=v;},set onUpload(v){onUpload=v;},get refreshCount(){return refreshCount;},get raw(){return raw;}};
}
test('account sync retains stable request ID on retry and safe error code',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  await f.collection.queue(s,'https://example.org/a?utm_source=test');const before=(await f.collection.list(s))[0];
  f.mode='offline';assert.equal((await f.collection.sync(s)).stopped,'NETWORK');
  assert.equal((await f.collection.list(s))[0].errorMessage,'NETWORK');
  f.mode='success';assert.equal((await f.collection.sync(s)).done,1);
  assert.equal((await f.collection.list(s))[0].state,'SYNCED');
  assert.deepEqual(f.calls.map(c=>c.body.clientRequestId),[before.id,before.id]);
  assert.deepEqual(Object.keys(f.calls[0].body).sort(),['clientRequestId','url']);
 }finally{f.close();}
});
test('local offline access does not rotate; upload rotates same owner only',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');f.time=start+910000;
  await f.collection.queue(s,'https://example.org/a');assert.equal((await f.collection.list(s)).length,1);assert.equal(f.refreshCount,0);
  const result=await f.collection.sync(s);assert.equal(result.done,1);assert.equal(f.refreshCount,1);assert.notEqual(result.session.sessionId,s.sessionId);
  await assert.rejects(f.collection.list(s),/signed_out/);
  assert.equal((await f.collection.list(result.session))[0].state,'SYNCED');
 }finally{f.close();}
});
test('logout during upload stops next row; stale account and later same-owner login cannot dispatch',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  await f.collection.queue(s,'https://example.org/a');await f.collection.queue(s,'https://example.org/b');
  let enter,release;const entered=new Promise(r=>{enter=r;}),gate=new Promise(r=>{release=r;});
  f.onUpload=async()=>{enter();await gate;};
  const syncing=f.collection.sync(s);const stopped=assert.rejects(syncing,/signed_out/);await entered;
  const logout=f.manager.logout();release();await logout;await stopped;assert.equal(f.calls.length,1);
  f.onUpload=null;f.owner=b;const other=await f.manager.signIn('b@example.test','password');
  await assert.rejects(f.collection.sync(s),/signed_out/);assert.equal((await f.collection.list(other)).length,0);
  await f.manager.logout();f.owner=a;const same=await f.manager.signIn('a@example.test','password');
  await assert.rejects(f.collection.queue(s,'https://example.org/stale'),/signed_out/);
  assert.equal((await f.collection.list(same)).length,2);
  assert.equal((await f.collection.list(same)).filter(r=>r.state==='QUEUED').length,1);
 }finally{f.close();}
});
test('401 clears credentials; conflict and mismatched response never mark synced',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');await f.collection.queue(s,'https://example.org/a');
  f.mode='conflict';assert.equal((await f.collection.sync(s)).failed,1);assert.equal((await f.collection.list(s))[0].errorMessage,'CONFLICT');
  f.mode='malformed';assert.equal((await f.collection.sync(s)).stopped,'UNAVAILABLE');assert.equal((await f.collection.list(s))[0].state,'QUEUED');
  f.mode='unauthorized';const result=await f.collection.sync(s);assert.equal(result.stopped,'UNAUTHORIZED');assert.equal(result.session,null);assert.equal(f.raw,null);
  await assert.rejects(f.collection.list(s),/signed_out/);
  const again=await f.manager.signIn('a@example.test','password');assert.equal((await f.collection.list(again))[0].errorMessage,'UNAUTHORIZED');
 }finally{f.close();}
});
test('mismatched store scope is rejected before local access or upload',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  const wrong=createAccountCollection(f.manager,async(o,v)=>f.open(o,{...v,userId:b}));
  await assert.rejects(wrong.list(s),/account_scope_mismatch/);
  await assert.rejects(wrong.sync(s),/account_scope_mismatch/);assert.equal(f.calls.length,0);
 }finally{f.close();}
});

test('share batch is scoped to the exact confirmed session and persists offline without upload',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');f.time=start+910000;
  await f.collection.queueMany(s,['https://example.org/share-a','https://example.org/share-b','https://example.org/share-a']);
  assert.equal((await f.collection.list(s)).length,2);assert.equal(f.calls.length,0);assert.equal(f.refreshCount,0);
  await f.manager.logout();f.owner=b;const other=await f.manager.signIn('b@example.test','password');
  await assert.rejects(f.collection.queueMany(s,['https://example.org/old']),/signed_out/);
  assert.equal((await f.collection.list(other)).length,0);
  await assert.rejects(f.collection.queueMany(other,[]),/invalid_share_count/);
  await assert.rejects(f.collection.queueMany(other,Array(21).fill('https://example.org/a')),/invalid_share_count/);
  assert.equal(f.calls.length,0);
 }finally{f.close();}
});

test('partial share write preserves durable prefix, retry deduplicates, other account sees nothing',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');const urls=['https://example.org/first','https://example.org/second'];
  let n=0;
  const failing=createAccountCollection(f.manager,async(o,v)=>{
   const real=await f.open(o,v);
   return {...real,queue:async(url)=>{if(++n===2)throw Error('SQLITE_FULL');await real.queue(url);}};
  });
  await assert.rejects(failing.queueMany(s,urls),/SQLITE_FULL/);
  const prefix=await f.collection.list(s);assert.equal(prefix.length,1);
  await f.collection.queueMany(s,urls);const rows=await f.collection.list(s);assert.equal(rows.length,2);assert.ok(rows.some(r=>r.id===prefix[0].id));assert.equal(f.calls.length,0);
  await f.manager.logout();f.owner=b;const other=await f.manager.signIn('b@example.test','password');
  assert.equal((await f.collection.list(other)).length,0);
  await assert.rejects(f.collection.queueMany(s,urls),/signed_out/);
 }finally{f.close();}
});

function remoteBookmark(url){return {id:randomUUID(),originalUrl:url,canonicalUrl:normalizeSharedUrl(url),createdAt:new Date(start).toISOString()};}
test('download uses authenticated scope, retains queued local copy and never uploads',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  await f.collection.queue(s,'https://example.org/local');
  const local=(await f.collection.list(s))[0];
  f.remoteRows=[remoteBookmark('https://example.org/local'),remoteBookmark('https://example.org/from-other-device')];
  const first=await f.collection.download(s);assert.equal(first.inserted,1);assert.equal(first.retained,1);assert.equal(first.error,null);
  assert.deepEqual((await f.collection.list(s)).find(r=>r.id===local.id),local);
  assert.equal((await f.collection.download(s)).inserted,0);
  assert.equal(f.calls.length,0);assert.deepEqual(f.downloads,[a,a]);
  await f.manager.logout();f.owner=b;const other=await f.manager.signIn('b@example.test','password');
  await assert.rejects(f.collection.download(s),/signed_out/);assert.equal((await f.collection.list(other)).length,0);
 }finally{f.close();}
});
test('malformed entire download is rejected before writes; 401 clears session',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  const good=remoteBookmark('https://example.org/good');
  f.remoteRows=[good,{...remoteBookmark('https://example.org/bad'),canonicalUrl:'https://wrong.test/'}];
  assert.equal((await f.collection.download(s)).error,'UNAVAILABLE');assert.deepEqual(await f.collection.list(s),[]);
  f.remoteRows=Array.from({length:100},(_,i)=>remoteBookmark('https://example.org/'+i));
  assert.equal((await f.collection.download(s)).mayHaveMore,false);
  f.mode='unauthorized';assert.equal((await f.collection.download(s)).error,'UNAUTHORIZED');assert.equal(f.manager.snapshot(),null);assert.equal(f.raw,null);
 }finally{f.close();}
});
test('download rotation binds successor; logout during download cannot write into next account',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');f.time=start+910000;
  f.remoteRows=[remoteBookmark('https://example.org/remote')];
  let enter,release;const entered=new Promise(r=>{enter=r;}),gate=new Promise(r=>{release=r;});
  f.onDownload=async()=>{enter();await gate;};
  const pending=f.collection.download(s);await entered;
  const logout=f.manager.logout();release();const result=await pending;await logout;
  assert.equal(result.inserted,1);assert.equal(f.refreshCount,1);
  f.onDownload=null;f.owner=b;const other=await f.manager.signIn('b@example.test','password');
  assert.deepEqual(await f.collection.list(other),[]);
  await f.manager.logout();f.owner=a;const same=await f.manager.signIn('a@example.test','password');
  assert.equal((await f.collection.list(same)).length,1);
 }finally{f.close();}
});

test('download follows server cursors across pages, stops at five and resumes exact session',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  f.remoteRows=Array.from({length:513},(_,i)=>remoteBookmark('https://example.org/page/'+i));
  const first=await f.collection.download(s);
  assert.equal(first.pages,5);assert.equal(first.inserted,500);assert.equal(first.mayHaveMore,true);assert.ok(first.continuation);
  const second=await f.collection.download(first.session,first.continuation);
  assert.equal(second.pages,1);assert.equal(second.inserted,13);assert.equal(second.continuation,null);assert.equal(second.mayHaveMore,false);
  assert.equal((await f.collection.list(s)).length,513);assert.equal(f.downloads.length,6);assert.equal(f.calls.length,0);
  await f.manager.logout();const next=await f.manager.signIn('a@example.test','password');
  await assert.rejects(f.collection.download(next,first.continuation),/stale_download_cursor/);
 }finally{f.close();}
});
test('invalid cursor response is not applied and missing earlier pages are not deleted',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  await f.collection.queue(s,'https://example.org/local');
  f.remoteRows=[remoteBookmark('https://example.org/remote')];f.mode='badCursor';
  const result=await f.collection.download(s);assert.equal(result.error,'UNAVAILABLE');assert.equal(result.inserted,0);assert.equal((await f.collection.list(s)).length,1);
 }finally{f.close();}
});
test('logout between pages prevents later HTTP dispatch and preserves completed original-owner page',async()=>{
 const f=fixture();try{
  const s=await f.manager.signIn('a@example.test','password');
  f.remoteRows=Array.from({length:101},(_,i)=>remoteBookmark('https://example.org/race/'+i));
  let enter,release;const entered=new Promise(r=>{enter=r;}),gate=new Promise(r=>{release=r;});
  f.onDownload=async()=>{enter();await gate;};
  const pending=f.collection.download(s),rejected=assert.rejects(pending,/signed_out/);
  await entered;const logout=f.manager.logout();release();await logout;await rejected;
  assert.equal(f.downloads.length,1);
  f.onDownload=null;f.owner=b;const other=await f.manager.signIn('b@example.test','password');assert.equal((await f.collection.list(other)).length,0);
  await f.manager.logout();f.owner=a;const same=await f.manager.signIn('a@example.test','password');assert.equal((await f.collection.list(same)).length,100);
 }finally{f.close();}
});

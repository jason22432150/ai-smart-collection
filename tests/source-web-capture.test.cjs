'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCaptureGrantService}=require('../apps/api/src/source-capture-grant.cjs');
const {createPublicWebTransport}=require('../apps/api/src/source-https.cjs');
const {createWebArticleCapture,createWebArticleSnapshotDraft,createWebArticleSnapshotWriter}=require('../apps/api/src/source-web-capture.cjs');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const ids=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));
const [userId,sessionId,bookmarkId]=ids;
const url='https://article.example.org/source';
async function fixture({rights=()=>true,afterDns=()=>{},responses=[{}],snapshotPolicy=null,writer=null}={}){
 let live=true,t=Date.parse('2026-01-01T00:00:00Z'),source=url,dns=0,sends=0;
 const grants=createCaptureGrantService({now:()=>t,accessTokens:{verifyDetailed:async()=>({userId,sessionId,expiresAt:Math.floor(t/1000)+900})},pool:{query:async()=>live?{rowCount:1,rows:[{canonical_url:source,expires_at:new Date(t+600000)}]}:{rowCount:0,rows:[]}}});
 const input={accessToken:'fixture',bookmarkId,operation:'INITIAL_CAPTURE',stage:'ARTICLE',approved:true};
 const issued=await grants.issue(input);
 const transport=createPublicWebTransport({resolveHost:async()=>{
  dns++;afterDns({disable:()=>live=false,change:()=>source='https://article.example.org/changed'});
  return [{address:'93.184.216.34',family:4}];
 },send(u,options,callback){
  const config=responses[sends++]??{};
  const req=new EventEmitter();req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{
   const res=Readable.from([Buffer.from(config.body??'<article><p>測試本文</p></article>')]);
   res.statusCode=config.status??200;res.headers=config.headers??{'content-type':'text/html; charset="UTF-8"'};
   res.socket={remoteAddress:'93.184.216.34'};res.complete=true;callback(res);
  });return req;
 }});
 const config={grants,transport,rightsPolicy:rights};
 const capture=writer!==null?createWebArticleSnapshotWriter({...config,...writer,snapshotPolicy,now:()=>t}):snapshotPolicy===null?createWebArticleCapture(config):createWebArticleSnapshotDraft({...config,snapshotPolicy,now:()=>t});
 return {capture,input:{...input,grant:issued.grant},counts:()=>({dns,sends}),disable:()=>live=false,advance:ms=>t+=ms};
}
test('integrates real grant, pinned transport and offline parser without storage or AI permission',async()=>{
 const f=await fixture();const result=await f.capture({...f.input,url:'https://attacker.example.org/'});
 assert.equal(result.article,'測試本文');assert.equal(result.coverage,'PARTIAL');
 assert.equal(result.persistentStorageAuthorized,false);assert.equal(result.aiProcessingAuthorized,false);
 assert.match(result.rawContentSha256,/^[0-9a-f]{64}$/);
 assert.equal(Object.hasOwn(result,'finalUrl'),false);
 assert.deepEqual(f.counts(),{dns:1,sends:1});
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});
});
test('rights must be explicitly approved before any DNS',async()=>{
 for(const rights of [()=>false,()=>({allowed:true}),()=>{throw Error('private details');}]){
  const f=await fixture({rights});await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});assert.deepEqual(f.counts(),{dns:0,sends:0});
 }
});
test('revocation or URL change during DNS blocks request',async()=>{
 for(const change of [a=>a.disable(),a=>a.change()]){
  const f=await fixture({afterDns:change});await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});assert.deepEqual(f.counts(),{dns:1,sends:0});
 }
});
test('redirect requires fresh source rights; non-UTF-8 or malformed charset rejected',async()=>{
 const red=await fixture({rights:p=>p.sourceUrl===url,responses:[{status:302,headers:{location:'/next'}}]});
 await assert.rejects(red.capture(red.input),{message:'web_capture_rejected'});assert.deepEqual(red.counts(),{dns:1,sends:1});
 for(const type of ['text/html; charset=big5','text/html; charset=utf-8; charset=big5','text/html; unknown=x']){
  const f=await fixture({responses:[{headers:{'content-type':type}}]});await assert.rejects(f.capture(f.input),{message:'web_capture_transport_failed'});
 }
});
test('authorization after response prevents releasing revoked content',async()=>{
 let f,calls=0;
 f=await fixture({rights:()=>{if(++calls===4)f.disable();return true;}});
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});assert.equal(f.counts().sends,1);
});

test('ordinary HTTP failures remain transport errors, not authorization denials',async()=>{
 const f=await fixture({responses:[{status:503}]});
 await assert.rejects(f.capture(f.input),{message:'web_capture_transport_failed'});
 assert.deepEqual(f.counts(),{dns:1,sends:1});
});
test('authorization denial is sticky even if a transport attempts another check',async()=>{
 let checks=0,storageCalls=0;
 const capture=createWebArticleSnapshotDraft({
  grants:{consumeForArticle:async()=>({
   url,decision:{stage:'ARTICLE',route:'PUBLIC_WEB',userId,bookmarkId,operation:'INITIAL_CAPTURE'},
   recheck:async()=>url
  })},
  rightsPolicy:()=>++checks!==2,
  transport:async(value,{beforeRequest})=>{
   assert.equal(await beforeRequest(value),false);
   assert.equal(await beforeRequest(value),false);
   return {finalUrl:value,body:Buffer.from('<article>must not escape</article>'),contentType:'text/html'};
  },
  snapshotPolicy:()=>{storageCalls++;return null;}
 });
 await assert.rejects(capture({}),{message:'web_capture_rejected'});
 assert.equal(checks,2);
 assert.equal(storageCalls,0);
});

const validStorage=p=>({status:'STORAGE_APPROVED',basis:'LICENSE_PERMITS_STORAGE',reference:'fixture-license:1',retentionUntil:Date.parse(p.capturedAt)+86400000});
test('snapshot draft is private, bounded and bound to actual grant and fetched source',async()=>{
 let seen;
 const f=await fixture({snapshotPolicy:p=>{seen=p;return validStorage(p);},responses:[{status:302,headers:{location:'/next'}},{body:'<title>文章</title><article>本文</article>'}]});
 const d=await f.capture({...f.input,ownerId:'attacker',canonicalUrl:'https://evil.example/',rightsStatus:'STORAGE_APPROVED',retentionUntil:'infinity'});
 assert.equal(seen.userId,userId);assert.equal(seen.bookmarkId,bookmarkId);assert.equal(seen.canonicalUrl,url);
 assert.equal(seen.finalUrl,'https://article.example.org/next');assert.equal(seen.rawContentSha256,d.rawContentSha256);
 assert.equal(d.ownerId,userId);assert.equal(d.canonicalUrl,url);assert.equal(d.bookmarkId,bookmarkId);
 assert.equal(d.articleText,'本文');assert.equal(d.title,'文章');assert.equal(d.captureMethod,'HTML_ARTICLE');
 assert.equal(d.coverage,'PARTIAL');assert.equal(d.parserVersion,1);assert.equal(d.rightsStatus,'STORAGE_APPROVED');
 assert.equal(d.rightsReference,'fixture-license:1');assert.equal(d.accessScope,'PRIVATE');
 assert.equal(d.contentTrust,'UNTRUSTED_SOURCE');assert.equal(d.draftOnly,true);
 assert.equal(d.persistentStorageAuthorized,false);assert.equal(d.aiProcessingAuthorized,false);
 assert.equal(Date.parse(d.retentionUntil)-Date.parse(d.capturedAt),86400000);
 assert.equal(Object.hasOwn(d,'accessToken'),false);assert.equal(Object.hasOwn(d,'finalUrl'),false);
 assert.equal(Object.isFrozen(d),true);
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});
});
test('storage policy is mandatory and must approve explicitly with valid bounded evidence',async()=>{
 assert.throws(()=>createWebArticleSnapshotDraft({}),{message:'invalid_snapshot_draft_configuration'});
 for(const snapshotPolicy of [
  ()=>true,()=>null,()=>{throw Error('private-policy-error');},
  p=>({...validStorage(p),status:'UNKNOWN'}),
  p=>({...validStorage(p),basis:'UNKNOWN'}),
  p=>({...validStorage(p),reference:'secret\n'}),
  p=>({...validStorage(p),reference:'https://example.org/?token=secret'}),
  p=>({...validStorage(p),retentionUntil:Date.parse(p.capturedAt)}),
  p=>({...validStorage(p),retentionUntil:Date.parse(p.capturedAt)+31*86400000}),
  p=>({...validStorage(p),retentionUntil:Infinity})
 ]){
  const f=await fixture({snapshotPolicy});
  await assert.rejects(f.capture({...f.input,persistentStorageAuthorized:true}),{message:'snapshot_draft_rejected'});
 }
});
test('metadata-only drafts are allowed but empty content is denied',async()=>{
 const f=await fixture({snapshotPolicy:validStorage,responses:[{body:'<title>只有標題</title>'}]});
 const d=await f.capture(f.input);
 assert.equal(d.coverage,'NONE');assert.equal(d.captureMethod,'METADATA_ONLY');assert.equal(d.articleText,null);
 const empty=await fixture({snapshotPolicy:validStorage,responses:[{body:'<p>not a semantic article</p>'}]});
 await assert.rejects(empty.capture(empty.input),{message:'snapshot_draft_rejected'});
});
test('session revocation or expiry during storage policy denies draft',async()=>{
 let f;
 f=await fixture({snapshotPolicy:p=>{f.disable();return validStorage(p);}});
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});
 f=await fixture({snapshotPolicy:p=>{f.advance(2000);return {...validStorage(p),retentionUntil:Date.parse(p.capturedAt)+1000};}});
 await assert.rejects(f.capture(f.input),{message:'snapshot_draft_rejected'});
});
test('transient rights rejection prevents storage policy invocation',async()=>{
 let calls=0;
 const f=await fixture({rights:()=>false,snapshotPolicy:p=>{calls++;return validStorage(p);}});
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});
 assert.equal(calls,0);assert.deepEqual(f.counts(),{dns:0,sends:0});
});

function writerFixture({duplicate=false,missingExisting=false,deny=false,failInsert=false,denyLock=0,shorten=false}={}){
 const statements=[],snapshotId='00000000-0000-4000-8000-000000000099';
 let locks=0,released=0;
 const client={async query(sql,params){
  statements.push({sql,params});
  if(sql.startsWith('SELECT b.id'))return {rowCount:++locks===denyLock?0:1};
  if(sql.startsWith('INSERT INTO content_snapshots')){
   if(failInsert)throw Error('sensitive db details');
   return duplicate?{rowCount:0,rows:[]}:{rowCount:1,rows:[{id:snapshotId}]};
  }
  if(sql.startsWith('SELECT id FROM content_snapshots'))return missingExisting?{rowCount:0,rows:[]}:{rowCount:1,rows:[{id:snapshotId}]};
  assert.ok(['BEGIN','COMMIT','ROLLBACK'].includes(sql));
  return {rowCount:0};
 },release(){released++;}};
 const writer={pool:{connect:async()=>client},transactionRightsPolicy:async(c,p)=>{
  assert.equal(c,client);assert.equal(p.userId,userId);assert.equal(p.sessionId,sessionId);
  assert.equal(p.bookmarkId,bookmarkId);assert.equal(p.canonicalUrl,url);
  assert.match(p.rawContentSha256,/^[a-f0-9]{64}$/);
  return deny?null:{...validStorage(p),retentionUntil:Date.parse(p.capturedAt)+(shorten?3600000:86400000)};
 }};
 return {writer,statements,snapshotId,released:()=>released};
}
test('transaction writer uses trusted capture fields and returns only receipt',async()=>{
 const w=writerFixture({shorten:true});
 const f=await fixture({writer:w.writer,snapshotPolicy:validStorage});
 const receipt=await f.capture({...f.input,ownerId:'attacker',draft:{articleText:'forged'}});
 assert.deepEqual(receipt,{snapshotId:w.snapshotId,status:'CREATED',persistentStorageAuthorized:false,aiProcessingAuthorized:false});
 const q=w.statements.find(x=>x.sql.startsWith('INSERT'));
 assert.equal(q.params[0],userId);assert.equal(q.params[1],bookmarkId);assert.equal(q.params[2],url);
 assert.equal(q.params[16],'測試本文');assert.equal(Date.parse(q.params[8])-Date.parse(q.params[7]),3600000);
 assert.match(q.sql,/ON CONFLICT.*DO NOTHING/);
 assert.equal(w.statements[0].sql,'BEGIN');assert.equal(w.statements.at(-1).sql,'COMMIT');
 assert.equal(w.released(),1);await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});
});
test('duplicate only returns matching live snapshot and never extends expiry',async()=>{
 const w=writerFixture({duplicate:true});
 const f=await fixture({writer:w.writer,snapshotPolicy:validStorage});
 assert.equal((await f.capture(f.input)).status,'UNCHANGED');
 const q=w.statements.find(x=>x.sql.startsWith('SELECT id FROM content_snapshots'));
 assert.match(q.sql,/retention_until>clock_timestamp\(\)/);
 assert.match(q.sql,/retention_until<=\$8/);
 assert.equal(w.statements.some(x=>x.sql.startsWith('UPDATE')),false);
});
test('transaction rolls back on rights denial, stale authority, failed insert or incompatible duplicate',async()=>{
 for(const opts of [{deny:true},{denyLock:1},{denyLock:2},{denyLock:3},{failInsert:true},{duplicate:true,missingExisting:true}]){
  const w=writerFixture(opts);
  const f=await fixture({writer:w.writer,snapshotPolicy:validStorage});
  await assert.rejects(f.capture(f.input),{message:'snapshot_write_rejected'});
  assert.equal(w.statements.at(-1).sql,'ROLLBACK');assert.equal(w.released(),1);
  assert.equal(w.statements.some(x=>x.sql==='COMMIT'),false);
 }
});
test('writer binds actual redirect digest and never trusts a supplied provenance hash',async()=>{
 const w=writerFixture();
 const f=await fixture({writer:w.writer,snapshotPolicy:validStorage,responses:[{status:302,headers:{location:'/next'}},{body:'<article>本文</article>'}]});
 await f.capture({...f.input,finalUrlSha256:'0'.repeat(64),finalUrl:'https://evil.example.org/'});
 const expected=require('node:crypto').createHash('sha256').update('https://article.example.org/next','utf8').digest('hex');
 const q=w.statements.find(x=>x.sql.startsWith('INSERT'));
 assert.equal(q.params[18],expected);assert.match(q.sql,/final_url_sha256/);
 const duplicate=writerFixture({duplicate:true});
 const next=await fixture({writer:duplicate.writer,snapshotPolicy:validStorage,responses:[{status:302,headers:{location:'/next'}},{body:'<article>本文</article>'}]});
 await next.capture(next.input);
 const lookup=duplicate.statements.find(x=>x.sql.startsWith('SELECT id FROM content_snapshots'));
 assert.equal(lookup.params[8],expected);
 assert.match(lookup.sql,/final_url_sha256=\$9/);
});

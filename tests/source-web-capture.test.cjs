'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCaptureGrantService}=require('../apps/api/src/source-capture-grant.cjs');
const {createPublicWebTransport}=require('../apps/api/src/source-https.cjs');
const {createWebArticleCapture,createWebArticleSnapshotDraft}=require('../apps/api/src/source-web-capture.cjs');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const ids=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));
const [userId,sessionId,bookmarkId]=ids;
const url='https://article.example.org/source';
async function fixture({rights=()=>true,afterDns=()=>{},responses=[{}],snapshotPolicy=null}={}){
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
 const capture=snapshotPolicy===null?createWebArticleCapture(config):createWebArticleSnapshotDraft({...config,snapshotPolicy,now:()=>t});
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
  const f=await fixture({afterDns:change});await assert.rejects(f.capture(f.input),{message:'web_capture_transport_failed'});assert.deepEqual(f.counts(),{dns:1,sends:0});
 }
});
test('redirect requires fresh source rights; non-UTF-8 or malformed charset rejected',async()=>{
 const red=await fixture({rights:p=>p.sourceUrl===url,responses:[{status:302,headers:{location:'/next'}}]});
 await assert.rejects(red.capture(red.input),{message:'web_capture_transport_failed'});assert.deepEqual(red.counts(),{dns:1,sends:1});
 for(const type of ['text/html; charset=big5','text/html; charset=utf-8; charset=big5','text/html; unknown=x']){
  const f=await fixture({responses:[{headers:{'content-type':type}}]});await assert.rejects(f.capture(f.input),{message:'web_capture_transport_failed'});
 }
});
test('authorization after response prevents releasing revoked content',async()=>{
 let f,calls=0;
 f=await fixture({rights:()=>{if(++calls===4)f.disable();return true;}});
 await assert.rejects(f.capture(f.input),{message:'web_capture_rejected'});assert.equal(f.counts().sends,1);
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

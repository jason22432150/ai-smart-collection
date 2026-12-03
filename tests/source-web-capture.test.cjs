'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCaptureGrantService}=require('../apps/api/src/source-capture-grant.cjs');
const {createPublicWebTransport}=require('../apps/api/src/source-https.cjs');
const {createWebArticleCapture}=require('../apps/api/src/source-web-capture.cjs');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const ids=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));
const [userId,sessionId,bookmarkId]=ids;
const url='https://article.example.org/source';
async function fixture({rights=()=>true,afterDns=()=>{},responses=[{}]}={}){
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
 const capture=createWebArticleCapture({grants,transport,rightsPolicy:rights});
 return {capture,input:{...input,grant:issued.grant},counts:()=>({dns,sends}),disable:()=>live=false};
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

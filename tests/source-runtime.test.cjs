'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSourceRuntime}=require('../apps/api/src/source-runtime.cjs');
const [userId,sessionId,bookmarkId]=Array.from({length:3},(_,i)=>'00000000-0000-4000-8000-'+String(i+10).padStart(12,'0'));
function fixture(policy=null){
 let live=true,url='https://article.example.org/private?secret=fixture',sends=0;
 const pool={query:async(sql,args)=>{
  assert.deepEqual(args,[bookmarkId,userId,sessionId]);
  return live?{rowCount:1,rows:[{canonical_url:url,expires_at:new Date(Date.now()+600000)}]}:{rowCount:0,rows:[]};
 }};
 const accessTokens={verifyDetailed:async token=>{
  if(token!=='fixture')throw Object.assign(Error('private details'),{name:'InvalidAccessTokenError'});
  return {userId,sessionId,expiresAt:Math.floor(Date.now()/1000)+600};
 }};
 const transport=async(u,{beforeRequest})=>{
  assert.equal(u,url);assert.equal(await beforeRequest(u),true);sends++;
  return {finalUrl:u,body:Buffer.from('<article>測試文章</article>'),contentType:'text/html'};
 };
 const service=createSourceRuntime({pool,accessTokens,...(policy===null?{}:{rightsPolicy:policy,transport})});
 const input={accessToken:'fixture',bookmarkId,operation:'INITIAL_CAPTURE'};
 return {service,input,sendCount:()=>sends,disable:()=>live=false,changeUrl:v=>url=v};
}
test('planning is owner-bound and discloses no URL or grant, default capture unavailable',async()=>{
 const f=fixture(),p=await f.service.plan(f.input);
 assert.equal(p.platform,'WEB');assert.equal(p.status,'CONSENT_AND_ADAPTER_REQUIRED');
 assert.equal(p.articleCaptureConfigured,false);assert.equal(p.networkEnabled,false);
 assert.ok(!JSON.stringify(p).includes('fixture'));assert.ok(!Object.hasOwn(p,'grant'));
 await assert.rejects(f.service.captureArticle({...f.input,consent:'INITIAL_CAPTURE_PERMISSION'}),{message:'source_runtime_unavailable'});
 await assert.rejects(f.service.plan({...f.input,url:'https://evil.example.org'}),{message:'source_runtime_rejected'});
 await assert.rejects(f.service.plan({...f.input,accessToken:'other'}),{message:'source_runtime_rejected'});
 f.changeUrl('https://localhost/');assert.equal((await f.service.plan(f.input)).status,'BLOCKED_TARGET');
 f.disable();await assert.rejects(f.service.plan(f.input),{message:'source_runtime_rejected'});
 assert.equal(f.sendCount(),0);
});
test('trusted injected policy and exact operation consent are required before transport',async()=>{
 const f=fixture(()=>true);
 for(const patch of [{consent:'EXPLICIT_REFRESH_PERMISSION'},{consent:true},{rightsPolicy:()=>true},{url:'https://evil.example.org'},{grant:'caller'}])
  await assert.rejects(f.service.captureArticle({...f.input,consent:'INITIAL_CAPTURE_PERMISSION',...patch}),{message:'source_runtime_rejected'});
 assert.equal(f.sendCount(),0);
 const article=await f.service.captureArticle({...f.input,consent:'INITIAL_CAPTURE_PERMISSION'});
 assert.equal(article.article,'測試文章');assert.equal(article.persistentStorageAuthorized,false);assert.equal(article.aiProcessingAuthorized,false);
 assert.equal(f.sendCount(),1);
 const deny=fixture(()=>false);
 await assert.rejects(deny.service.captureArticle({...deny.input,consent:'INITIAL_CAPTURE_PERMISSION'}),{message:'source_runtime_rejected'});
 assert.equal(deny.sendCount(),0);
});
test('bounded active captures, no queue or retry on overload',async()=>{
 let release,entered=0,ready;const gate=new Promise(r=>release=r),all=new Promise(r=>ready=r);
 const f=fixture(async()=>{if(++entered===4)ready();await gate;return true;});
 const input={...f.input,consent:'INITIAL_CAPTURE_PERMISSION'};
 const pending=Array.from({length:4},()=>f.service.captureArticle(input));
 try{
  await Promise.race([all,Promise.race(pending).then(()=>{throw Error('unexpected early completion');})]);
  await assert.rejects(f.service.captureArticle(input),{message:'source_runtime_unavailable'});
 }finally{release();await Promise.all(pending);}
 assert.equal(f.sendCount(),4);
});

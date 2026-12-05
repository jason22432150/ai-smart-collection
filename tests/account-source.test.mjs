import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createAuthClient,createSessionManager} from '../apps/mobile/src/auth-client.ts';
const origin='https://example.test',owner=randomUUID(),bookmarkId=randomUUID(),snapshotId=randomUUID(),jobId=randomUUID(),requestId=randomUUID(),start=Date.now();
const time=ms=>new Date(start+ms).toISOString();
const pair={userId:owner,sessionId:randomUUID(),refreshFamilyId:randomUUID(),accessToken:'eyJ.fixture.sig',refreshToken:'a'.repeat(43),expiresAt:time(3600000),accessExpiresAt:time(900000),confirmBy:time(300000)};
const privacy={accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false};
const row={snapshotId,captureMethod:'PLAIN_TEXT',parserVersion:1,capturedAt:time(-1000),retentionUntil:time(600000),coverage:'PARTIAL',contentTrust:'UNTRUSTED_SOURCE',truncated:false};
const article={...row,...privacy,bookmarkId,metadata:{title:'測試文章',description:null,author:null,publishedAt:null},articleText:'<script>not executable</script>'};
const analysis={analysisId:randomUUID(),provider:'local-openai',model:'fixture',promptVersion:1,createdAt:time(-1000),retentionUntil:time(600000),analysisTrust:'UNVERIFIED_AI_OUTPUT',coverage:'PARTIAL',result:{summary:'<script>AI fixture</script>',keyPoints:[{text:'重點',evidence:'原文'}],category:'TECHNOLOGY',tags:['AI']}};
const analysisPage={bookmarkId,snapshotId,accessScope:'PRIVATE',sharingAuthorized:false,data:[{...analysis,grantId:randomUUID()}]};
const aiJob={jobId,bookmarkId,snapshotId,provider:'local-openai',model:'fixture-model',status:'AWAITING_APPROVAL',createdAt:time(-1000),expiresAt:time(120000),created:true};
const task={jobId,status:'AWAITING_POLICY',expiresAt:time(120000),networkEnabled:false,created:true};
function fixture(){
 let raw=null,now=start,override=null,mode='normal';
 const calls=[];
 const store={read:async()=>raw,write:async v=>{raw=v;},clear:async()=>{raw=null;}};
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
 const client=createAuthClient(origin,{http:async(url,options)=>{
  const u=new URL(url);assert.equal(u.origin,origin);assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  calls.push({path:u.pathname,query:u.search,body:options.body?JSON.parse(options.body):null});
  if(u.pathname.endsWith('/auth/login'))return json(pair);
  if(u.pathname.endsWith('/auth/logout'))return json({accepted:true});
  if(u.pathname.endsWith('/me'))return json({data:{userId:owner,username:'fixture',email:null,providers:['GOOGLE']}});
  assert.ok(u.pathname.startsWith('/api/v1/source/'));
  assert.equal(options.headers.Authorization,'Bearer '+pair.accessToken);assert.equal(options.cache,'no-store');
  if(mode==='revoked')return json({},401);
  if(mode==='missing')return json({},404);
  if(mode==='offline')throw Error('private transport diagnostic');
  if(u.pathname.endsWith('/analysis-jobs'))return json(override??aiJob,202);
  if(u.pathname.endsWith('/analysis-job'))return json(override??{...aiJob,status:'COMPLETED'});
  if(u.pathname.endsWith('/tasks'))return json(override??task,202);
  if(u.pathname.endsWith('/task'))return json(override??{...task,bookmarkId,operation:'INITIAL_CAPTURE',attemptCount:1,status:'CAPTURED'});
  if(u.pathname.endsWith('/snapshots'))return json(override??{...privacy,bookmarkId,data:[{...row,articleText:'not exposed'}],nextCursor:null});
  if(u.pathname.endsWith('/analyses'))return json(override??analysisPage);
  if(u.pathname.endsWith('/snapshot'))return json(override??{...article,rawContentSha256:'not exposed'});
  assert.fail('unexpected route');
 }});
 const manager=createSessionManager(client,store,()=>now);
 return {manager,calls,set now(v){now=v;},set override(v){override=v;},set mode(v){mode=v;},get raw(){return raw;}};
}
test('private native source routes reuse server bookmark ID and expose no credentials',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password');
 const created=await m.createSourceTask(s,bookmarkId,requestId,'INITIAL_CAPTURE');
 assert.deepEqual(f.calls.at(-1).body,{bookmarkId,requestId,operation:'INITIAL_CAPTURE',consent:'INITIAL_CAPTURE_PERMISSION'});
 assert.equal(created.jobId,jobId);
 assert.equal((await m.getSourceTask(s,bookmarkId,created)).status,'CAPTURED');
 const page=await m.listSourceSnapshots(s,bookmarkId);
 assert.equal(page.data[0].snapshotId,snapshotId);assert.ok(!('articleText' in page.data[0]));
 const detail=await m.readSourceSnapshot(s,bookmarkId,snapshotId);
 assert.equal(detail.articleText,article.articleText);
 assert.ok(!('rawContentSha256' in detail));assert.ok(!('accessToken' in detail));
 assert.ok(!f.raw.includes(article.articleText));
 await m.createSourceTask(s,bookmarkId,requestId,'REFRESH_SOURCE');
 assert.equal(f.calls.at(-1).body.consent,'EXPLICIT_REFRESH_PERMISSION');
});
test('stale session, invalid identifier and near-expiry token do not dispatch source requests',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password'),n=f.calls.length;
 await assert.rejects(m.listSourceSnapshots({...s,sessionId:randomUUID()},bookmarkId),/signed_out/);
 await assert.rejects(m.readSourceSnapshot(s,bookmarkId,'../auth/logout'),/configuration/);
 f.now=start+890000;
 await assert.rejects(m.createSourceTask(s,bookmarkId,requestId,'INITIAL_CAPTURE'),/invalid/);
 assert.equal(f.calls.length,n);
});
test('reject wrong bookmark, unsafe scope, expired body and duplicate pagination',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password');
 for(const v of [{...article,bookmarkId:randomUUID()},{...article,sharingAuthorized:true},{...article,aiProcessingAuthorized:true},{...article,retentionUntil:time(-1)},{...article,articleText:'x'.repeat(64001)}]){
  f.override=v;await assert.rejects(m.readSourceSnapshot(s,bookmarkId,snapshotId),/unavailable/);
 }
 f.override={...privacy,bookmarkId,data:[row,row],nextCursor:null};
 await assert.rejects(m.listSourceSnapshots(s,bookmarkId),/unavailable/);
 f.override=null;f.mode='missing';
 await assert.rejects(m.readSourceSnapshot(s,bookmarkId,snapshotId),/not_found/);assert.ok(m.snapshot());
 f.mode='revoked';await assert.rejects(m.listSourceSnapshots(s,bookmarkId),/signed_out/);assert.equal(m.snapshot(),null);assert.equal(f.raw,null);
});
test('ambiguous source submission never retries automatically',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password');f.mode='offline';
 await assert.rejects(m.createSourceTask(s,bookmarkId,requestId,'INITIAL_CAPTURE'),/unavailable/);
 assert.equal(f.calls.filter(c=>c.path.endsWith('/tasks')).length,1);
 f.mode='normal';await m.createSourceTask(s,bookmarkId,requestId,'INITIAL_CAPTURE');
 assert.equal(f.calls.filter(c=>c.path.endsWith('/tasks')).length,2);
 assert.deepEqual(f.calls.filter(c=>c.path.endsWith('/tasks')).map(c=>c.body.requestId),[requestId,requestId]);
});

test('native AI result history validates snapshot, scope and session, never persists output',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password');
 const result=await m.listSourceAnalyses(s,bookmarkId,snapshotId);
 assert.deepEqual(result,[analysis]);assert.ok(!f.raw.includes(analysis.result.summary));
 assert.equal(f.calls.at(-1).path,'/api/v1/source/analyses');
 assert.equal(f.calls.at(-1).query,'?bookmarkId='+bookmarkId+'&snapshotId='+snapshotId);
 for(const page of [{...analysisPage,snapshotId:randomUUID()},{...analysisPage,sharingAuthorized:true},{...analysisPage,data:[analysis,analysis]},{...analysisPage,data:[{...analysis,retentionUntil:time(-1)}]},{...analysisPage,data:[{...analysis,result:{...analysis.result,summary:'x'.repeat(1201)}}]}]){
  f.override=page;await assert.rejects(m.listSourceAnalyses(s,bookmarkId,snapshotId),/unavailable/);
 }
 f.override=null;
 const n=f.calls.length;await assert.rejects(m.listSourceAnalyses({...s,sessionId:randomUUID()},bookmarkId,snapshotId),/signed_out/);assert.equal(f.calls.length,n);
 f.mode='revoked';await assert.rejects(m.listSourceAnalyses(s,bookmarkId,snapshotId),/signed_out/);assert.equal(m.snapshot(),null);
});

test('AI job submission requires both consents, exact session and explicit retry',async()=>{
 const f=fixture(),m=f.manager,s=await m.signIn('fixture@example.test','fixture password'),n=f.calls.length;
 for(const [model,consent,storage] of [['bad model',true,true],['fixture-model',false,true],['fixture-model',true,false]])await assert.rejects(m.createSourceAiJob(s,bookmarkId,snapshotId,requestId,model,consent,storage),/configuration/);
 assert.equal(f.calls.length,n);
 f.mode='offline';await assert.rejects(m.createSourceAiJob(s,bookmarkId,snapshotId,requestId,'fixture-model',true,true),/unavailable/);
 assert.equal(f.calls.filter(c=>c.path.endsWith('/analysis-jobs')).length,1);
 f.mode='normal';const job=await m.createSourceAiJob(s,bookmarkId,snapshotId,requestId,'fixture-model',true,true);
 assert.deepEqual(f.calls.at(-1).body,{bookmarkId,snapshotId,requestId,provider:'local-openai',model:'fixture-model',consent:'EXPLICIT_AI_ANALYSIS_PERMISSION',resultConsent:'EXPLICIT_AI_RESULT_STORAGE_PERMISSION'});
 assert.equal(job.status,'AWAITING_APPROVAL');
 assert.equal((await m.getSourceAiJob(s,job)).status,'COMPLETED');
 f.override={...aiJob,model:'wrong-model'};await assert.rejects(m.getSourceAiJob(s,job),/unavailable/);
 const count=f.calls.length;await assert.rejects(m.getSourceAiJob({...s,sessionId:randomUUID()},job),/signed_out/);assert.equal(f.calls.length,count);
});

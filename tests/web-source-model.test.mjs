import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {captureInput,taskCreated,taskStatus,snapshotPage,snapshotDetail,analysisPage,aiJobInput,aiJobReceipt} from '../apps/web/server/lib/web-source-model.mjs';
const bookmarkId=randomUUID(),snapshotId=randomUUID(),jobId=randomUUID(),now=Date.now();
const createdAt=new Date(now-1000).toISOString(),expiresAt=new Date(now+60000).toISOString();
const row={snapshotId,captureMethod:'PLAIN_TEXT',parserVersion:1,capturedAt:createdAt,retentionUntil:expiresAt,coverage:'PARTIAL',contentTrust:'UNTRUSTED_SOURCE',truncated:false};
const privacy={accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false};
const detail={...row,...privacy,bookmarkId,metadata:{title:'<script>fixture</script>',description:null,author:null,publishedAt:null},articleText:'<img src=x onerror=alert(1)>',rightsReference:'not exposed',ownerId:randomUUID()};
test('private response projection preserves text only and rejects wrong scope or identifiers',()=>{
 const result=snapshotDetail(detail,bookmarkId,snapshotId,now);
 assert.equal(result.articleText,detail.articleText);assert.equal(result.metadata.title,detail.metadata.title);
 assert.ok(!('rightsReference' in result)&&!('ownerId' in result));
 for(const v of [{...detail,sharingAuthorized:true},{...detail,aiProcessingAuthorized:true},{...detail,bookmarkId:randomUUID()},{...detail,snapshotId:randomUUID()},{...detail,articleText:'x'.repeat(64001)},{...detail,retentionUntil:createdAt},{...detail,contentTrust:'TRUSTED'},{...detail,coverage:'NONE'}])
  assert.throws(()=>snapshotDetail(v,bookmarkId,snapshotId,now),e=>e.status===503);
});
test('version pages omit正文, validate cursor and hide revoked/expired response',()=>{
 const page={...privacy,bookmarkId,data:[{...row,articleText:'must be omitted'}],nextCursor:null};
 assert.deepEqual(snapshotPage(page,bookmarkId,null,now).data,[row]);
 for(const v of [{...page,nextCursor:snapshotId},{...page,data:[row,row]},{...page,bookmarkId:randomUUID()},{...page,data:[{...row,retentionUntil:createdAt}]}])
  assert.throws(()=>snapshotPage(v,bookmarkId,null,now),e=>e.status===503);
});
test('explicit capture consent and task identity are validated',()=>{
 const input={bookmarkId,requestId:randomUUID(),operation:'REFRESH_SOURCE',consent:'EXPLICIT_REFRESH_PERMISSION'};
 assert.deepEqual(captureInput(input),input);
 assert.throws(()=>captureInput({...input,consent:'INITIAL_CAPTURE_PERMISSION'}),e=>e.status===400);
 assert.equal(taskCreated({jobId,status:'AWAITING_POLICY',expiresAt,created:true,networkEnabled:false}).jobId,jobId);
 const status={jobId,bookmarkId,operation:input.operation,status:'CAPTURED',attemptCount:1,nextAttemptAt:null,resultCode:'SNAPSHOT_STORED',createdAt,expiresAt,networkEnabled:false,leaseId:randomUUID()};
 assert.ok(!('leaseId' in taskStatus(status,bookmarkId,jobId)));
 assert.throws(()=>taskStatus({...status,jobId:randomUUID()},bookmarkId,jobId),e=>e.status===503);
});

test('AI analyses are private bounded text and exact-version DTOs',()=>{
 const entry={analysisId:randomUUID(),provider:'local-openai',model:'fixture',promptVersion:1,createdAt,retentionUntil:expiresAt,analysisTrust:'UNVERIFIED_AI_OUTPUT',coverage:'PARTIAL',result:{summary:'<script>fixture</script>',keyPoints:[{text:'重點',evidence:'原文'}],category:'TECHNOLOGY',tags:['AI']},grantId:randomUUID()};
 const page={bookmarkId,snapshotId,data:[entry],accessScope:'PRIVATE',sharingAuthorized:false};
 const result=analysisPage(page,bookmarkId,snapshotId,now);
 assert.equal(result.data[0].result.summary,entry.result.summary);assert.ok(!('grantId' in result.data[0]));
 for(const v of [{...page,sharingAuthorized:true},{...page,snapshotId:randomUUID()},{...page,data:[entry,entry]},{...page,data:[{...entry,retentionUntil:createdAt}]},{...page,data:[{...entry,analysisTrust:'VERIFIED'}]},{...page,data:[{...entry,result:{...entry.result,tags:['AI','ai']}}]},{...page,data:[{...entry,result:{...entry.result,summary:'x'.repeat(1201)}}]}])
  assert.throws(()=>analysisPage(v,bookmarkId,snapshotId,now),e=>e.status===503);
 assert.deepEqual(analysisPage({...page,data:[]},bookmarkId,snapshotId,now).data,[]);
});

test('AI job request requires both consents and exact local model identifier',()=>{
 const request={bookmarkId,snapshotId,requestId:randomUUID(),provider:'local-openai',model:'fixture-model',consent:'EXPLICIT_AI_ANALYSIS_PERMISSION',resultConsent:'EXPLICIT_AI_RESULT_STORAGE_PERMISSION'};
 assert.deepEqual(aiJobInput(request),request);
 for(const v of [{...request,resultConsent:false},{...request,consent:false},{...request,provider:'cloud'},{...request,model:'bad model'},{...request,model:'fixture\n'}]){
  assert.throws(()=>aiJobInput(v),e=>e.status===400);
 }
 const receipt={bookmarkId,snapshotId,jobId:randomUUID(),provider:request.provider,model:request.model,status:'AWAITING_APPROVAL',createdAt,expiresAt,created:true,grantId:randomUUID()};
 assert.ok(!('grantId' in aiJobReceipt(receipt,request,true)));
 assert.equal(aiJobReceipt({...receipt,status:'COMPLETED'},receipt).status,'COMPLETED');
 for(const v of [{...receipt,model:'other-model'},{...receipt,snapshotId:randomUUID()},{...receipt,status:'UNKNOWN'},{...receipt,created:1}])assert.throws(()=>aiJobReceipt(v,request,true),e=>e.status===503);
});

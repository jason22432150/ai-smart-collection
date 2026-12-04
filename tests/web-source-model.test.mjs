import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {captureInput,taskCreated,taskStatus,snapshotPage,snapshotDetail} from '../apps/web/server/lib/web-source-model.mjs';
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

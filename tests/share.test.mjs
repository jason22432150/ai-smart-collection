import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSharedWebUrls, normalizeSharedUrl } from '../apps/mobile/src/share-utils.ts';
import { sendBookmark, validateApiBaseUrl } from '../apps/mobile/src/sync-client.ts';
test('native text share extracts and deduplicates URLs', () => {
  assert.deepEqual(extractSharedWebUrls([
    {shareType:'text',value:'看看這篇（https://www.instagram.com/reel/abc/?utm_source=ig_web_copy_link）。'},
    {shareType:'url',value:'https://www.instagram.com/reel/abc/'},
    {shareType:'text',value:'影片：https://youtu.be/xyz?t=5'},
    {shareType:'image',value:'file:///tmp/example.jpg'}
  ]), ['https://www.instagram.com/reel/abc/','https://youtu.be/xyz?t=5']);
});
test('rejects unsafe URL schemes, credentials and localhost', () => {
  for(const url of ['file:///etc/passwd','https://name:pass@example.com','http://localhost/x','x'.repeat(2049)]) assert.throws(()=>normalizeSharedUrl(url));
});
test('never sends demo token via non-local HTTP', () => {
  for(const url of ['http://192.168.1.2:3000','http://example.com','https://user:secret@example.com']) assert.throws(()=>validateApiBaseUrl(url));
  assert.equal(validateApiBaseUrl('http://10.0.2.2:3000/'),'http://10.0.2.2:3000');
});
test('sync transport includes idempotency key and validates response', async () => {
  const calls=[];
  const http=async (url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({data:{id:'bookmark-id'}})}};
  assert.equal(await sendBookmark('https://api.example.com','test-token','https://example.com/a','local-id',http),'bookmark-id');
  assert.equal(JSON.parse(calls[0].options.body).clientRequestId,'local-id');
  assert.equal(calls[0].options.headers.Authorization,'Bearer test-token');
});

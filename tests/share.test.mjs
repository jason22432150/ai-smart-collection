import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSharedWebUrls, normalizeSharedUrl } from '../apps/mobile/src/share-utils.ts';
import { createSingleFlight, sendBookmark, validateApiBaseUrl } from '../apps/mobile/src/sync-client.ts';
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


test('foreground and manual sync calls are single-flight and can retry after success', async () => {
  let count = 0;
  const worker = createSingleFlight(async () => {
    count++;
    await new Promise(resolve => setTimeout(resolve, 10));
    return count;
  });
  const a = worker();
  const b = worker();
  assert.strictEqual(a, b);
  assert.equal(await a, 1);
  assert.equal(count, 1);
  assert.equal(await worker(), 2);
});

test('single-flight resets after failed request (offline -> online)', async () => {
  let count = 0;
  const worker = createSingleFlight(async () => {
    count++;
    if (count === 1) throw new Error('offline');
    return 'synced';
  });
  await assert.rejects(worker(), /offline/);
  assert.equal(await worker(), 'synced');
  assert.equal(count, 2);
});

test('slow HTTP request aborts and preserves retryable timeout error', async () => {
  let aborted = false;
  const hangingHttp = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('AbortError'));
    }, {once:true});
  });
  await assert.rejects(
    sendBookmark('https://api.example.com','test-token','https://example.com/a','local-timeout',hangingHttp,20),
    /同步逾時/,
  );
  assert.equal(aborted,true);
});

test('successful response before timeout is not aborted later', async () => {
  let signal;
  const fastHttp = async (_url,options)=>{
    signal = options.signal;
    return {ok:true,json:async()=>({data:{id:'saved-id'}})};
  };
  assert.equal(await sendBookmark('https://api.example.com','test-token','https://example.com/a','local-success',fastHttp,20),'saved-id');
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(signal.aborted,false,'timer must be cleared in finally');
});

test('invalid timeout is rejected before attempting network request', async () => {
  let called = false;
  await assert.rejects(
    sendBookmark('https://api.example.com','test-token','https://example.com/a','local-id',async()=>{called=true;},0),
    /timeoutMs/,
  );
  assert.equal(called,false);
});

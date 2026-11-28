/** Real NestJS API + PostgreSQL smoke test. CI launches Docker Compose. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const origin = process.env.API_BASE_URL || 'http://127.0.0.1:3000';
const token = process.env.DEMO_BEARER_TOKEN;
async function request(path, options = {}) { return fetch(origin + path, options); }
async function healthy() {
  for (let i=0; i<50; i++) {
    try { const response = await request('/health'); if (response.ok) return; } catch {}
    await new Promise(resolve=>setTimeout(resolve, 1000));
  }
  throw new Error('API did not become healthy in time');
}
test('API/PostgreSQL E2E: auth/create/dedupe/list/invalid URL', {timeout: 90000}, async () => {
  assert.ok(token && token.length >= 20, 'missing test token');
  await healthy();
  assert.equal((await request('/api/v1/bookmarks')).status, 401);
  const headers={'Content-Type':'application/json', Authorization:'Bearer '+token};
  const url='https://www.youtube.com/watch?v=ci-'+(process.env.GITHUB_RUN_ID || Date.now())+'&utm_source=smoke';
  const options={method:'POST',headers,body:JSON.stringify({url, clientRequestId:'ci-request-1'})};
  const first=await request('/api/v1/bookmarks',options);
  assert.ok(first.ok, 'first create HTTP '+first.status);
  const created=await first.json();
  assert.equal(typeof created.data?.id, 'string');
  assert.equal(created.alreadySaved, false);
  assert.ok(!created.data.canonicalUrl.includes('utm_source'));
  const repeat=await request('/api/v1/bookmarks',options);
  assert.equal(repeat.status, 201);
  const dup=await repeat.json();
  assert.equal(dup.alreadySaved, true);
  assert.equal(dup.data.id, created.data.id);
  const list=await request('/api/v1/bookmarks?limit=20',{headers});
  assert.equal(list.status,200);
  assert.ok((await list.json()).data.some(x=>x.id===created.data.id));
  const invalid=await request('/api/v1/bookmarks',{method:'POST',headers,body:JSON.stringify({url:'file:///etc/passwd'})});
  assert.equal(invalid.status,400);
});

test('request ID is durable: repeat same ID is idempotent; different URL conflicts', {timeout:90000}, async()=>{
  assert.ok(token?.length>=20);
  await healthy();
  const headers={'Content-Type':'application/json',Authorization:'Bearer '+token};
  const id='request-id-' + (process.env.GITHUB_RUN_ID || Date.now());
  const url='https://example.com/m0-idempotency?utm_source=ci';
  const first=await request('/api/v1/bookmarks',{method:'POST',headers,body:JSON.stringify({url,clientRequestId:id})});
  assert.equal(first.status,201);
  const saved=await first.json();
  assert.equal(saved.alreadySaved,false);
  const again=await request('/api/v1/bookmarks',{method:'POST',headers,body:JSON.stringify({url:'https://example.com/m0-idempotency',clientRequestId:id})});
  assert.equal(again.status,201);
  const repeated=await again.json();
  assert.equal(repeated.alreadySaved,true);
  assert.equal(repeated.data.id,saved.data.id);
  const clash=await request('/api/v1/bookmarks',{method:'POST',headers,body:JSON.stringify({url:'https://example.com/other-url',clientRequestId:id})});
  assert.equal(clash.status,409);
  for(const bad of ['', ' '.repeat(3),'x'.repeat(129),42]){
    const res=await request('/api/v1/bookmarks',{method:'POST',headers,body:JSON.stringify({url:'https://example.com/another',clientRequestId:bad})});
    assert.equal(res.status,400);
  }
});
test('concurrent POST retries with same request ID return one durable bookmark', {timeout:90000}, async()=>{
  const headers={'Content-Type':'application/json',Authorization:'Bearer '+token};
  const requestId='parallel-' + (process.env.GITHUB_RUN_ID || Date.now());
  const url='https://example.com/m0-parallel-'+encodeURIComponent(requestId);
  const results=await Promise.all(Array.from({length:5},()=>request('/api/v1/bookmarks',{
    method:'POST',headers,body:JSON.stringify({url,clientRequestId:requestId}),
  })));
  assert.ok(results.every(r=>r.status===201), 'parallel statuses: '+results.map(r=>r.status));
  const payloads=await Promise.all(results.map(r=>r.json()));
  assert.equal(new Set(payloads.map(p=>p.data?.id)).size,1);
  assert.equal(payloads.filter(p=>p.alreadySaved===false).length,1);
});

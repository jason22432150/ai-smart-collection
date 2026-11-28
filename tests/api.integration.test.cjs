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

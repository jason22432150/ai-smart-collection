const {test}=require('node:test');
const assert=require('node:assert/strict');
const {normalizeUrl}=require('../apps/api/src/url.cjs');
test('removes tracking, preserves video ID',()=>{
 assert.equal(normalizeUrl('https://YOUTUBE.com/watch?v=abc&utm_source=foo&fbclid=xx'),'https://youtube.com/watch?v=abc');
});
test('rejects dangerous schemes and URL credentials',()=>{
 for(const url of ['file:///etc/passwd','javascript:alert(1)','http://admin:pass@example.com','not-a-url'])assert.throws(()=>normalizeUrl(url));
});
test('keeps meaningful query params',()=>{
 assert.equal(normalizeUrl('https://example.org/a?start=15&referral=abc'),'https://example.org/a?start=15&referral=abc');
});

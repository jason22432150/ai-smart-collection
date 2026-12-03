const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classifySource,planSource,routeFor}=require('../apps/api/src/source-resolver.cjs');
test('classifies platform host boundaries without network or content claims',()=>{
 const cases={
  'https://WWW.YouTube.com/watch?v=abc':'YOUTUBE','https://youtu.be/abc':'YOUTUBE',
  'https://m.instagram.com/p/abc':'INSTAGRAM','https://threads.net/@a/post/b':'THREADS',
  'https://www.threads.com/@a/post/b':'THREADS','https://vm.tiktok.com/abc':'TIKTOK',
  'https://fb.watch/abc':'FACEBOOK','https://twitter.com/a/status/1':'X',
  'https://x.com/a/status/1':'X','https://t.co/abc':'X',
  'https://youtube.com.attacker.net/watch':'WEB','https://notinstagram.com/p/a':'WEB',
  'https://article.example.org/path':'WEB'
 };
 for(const [url,platform] of Object.entries(cases)){
  assert.deepEqual(classifySource(url),{platform,eligible:true,reason:null});
  const p=planSource(url,'INITIAL_CAPTURE');
  assert.equal(p.platform,platform);assert.equal(p.networkEnabled,false);
  assert.equal(p.providerCapabilityVerified,false);assert.equal(p.snapshot,null);
 }
});
test('rejects unsafe input for future fetch planning without deleting bookmark',()=>{
 for(const url of ['file:///etc/passwd','https://user:pass@article.example.org','https://localhost/','https://router.local/','https://host.internal/','https://router.home.arpa/','https://127.1/','https://0x7f000001/','https://169.254.169.254/','https://8.8.8.8/','https://[::1]/','https://[::ffff:127.0.0.1]/','https://youtube.com./','https://bad_label.example.org/','https://single/','http://youtube.com/','https://youtube.com:8443/']){
  const p=planSource(url,'INITIAL_CAPTURE');
  assert.equal(p.status,'BLOCKED_TARGET',url);assert.equal(p.bookmarkPreserved,true);
  assert.equal(p.route,null);assert.equal(p.networkEnabled,false);assert.equal(p.requiredConsent,null);
 }
});
test('initial and refresh require separate authorization; unknown operation fails',()=>{
 const url='https://article.example.org/?private=secret-fixture';
 const initial=planSource(url,'INITIAL_CAPTURE'),refresh=planSource(url,'REFRESH_SOURCE');
 assert.equal(initial.requiredConsent,'INITIAL_CAPTURE_PERMISSION');
 assert.equal(refresh.requiredConsent,'EXPLICIT_REFRESH_PERMISSION');
 for(const plan of [initial,refresh]){
  assert.equal(plan.status,'CONSENT_AND_ADAPTER_REQUIRED');assert.equal(plan.rightsStatus,'UNKNOWN');
  assert.deepEqual(plan.fallback,['KEEP_URL','USER_PROVIDED_TEXT','USER_PROVIDED_SCREENSHOT']);
  assert.equal(plan.networkEnabled,false);assert.equal(plan.snapshot,null);
  assert.equal(JSON.stringify(plan).includes('secret-fixture'),false);
  for(const value of Object.values(plan.coverage))assert.deepEqual(value,{fetchStatus:'NOT_FETCHED',analysisStatus:'NOT_STARTED',coverage:'NONE'});
 }
 assert.throws(()=>planSource(url,'REANALYZE_SNAPSHOT'),/INVALID_SOURCE_OPERATION/);
 assert.throws(()=>planSource(url,{approved:true}),/INVALID_SOURCE_OPERATION/);
});
test('social platforms never select generic web adapter and candidate lists are isolated',()=>{
 assert.equal(routeFor('WEB').adapter,'PUBLIC_WEB');
 assert.equal(routeFor('YOUTUBE').adapter,'YOUTUBE_OFFICIAL');
 for(const name of ['INSTAGRAM','THREADS','TIKTOK','FACEBOOK','X'])assert.equal(routeFor(name).adapter,'PLATFORM_SPECIFIC');
 const a=routeFor('WEB');a.candidateStages.push('COMMENTS');
 assert.deepEqual(routeFor('WEB').candidateStages,['METADATA','ARTICLE']);
 assert.throws(()=>routeFor('__proto__'),/INVALID_PLATFORM/);
});

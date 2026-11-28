/** Verify API contracts survive migration on a reused PostgreSQL volume. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const base=process.env.API_BASE_URL || 'http://127.0.0.1:3000';
const token=process.env.DEMO_BEARER_TOKEN;
async function healthy(){
 for(let i=0;i<45;i++){
  try{if((await fetch(base+'/health')).ok)return;}catch{}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 throw Error('API failed health check after migration restart');
}
function post(url,id){
 return fetch(base+'/api/v1/bookmarks',{
  method:'POST',
  headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  body:JSON.stringify({url,clientRequestId:id}),
 });
}
test('legacy bookmark and request IDs survive PostgreSQL restart',{timeout:65000},async()=>{
 assert.ok(token && token.length>=20);
 assert.ok(process.env.GITHUB_RUN_ID,'Expected GitHub Actions context for deterministic replay');
 await healthy();
 const list=await fetch(base+'/api/v1/bookmarks?limit=100',{headers:{Authorization:'Bearer '+token}});
 assert.equal(list.status,200);
 const data=await list.json();
 assert.ok(data.data.some(x=>x.canonicalUrl==='https://example.com/m0-preexisting'),'legacy bookmark missing');
 const id='request-id-'+process.env.GITHUB_RUN_ID;
 const replay=await post('https://example.com/m0-idempotency',id);
 assert.equal(replay.status,201);
 const result=await replay.json();
 assert.equal(result.alreadySaved,true,'existing request ID should return saved bookmark');
 assert.equal(typeof result.data?.id,'string');
 const conflict=await post('https://example.com/post-restart-conflict',id);
 assert.equal(conflict.status,409);
});

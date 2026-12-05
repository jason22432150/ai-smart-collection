'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const {createSourceAiAnalysis}=require('./apps/api/dist/source-ai-analysis.cjs');
const pool=new Pool({host:'postgres',database:'smart_collection',user:'source_ai_worker',password:process.env.CI_AI_DB_PASSWORD,max:1,connectionTimeoutMillis:3000,statement_timeout:5000});
const ids=['e7200000-0000-4000-8000-000000000001','e7200000-0000-4000-8000-000000000002','e7200000-0000-4000-8000-000000000003'];
const input={grantId:ids[0],ownerId:process.env.CI_AI_OWNER,sessionId:process.env.CI_AI_SESSION,bookmarkId:process.env.CI_AI_BOOKMARK,snapshotId:'e7100000-0000-4000-8000-000000000011'};
let invoked=0;
const provider={key:'local-openai',model:'ci-fixture',async generate({messages}){
 invoked++;assert.equal(JSON.parse(messages[1].content).articleText,'Web fixture body <script>not executable</script>');
 return JSON.stringify({summary:'測試摘要',keyPoints:[{text:'測試重點',evidence:'Web fixture body'}],category:'OTHER',tags:['測試']});
}};
async function main(){
 const service=createSourceAiAnalysis({pool,provider});
 const reject=v=>assert.rejects(service.analyze(v),/source_ai_rejected/);
 for(const table of ['source_ai_grants','content_snapshots','source_storage_rights','auth_sessions','bookmarks'])
  await assert.rejects(pool.query('SELECT * FROM public.'+table),{code:'42501'});
 if(process.env.CI_AI_REVOKED==='1'){
  await reject({...input,grantId:ids[2]});assert.equal(invoked,0);
 }else{
  await reject({...input,grantId:randomUUID()});
  await reject({...input,ownerId:randomUUID()});
  await reject({...input,sessionId:randomUUID()});
  await reject({...input,grantId:ids[1]});
  await assert.rejects(createSourceAiAnalysis({pool,provider:{...provider,model:'different-model'}}).analyze(input),/source_ai_rejected/);
  assert.equal(invoked,0);
  const result=await service.analyze(input);
  assert.equal(result.result.summary,'測試摘要');
  assert.equal(result.snapshotId,input.snapshotId);
  assert.equal(result.persistentStorageAuthorized,false);
  assert.equal(result.sharingAuthorized,false);
  await reject(input);assert.equal(invoked,1);
 }
 console.log('SOURCE-04f restricted AI grant '+(process.env.CI_AI_REVOKED==='1'?'storage revocation':'single use')+' PASS');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(()=>pool.end());

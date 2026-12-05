'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const {createSourceAiAnalysis}=require('./apps/api/dist/source-ai-analysis.cjs');
const config={host:'postgres',database:'smart_collection',max:1,connectionTimeoutMillis:3000,statement_timeout:5000};
const worker=new Pool({...config,user:'source_ai_worker',password:process.env.CI_AI_DB_PASSWORD});
const operator=new Pool({...config,user:'source_ai_operator',password:process.env.CI_AI_OPERATOR_PASSWORD});
const input={ownerId:process.env.CI_AI_OWNER,sessionId:process.env.CI_AI_SESSION,bookmarkId:process.env.CI_AI_BOOKMARK,snapshotId:'e7100000-0000-4000-8000-000000000011'};
const ids=['e7300000-0000-4000-8000-000000000001','e7300000-0000-4000-8000-000000000002','e7300000-0000-4000-8000-000000000003','e7300000-0000-4000-8000-000000000004'];
const issueSql='SELECT public.issue_source_ai_grant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS outcome';
const revokeSql='SELECT public.revoke_source_ai_grant($1,$2) AS revoked';
const end=new Date(Date.now()+90000).toISOString(),retention=new Date(Date.now()+120000).toISOString();
const args=(grant,until=retention)=>[grant,input.ownerId,input.sessionId,input.bookmarkId,input.snapshotId,'local-openai','ci-durable','ci:explicit-ai-consent','EXPLICIT_AI_ANALYSIS_PERMISSION',end,until];
async function issue(a){return (await operator.query(issueSql,a)).rows[0].outcome;}
let summary='第一版摘要';
const service=createSourceAiAnalysis({pool:worker,persist:true,provider:{key:'local-openai',model:'ci-durable',async generate({messages}){
 assert.ok(JSON.parse(messages[1].content).articleText.includes('Web fixture body'));
 return JSON.stringify({summary,keyPoints:[{text:'測試重點',evidence:'Web fixture body'}],category:'OTHER',tags:['測試']});
}}});
async function main(){
 if(process.env.CI_AI_RESULT_REVOKE==='1'){
  assert.equal((await operator.query(revokeSql,[randomUUID(),ids[0]])).rows[0].revoked,false);
  assert.equal((await operator.query(revokeSql,[input.ownerId,ids[0]])).rows[0].revoked,true);
  assert.equal((await operator.query(revokeSql,[input.ownerId,ids[0]])).rows[0].revoked,true);
  return;
 }
 for(const pool of [worker,operator]){
  for(const table of ['source_ai_grants','source_ai_results','content_snapshots'])
   await assert.rejects(pool.query('SELECT * FROM public.'+table),{code:'42501'});
 }
 await assert.rejects(worker.query(issueSql,args(ids[0])),{code:'42501'});
 await assert.rejects(operator.query('SELECT public.source_ai_step($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...args(ids[0]).slice(0,7),null,'CLAIM']),{code:'42501'});
 const wrong=args(ids[0]);wrong[8]='STORAGE_APPROVED';assert.equal(await issue(wrong),null);
 const other=args(ids[0]);other[1]=randomUUID();assert.equal(await issue(other),null);
 assert.equal(await issue(args(ids[0])),'CREATED');
 assert.equal(await issue(args(ids[0])),'UNCHANGED');
 const first=await service.analyze({...input,grantId:ids[0]});
 assert.equal(first.storageOutcome,'CREATED');assert.match(first.analysisId,/^[0-9a-f-]{36}$/);
 assert.equal(await issue(args(ids[0])),null);
 assert.equal(await issue(args(ids[1])),'CREATED');
 const dup=await service.analyze({...input,grantId:ids[1]});
 assert.equal(dup.storageOutcome,'UNCHANGED');assert.equal(dup.analysisId,first.analysisId);
 summary='第二版摘要';
 assert.equal(await issue(args(ids[2])),'CREATED');
 const next=await service.analyze({...input,grantId:ids[2]});
 assert.equal(next.storageOutcome,'CREATED');assert.notEqual(next.analysisId,first.analysisId);
 assert.equal(await issue(args(ids[3],null)),'CREATED');
 await assert.rejects(service.analyze({...input,grantId:ids[3]}),/source_ai_rejected/);
 console.log('SOURCE-04g durable result, duplicate, new version, independent retention PASS');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([worker.end(),operator.end()]);});

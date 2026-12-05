'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {createServer}=require('node:http');
const {createSourceAiJobWorker}=require('./apps/api/dist/source-ai-job-worker.cjs');
const {createLocalAiProvider}=require('./apps/api/dist/source-ai-local-provider.cjs');
const config={host:'postgres',database:'smart_collection',max:1,connectionTimeoutMillis:3000,statement_timeout:5000};
const worker=new Pool({...config,user:'source_ai_worker',password:process.env.CI_AI_DB_PASSWORD});
const operator=new Pool({...config,user:'source_ai_operator',password:process.env.CI_AI_OPERATOR_PASSWORD});
const owner=process.env.CI_AI_OWNER,job=process.env.CI_AI_JOB,model='ci-job-model';
let calls=0;
const server=createServer(async(req,res)=>{
 calls++;
 assert.equal(req.url,'/v1/chat/completions');
 let raw='';for await(const chunk of req)raw+=chunk;
 const data=JSON.parse(raw);
 assert.equal(data.model,model);assert.equal(data.tools,undefined);
 assert.equal(JSON.parse(data.messages[1].content).articleText,'Web fixture body <script>not executable</script>');
 res.writeHead(200,{'Content-Type':'application/json'});
 res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({summary:'任務分析摘要',keyPoints:[{text:'任務重點',evidence:'Web fixture body'}],category:'OTHER',tags:['任務']})}}]}));
});
async function main(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const engine=createSourceAiJobWorker({pool:worker,provider:createLocalAiProvider({origin,model})});
 const approve='SELECT public.approve_source_ai_job($1,$2,$3,$4) AS result';
 const args=[owner,job,'ci:explicit-job-consent',new Date(Date.now()+90000).toISOString()];
 for(const pool of [worker,operator])await assert.rejects(pool.query('SELECT * FROM public.source_ai_jobs'),{code:'42501'});
 await assert.rejects(worker.query(approve,args),{code:'42501'});
 await assert.rejects(operator.query('SELECT public.reserve_source_ai_job($1,$2)',['local-openai',model]),{code:'42501'});
 // Previous transient-only fixture consumed its grant but could not persist.
 await operator.query('SELECT public.revoke_source_ai_grant($1,$2)',[owner,'e7300000-0000-4000-8000-000000000004']);
 await assert.rejects(worker.query('SELECT * FROM public.list_source_ai_pending(10)'),{code:'42501'});
 const pending=await operator.query('SELECT * FROM public.list_source_ai_pending(10)');
 assert.equal(pending.rows.length,1);assert.equal(pending.rows[0].job_id,job);
 assert.equal(pending.rows[0].owner_id,owner);assert.equal(pending.rows[0].model_key,model);
 assert.ok(!('article_text' in pending.rows[0])&&!('grant_id' in pending.rows[0]));
 assert.equal(await engine.runOnce(),'IDLE');assert.equal(calls,0);
 assert.equal((await operator.query(approve,args)).rows[0].result,'APPROVED');
 assert.equal((await operator.query(approve,args)).rows[0].result,null);
 const wrong=createSourceAiJobWorker({pool:worker,provider:createLocalAiProvider({origin,model:'wrong-model'})});
 assert.equal(await wrong.runOnce(),'IDLE');assert.equal(calls,0);
 assert.equal(await engine.runOnce(),'COMPLETED');assert.equal(calls,1);
 assert.equal(await engine.runOnce(),'IDLE');assert.equal(calls,1);
 console.log('SOURCE-04i one-shot approved job and actual loopback model protocol PASS');
}
main().catch(e=>{console.error(e.name,e.code??'',e.message);process.exitCode=1;}).finally(async()=>{server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));await Promise.all([worker.end(),operator.end()]);});

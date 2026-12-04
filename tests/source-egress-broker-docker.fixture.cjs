'use strict';
// CI-only fixed synthetic DB fixture; no network or production credentials.
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {createEgressBroker}=require('./source-egress-broker.cjs');
const mode=process.argv[2];
assert.ok(['allow','deny','disconnect'].includes(mode));
assert.equal(process.getuid(),1000);
assert.deepEqual(Object.keys(require('node:os').networkInterfaces()),['lo']);
assert.ok(!Object.keys(process.env).some(k=>/^(AUTH_PRIVATE_|DATABASE_URL$|PGPASSWORD$|SOURCE_.*DB_PASSWORD)/.test(k)));
const job_id=randomUUID(),lease_id=randomUUID(),canonical_url='https://article.example.org/fixture';
let checks=0,cancels=0,claims=0;
const hash=createHash('sha256').update(canonical_url).digest('hex');
const pool={connect:async()=>({release(){},query:async(sql,p)=>{
 if(sql.includes('public.claim_source_fetch()')){
  assert.equal(++claims,1);
  return {rowCount:1,rows:[{job_id,lease_id,canonical_url,operation:'INITIAL_CAPTURE',lease_until:new Date(Date.now()+30000)}]};
 }
 if(sql.includes('public.check_source_fetch(')){
  assert.deepEqual(p,[job_id,lease_id,hash,hash,'INITIAL_CAPTURE']);
  checks++;return {rowCount:1,rows:[{valid:mode==='allow'||checks<2}]};
 }
 if(sql.includes('public.cancel_source_fetch(')){
  assert.deepEqual(p,[job_id,lease_id]);cancels++;return {rowCount:1,rows:[{cancelled:true}]};
 }
 assert.ok(['BEGIN','COMMIT','ROLLBACK',"SET LOCAL lock_timeout='1s'","SET LOCAL statement_timeout='5s'"].includes(sql));return {};
}})};
(async()=>{
 const r=await createEgressBroker({pool}).run({input:process.stdin,output:process.stdout});
 assert.deepEqual(r,{outcome:mode==='allow'?'VALIDATED':'REJECTED',networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
 assert.equal(checks,mode==='allow'?4:mode==='deny'?2:0);assert.equal(cancels,1);assert.equal(claims,1);
 // A successful rejection test is distinct from an unexpected broker failure.
 process.exitCode=mode==='allow'?0:3;
})().catch(()=>{process.exitCode=1;});

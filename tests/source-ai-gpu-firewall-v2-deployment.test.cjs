'use strict';
delete process.env.SOURCE_AI_GPU_TEST_SUPPORT;
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const txPath=path.join(root,'infra/gpu/source-ai-firewall-transaction.cjs');
const tx=require(txPath);
const read=p=>fs.readFileSync(path.join(root,p),'utf8');

test('V2 CLI lifecycle flags remain unavailable and cannot create state',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'source-ai-v2-cli-'));
 try{
  const state=path.join(dir,'state');
  for(const flag of ['--apply-v2','--restore-v2','--rollback-v2','--status-v2','--activate-v2']){
   const result=spawnSync(process.execPath,[txPath,flag,state],{encoding:'utf8',timeout:5000});
   assert.equal(result.status,2,flag);
   assert.equal(result.stdout,'',flag);
   assert.equal(result.stderr.trim(),'gpu_firewall_transaction_arguments_invalid',flag);
   assert.equal(fs.existsSync(state),false,flag);
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('production transaction module exposes no V2 APIs or test-only primitives',()=>{
 for(const name of ['applyV2Candidate','restoreV2Candidate','rollbackV2Candidate','statusV2Candidate','CONFIRM_V2','CONFIRM_ROLLBACK_V2','expectedSnapshotV2'])assert.equal(Object.hasOwn(tx,name),false,name);
 assert.equal(tx.__testSupport,undefined);
 const source=read('infra/gpu/source-ai-firewall-transaction.cjs');
 for(const name of ['applyV2Candidate','restoreV2Candidate','rollbackV2Candidate','statusV2Candidate','expectedSnapshotV2','CONFIRM_V2'])assert.ok(!source.includes(name),name);
 const bundle=read('infra/gpu/source-ai-install-bundle.cjs');
 const installer=read('infra/gpu/source-ai-install-disabled.cjs');
 assert.ok(!bundle.includes('source-ai-firewall-v2-transaction.support.cjs'));
 assert.ok(!installer.includes('source-ai-firewall-v2-transaction.support.cjs'));
});
 
test('installed firewall restore service remains V1-only and gates proxy startup',()=>{
 const restore=read('infra/gpu/source-ai-gpu-firewall-restore.service');
 const proxy=read('infra/gpu/source-ai-gpu-proxy.service');
 assert.match(restore,/ExecStartPre=\+\/usr\/bin\/node \/opt\/source-ai-gpu\/source-ai-firewall-transaction\.cjs --prepare-lock/);
 assert.match(restore,/ExecStart=\/usr\/bin\/flock --exclusive --nonblock --conflict-exit-code 75 --no-fork \/run\/source-ai-gpu\/maintenance\.lock \/usr\/bin\/node \/opt\/source-ai-gpu\/source-ai-firewall-transaction\.cjs --_locked --restore/);
 assert.match(restore,/SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD=1/);
 assert.match(restore,/Before=source-ai-gpu-proxy\.service/);
 assert.match(proxy,/Requires=source-ai-gpu-firewall-restore\.service/);
 assert.match(proxy,/After=network-online\.target source-ai-gpu-firewall-restore\.service/);
 assert.match(proxy,/flock --shared --nonblock --conflict-exit-code 75 --no-fork \/run\/source-ai-gpu\/maintenance\.lock/);
 assert.match(proxy,/RestartPreventExitStatus=75/);
 const transaction=read('infra/gpu/source-ai-firewall-transaction.cjs');
 assert.match(transaction,/runMaintenanceLocked\(mode,process\.execPath/);
 assert.match(transaction,/a\[0\]==='--status'\?'shared':'exclusive'/);
 for(const flag of ['--apply-v2','--restore-v2','--rollback-v2','--status-v2']){
  assert.ok(!restore.includes(flag),flag);
  assert.ok(!proxy.includes(flag),flag);
 }
});

test('offline bundle staging and disabled installation cannot activate V2 or services',()=>{
 const bundle=read('infra/gpu/source-ai-install-bundle.cjs');
 const installer=read('infra/gpu/source-ai-install-disabled.cjs');
 assert.match(bundle,/activation:false/);
 assert.match(bundle,/activated:false/);
 assert.match(installer,/activated:false/);
 assert.match(installer,/daemonReloaded:false/);
 assert.ok(!installer.includes('systemctl'));
 for(const source of [bundle,installer]){
  for(const flag of ['--apply-v2','--restore-v2','--rollback-v2','--status-v2'])assert.ok(!source.includes(flag),flag);
 }
});

test('V2 policy CLI is render-only and exposes no mutation operation',()=>{
 const policy=read('infra/gpu/source-ai-firewall-policy.cjs');
 assert.match(policy,/a\[0\]==='--render-v2'/);
 assert.ok(!policy.includes("a[0]==='--apply-v2'"));
 assert.ok(!policy.includes("a[0]==='--restore-v2'"));
 assert.ok(!policy.includes("a[0]==='--rollback-v2'"));
});


// SOURCE-04AC-011-R05, slice A: test-only selection envelope experiment.
// Never used by production. No filesystem lookup, kernel operation, service
// authorization or durable publication. The caller supplies already-reviewed
// synthetic journal metadata; actual version-aware journal validators and
// filesystem identity checks remain separate acceptance gates.
const {createHash}=require('node:crypto');
const digestBytes=b=>createHash('sha256').update(b).digest('hex');
const selectionKeys=['schemaVersion','generation','phase','policyVersion','journalSha256','policySha256','tableSha256','bundleSha256','migrationId'];
const hexDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const migrationIdValid=v=>typeof v==='string'&&/^[0-9a-f]{32}$/.test(v);
const validGeneration=v=>Number.isSafeInteger(v)&&v>0;
const selectionFailure=()=>{throw new Error('selection_candidate_invalid');};
function selectionCandidate(bytes,context){
 if(!Buffer.isBuffer(bytes)||bytes.length<2||bytes.length>4096)selectionFailure();
 let record;
 try{record=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{selectionFailure();}
 if(!record||typeof record!=='object'||Array.isArray(record)||
    Object.keys(record).length!==selectionKeys.length||!selectionKeys.every(k=>Object.hasOwn(record,k)))selectionFailure();
 // Canonical encoding for this proposed schema: fixed key order, no duplicate
 // keys, no alternate escapes/numeric spellings, exactly one newline.
 // This is an experimental constraint, not a change to legacy journals.
 const canonical=Buffer.from(JSON.stringify(Object.fromEntries(selectionKeys.map(k=>[k,record[k]])))+'\n');
 if(!bytes.equals(canonical))selectionFailure();
 if(record.schemaVersion!==1||!validGeneration(record.generation)||
    !['NORMAL','HOLD','HANDOFF_PENDING'].includes(record.phase)||
    ![1,2].includes(record.policyVersion)||
    !['journalSha256','policySha256','tableSha256','bundleSha256'].every(k=>hexDigest(record[k]))||
    !migrationIdValid(record.migrationId))selectionFailure();
 if(!context||!validGeneration(context.expectedGeneration)||
    record.generation!==context.expectedGeneration||
    record.migrationId!==context.expectedMigrationId||
    record.bundleSha256!==context.expectedBundleSha256||
    record.policyVersion!==context.expectedPolicyVersion)selectionFailure();
 // Derive the name from a validated integer, never accept an input path.
 const journalName='generation-'+record.generation+'.json';
 const artifact=context.artifact;
 if(!artifact||artifact.name!==journalName||!Buffer.isBuffer(artifact.bytes)||
    artifact.bytes.length<2||artifact.bytes.length>8192||
    digestBytes(artifact.bytes)!==record.journalSha256||
    artifact.generation!==record.generation||
    artifact.policyVersion!==record.policyVersion||
    artifact.policySha256!==record.policySha256||
    artifact.tableSha256!==record.tableSha256)selectionFailure();
 // Even NORMAL is only a candidate, never authorization to bind or mutate.
 return Object.freeze({generation:record.generation,phase:record.phase,policyVersion:record.policyVersion,journalName,activationAllowed:false});
}
function selectionFixture(overrides={}){
 const bytes=Buffer.from('{"fixture":"not a production journal"}\n');
 const record={schemaVersion:1,generation:7,phase:'HOLD',policyVersion:2,journalSha256:digestBytes(bytes),policySha256:'a'.repeat(64),tableSha256:'b'.repeat(64),bundleSha256:'c'.repeat(64),migrationId:'d'.repeat(32),...overrides};
 const context={expectedGeneration:record.generation,expectedMigrationId:record.migrationId,expectedBundleSha256:record.bundleSha256,expectedPolicyVersion:record.policyVersion,artifact:{name:'generation-'+record.generation+'.json',bytes,generation:record.generation,policyVersion:record.policyVersion,policySha256:record.policySha256,tableSha256:record.tableSha256}};
 return {record,context};
}
const selectionBytes=r=>Buffer.from(JSON.stringify(r)+'\n');
const rejectSelection=(bytes,ctx)=>assert.throws(()=>selectionCandidate(bytes,ctx),/^Error: selection_candidate_invalid$/);

test('R05 selection candidate derives exact generation for both versions; no phase authorizes activation',()=>{
 for(const policyVersion of [1,2])for(const phase of ['NORMAL','HOLD','HANDOFF_PENDING']){
  const {record,context}=selectionFixture({policyVersion,phase});
  assert.deepEqual(selectionCandidate(selectionBytes(record),context),{generation:7,phase,policyVersion,journalName:'generation-7.json',activationAllowed:false});
 }
});
test('R05 selection rejects missing, malformed, oversized, invalid UTF-8 and noncanonical records',()=>{
 const {record,context}=selectionFixture();
 for(const bytes of [null,'{}',Buffer.alloc(0),Buffer.alloc(4097),Buffer.from('{'),Buffer.from([0x7b,0xff,0x7d]),Buffer.from('null\n'),Buffer.from('[]\n'),Buffer.from(JSON.stringify(record)),Buffer.from(' '+JSON.stringify(record)+'\n'),Buffer.from(JSON.stringify(record).replace('"generation":7','"generation":7,"generation":7')+'\n')])rejectSelection(bytes,context);
});
test('R05 selection rejects unknown keys, missing keys and caller-supplied paths',()=>{
 const {record,context}=selectionFixture();
 for(const extra of [{path:'../../transaction.json'},{journalName:'generation-6.json'},{activationAllowed:true}]){
  rejectSelection(selectionBytes({...record,...extra}),context);
 }
 for(const k of selectionKeys){const invalid={...record};delete invalid[k];rejectSelection(selectionBytes(invalid),context);}
});
test('R05 selection rejects unsupported phases, schemas, versions and unsafe generation numbers',()=>{
 for(const overrides of [{phase:'READY'},{schemaVersion:2},{policyVersion:3},{generation:0},{generation:-1},{generation:1.1},{generation:Number.MAX_SAFE_INTEGER+1},{generation:'7'},{migrationId:'../migration'},{bundleSha256:'C'.repeat(64)}]){
  const {record,context}=selectionFixture(overrides);rejectSelection(selectionBytes(record),context);
 }
});
test('R05 selection rejects generation, approval identity, installed bundle and version disagreement',()=>{
 const {record,context}=selectionFixture();
 for(const change of [{expectedGeneration:6},{expectedGeneration:8},{expectedMigrationId:'e'.repeat(32)},{expectedBundleSha256:'f'.repeat(64)},{expectedPolicyVersion:1}])rejectSelection(selectionBytes(record),{...context,...change});
});
test('R05 selection never falls back to legacy, older, missing or foreign artifacts',()=>{
 const {record,context}=selectionFixture();
 for(const artifact of [null,{...context.artifact,name:'transaction.json'},{...context.artifact,name:'generation-6.json'},{...context.artifact,name:'../generation-7.json'},{...context.artifact,generation:8},{...context.artifact,policyVersion:1}])rejectSelection(selectionBytes(record),{...context,artifact});
});
test('R05 selection rejects changed journal bytes, policy and table digests and oversized artifacts',()=>{
 const {record,context}=selectionFixture();
 for(const change of [{bytes:Buffer.from('{}\n')},{bytes:Buffer.alloc(8193)},{policySha256:'f'.repeat(64)},{tableSha256:'f'.repeat(64)}])rejectSelection(selectionBytes(record),{...context,artifact:{...context.artifact,...change}});
});
test('R05 selection experiment remains confined to this CI test and no production entry refers to it',()=>{
 for(const file of ['infra/gpu/source-ai-firewall-transaction.cjs','infra/gpu/source-ai-install-bundle.cjs','infra/gpu/source-ai-install-disabled.cjs','infra/gpu/source-ai-gpu-proxy.service','infra/gpu/source-ai-gpu-firewall-restore.service']){
  const source=read(file);assert.ok(!source.includes('selectionCandidate'),file);assert.ok(!source.includes('source-ai-gpu-firewall-v2-deployment.test.cjs'),file);
 }
});

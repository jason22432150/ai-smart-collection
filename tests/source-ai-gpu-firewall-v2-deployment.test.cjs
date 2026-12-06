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

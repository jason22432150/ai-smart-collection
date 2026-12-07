'use strict';
process.env.SOURCE_AI_GPU_TEST_SUPPORT='1';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {render}=require('../infra/gpu/source-ai-firewall-policy.cjs');
const {apply,rollback,status,expectedSnapshot,sha,CONFIRM}=require('../infra/gpu/source-ai-firewall-transaction.cjs');
const config={address:'192.168.250.1',workerAddress:'192.168.250.2',iface:'gpuin0',tlsPort:'18443',upstreamPort:'18080'};
function fixture(options={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'source-ai-fw-transaction-'));let table=options.table??null;const calls=[];
 const command=args=>{
  calls.push(args);
  if(args[0]==='--json'&&args[1]==='list'&&args[2]==='ruleset')return {status:0,stdout:JSON.stringify({nftables:table===null?[]:[{table:{family:'inet',name:'source_ai_gpu'}}]})};
  if(args[0]==='--stateless'&&args[1]==='list')return table===null?{status:1,stdout:''}:{status:0,stdout:table};
  if(args[0]==='--check')return {status:options.checkStatus??0,stdout:''};
  if(args[0]==='--file'){if((options.applyStatus??0)===0)table=options.applyTable??expectedSnapshot(config);return {status:options.applyStatus??0,stdout:''};}
  if(args[0]==='delete'&&args[1]==='table'){if(options.deleteStatus&&options.deleteStatus!==0)return {status:options.deleteStatus,stdout:''};table=null;return {status:0,stdout:''};}
  return {status:127,stdout:''};
 };
 const stateDir=path.join(root,'state'),deps={platform:'linux',uid:process.getuid(),rootRequired:false,command,auditFn:options.auditFn||(()=>({status:'READY_FOR_OPERATOR_REVIEW'})),tempRoot:root};
 return {root,stateDir,deps,calls,get table(){return table;},set table(v){table=v;},cleanup(){fs.rmSync(root,{recursive:true,force:true});}};
}
const policyHash=sha(render(config));
function doApply(f,overrides={}){return apply({config,approvedPolicySha256:policyHash,confirmation:CONFIRM,stateDir:f.stateDir,...overrides},f.deps);}
test('requires an exact policy digest and explicit apply confirmation before commands',()=>{
 const f=fixture();try{assert.throws(()=>doApply(f,{approvedPolicySha256:'0'.repeat(64)}),/gpu_firewall_policy_approval_mismatch/);assert.throws(()=>doApply(f,{confirmation:'yes'}),/gpu_firewall_explicit_confirmation_required/);assert.equal(f.calls.length,0);assert.equal(fs.existsSync(path.join(f.stateDir,'transaction.json')),false);}finally{f.cleanup();}
});
test('refuses any preflight report that is not READY_FOR_OPERATOR_REVIEW',()=>{
 const f=fixture({auditFn:()=>({status:'REVIEW_REQUIRED'})});try{assert.throws(()=>doApply(f),/gpu_firewall_preflight_requires_manual_review/);assert.equal(f.calls.length,0);}finally{f.cleanup();}
});
test('refuses an existing dedicated table without flushing or replacing it',()=>{
 const existing='table inet source_ai_gpu {\n chain foreign { }\n}',f=fixture({table:existing});try{assert.throws(()=>doApply(f),/gpu_firewall_dedicated_table_already_exists/);assert.equal(f.table,existing);assert.ok(!f.calls.some(a=>a[0]==='--file'||a[0]==='delete'||a[0]==='flush'));}finally{f.cleanup();}
});
test('nft --check failure never applies rules or creates a transaction journal',()=>{
 const f=fixture({checkStatus:1});try{assert.throws(()=>doApply(f),/gpu_firewall_nft_check_failed/);assert.equal(f.table,null);assert.equal(fs.existsSync(path.join(f.stateDir,'transaction.json')),false);assert.ok(!f.calls.some(a=>a[0]==='--file'));}finally{f.cleanup();}
});
test('applies only the dedicated table and records an active rollback journal',()=>{
 const f=fixture();try{const r=doApply(f);assert.equal(r.status,'active');assert.equal(r.table,'inet source_ai_gpu');assert.equal(r.persistent,false);assert.equal(r.rollbackRequired,true);assert.equal(f.table,expectedSnapshot(config));const state=JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8'));assert.equal(state.status,'active');assert.equal(state.policySha256,policyHash);assert.ok(state.tableSha256);assert.ok(f.calls.some(a=>a[0]==='--check'&&a[1]==='--file'));assert.ok(f.calls.some(a=>a[0]==='--file'));assert.ok(!f.calls.some(a=>a[0]==='flush'));}finally{f.cleanup();}
});
test('rolls back only the unchanged dedicated table and preserves a journal',()=>{
 const f=fixture();try{doApply(f);const r=rollback({stateDir:f.stateDir},f.deps);assert.equal(r.status,'rolled_back');assert.equal(f.table,null);const state=JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8'));assert.equal(state.status,'rolled_back');assert.ok(f.calls.some(a=>a[0]==='delete'&&a[1]==='table'&&a[2]==='inet'&&a[3]==='source_ai_gpu'));}finally{f.cleanup();}
});
test('refuses rollback after the dedicated table has drifted',()=>{
 const f=fixture();try{doApply(f);f.table=f.table+'\nadd rule inet source_ai_gpu gpu_input tcp dport 18081 drop';assert.throws(()=>rollback({stateDir:f.stateDir},f.deps),/gpu_firewall_rollback_refused_drift/);assert.ok(f.table.includes('18081'));assert.ok(!f.calls.some(a=>a[0]==='delete'));}finally{f.cleanup();}
});
test('restores only an approved active transaction after the runtime table is absent',()=>{
 const f=fixture();try{
  doApply(f);const original=sha(f.table);f.table=null;
  const r=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore({stateDir:f.stateDir},f.deps);
  assert.equal(r.status,'active');assert.equal(r.restored,true);assert.equal(sha(f.table),original);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8')).status,'active');
  assert.ok(f.calls.some(a=>a[0]==='--check'&&a[1]==='--file'));
 }finally{f.cleanup();}
});
test('restore refuses an existing unmanaged or drifted dedicated table',()=>{
 const f=fixture();try{
  doApply(f);f.table=null;
  const restore=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore;
  f.table='foreign table';
  assert.throws(()=>restore({stateDir:f.stateDir},f.deps),/gpu_firewall_restore_refused_existing_table/);
  assert.equal(f.table,'foreign table');
 }finally{f.cleanup();}
});
test('restore requires fresh host preflight approval and leaves absent table untouched',()=>{
 const f=fixture();try{
  doApply(f);f.table=null;f.deps.auditFn=()=>({status:'REVIEW_REQUIRED'});
  const restore=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore;
  assert.throws(()=>restore({stateDir:f.stateDir},f.deps),/gpu_firewall_restore_preflight_requires_manual_review/);
  assert.equal(f.table,null);
 }finally{f.cleanup();}
});
test('restore syntax check failure leaves the approved table absent',()=>{
 const f=fixture();try{
  doApply(f);f.table=null;
  const original=f.deps.command;f.deps.command=args=>args[0]==='--check'?{status:1,stdout:''}:original(args);
  const restore=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore;
  assert.throws(()=>restore({stateDir:f.stateDir},f.deps),/gpu_firewall_nft_check_failed/);
  assert.equal(f.table,null);
 }finally{f.cleanup();}
});
test('restore leaves the active journal retryable when nft rejects the batch without creating a table',()=>{
 const f=fixture();try{
  doApply(f);f.table=null;
  const original=f.deps.command;
  f.deps.command=args=>args[0]==='--file'?{status:1,stdout:''}:original(args);
  const restore=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore;
  assert.throws(()=>restore({stateDir:f.stateDir},f.deps),/gpu_firewall_restore_apply_failed/);
  assert.equal(f.table,null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8')).status,'active');
  assert.equal(status({stateDir:f.stateDir},f.deps).status,'missing');
 }finally{f.cleanup();}
});
test('restore marks recovery required when nft reports failure but leaves a table behind',()=>{
 const f=fixture();try{
  doApply(f);f.table=null;
  const original=f.deps.command;
  f.deps.command=args=>{
   if(args[0]==='--file'){
    f.table='table inet source_ai_gpu { chain foreign { } }';
    return {status:1,stdout:''};
   }
   return original(args);
  };
  const restore=require('../infra/gpu/source-ai-firewall-transaction.cjs').restore;
  assert.throws(()=>restore({stateDir:f.stateDir},f.deps),/gpu_firewall_restore_apply_failed_recovery_required/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8')).status,'recovery_required');
  assert.equal(status({stateDir:f.stateDir},f.deps).status,'drift');
  assert.ok(f.table.includes('foreign'));
 }finally{f.cleanup();}
});
test('status reports drift rather than claiming an altered table is active',()=>{
 const f=fixture();try{doApply(f);f.table=f.table+'\nextra rule';const r=status({stateDir:f.stateDir},f.deps);assert.equal(r.status,'drift');assert.equal(r.active,false);}finally{f.cleanup();}
});
test('status reports an unmanaged table when no transaction journal exists',()=>{
 const f=fixture({table:'unmanaged table'});try{const r=status({stateDir:f.stateDir},f.deps);assert.equal(r.status,'unmanaged_table');assert.equal(r.active,false);}finally{f.cleanup();}
});
test('status is read-only and does not create a missing state directory',()=>{
 const f=fixture();try{const r=status({stateDir:f.stateDir},f.deps);assert.equal(r.status,'not_installed');assert.equal(fs.existsSync(f.stateDir),false);}finally{f.cleanup();}
});
test('rollback refuses a missing state directory without creating it',()=>{
 const f=fixture();try{assert.throws(()=>rollback({stateDir:f.stateDir},f.deps),/gpu_firewall_transaction_not_found/);assert.equal(fs.existsSync(f.stateDir),false);}finally{f.cleanup();}
});
test('atomic nft apply failure records failure and leaves no table',()=>{
 const f=fixture({applyStatus:1});try{assert.throws(()=>doApply(f),/gpu_firewall_atomic_apply_failed/);assert.equal(f.table,null);const state=JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8'));assert.equal(state.status,'failed');}finally{f.cleanup();}
});
test('post-apply mismatch is retained for manual recovery, never deleted blindly',()=>{
 const f=fixture({applyTable:'unexpected table content'});try{assert.throws(()=>doApply(f),/gpu_firewall_post_apply_verification_failed/);assert.equal(f.table,'unexpected table content');const state=JSON.parse(fs.readFileSync(path.join(f.stateDir,'transaction.json'),'utf8'));assert.equal(state.status,'recovery_required');assert.ok(!f.calls.some(a=>a[0]==='delete'));}finally{f.cleanup();}
});
test('archives a terminal transaction before a later explicit installation',()=>{
 const f=fixture();try{doApply(f);rollback({stateDir:f.stateDir},f.deps);const r=doApply(f);assert.equal(r.status,'active');assert.ok(fs.readdirSync(f.stateDir).some(n=>/^transaction-rolled_back-/.test(n)));}finally{f.cleanup();}
});
test('does not change permissions on a pre-existing unsafe state directory',()=>{
 const f=fixture();try{
  fs.mkdirSync(f.stateDir,{mode:0o755});fs.chmodSync(f.stateDir,0o755);
  assert.throws(()=>doApply(f),/gpu_firewall_state_directory_unsafe/);
  assert.equal(fs.statSync(f.stateDir).mode&0o777,0o755);
 }finally{f.cleanup();}
});
test('rejects symlinked state directories',()=>{
 const f=fixture(),target=path.join(f.root,'real-state'),link=path.join(f.root,'link-state');try{fs.mkdirSync(target,{mode:0o700});fs.symlinkSync(target,link);assert.throws(()=>apply({config,approvedPolicySha256:policyHash,confirmation:CONFIRM,stateDir:link},f.deps),/gpu_firewall_state_parent_unsafe|gpu_firewall_state_directory_unsafe/);}finally{f.cleanup();}
});

const {expectedSnapshotV2,validateJournal:validateV2Journal}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
const {normalizeSnapshot,restore,validateJournal}=require('../infra/gpu/source-ai-firewall-transaction.cjs');
const {renderV2}=require('../infra/gpu/source-ai-firewall-policy.cjs');
const v2={...config,version:2,proxyUid:'61001'};
const observedV2=[
 'table inet source_ai_gpu {',
 ' chain gpu_input {',
 '  type filter hook input priority filter - 10; policy accept;',
 '  iifname != "lo" tcp dport 18080 counter drop',
 '  iifname "gpuin0" ip saddr 192.168.250.2 ip daddr 192.168.250.1 tcp dport 18443 counter accept',
 '  tcp dport 18443 counter drop',
 ' }',
 ' chain gpu_output {',
 '  type filter hook output priority filter - 10; policy accept;',
 '  meta skuid 61001 jump gpu_proxy_egress',
 ' }',
 ' chain gpu_proxy_egress {',
 '  oifname "lo" ip saddr 127.0.0.1 ip daddr 127.0.0.1 tcp dport 18080 ct direction original ct state { established, new } ct original ip saddr 127.0.0.1 ct original ip daddr 127.0.0.1 ct original proto-dst 18080 counter accept',
 '  oifname "gpuin0" ip saddr 192.168.250.1 ip daddr 192.168.250.2 tcp sport 18443 ct direction reply ct state established ct original ip saddr 192.168.250.2 ct original ip daddr 192.168.250.1 ct original proto-dst 18443 counter accept',
 '  counter drop',
 ' }',
 '}'
].join('\n');
const journalV2={version:2,status:'active',config:v2,previousTable:'absent',policySha256:sha(renderV2(v2)),tableSha256:sha(normalizeSnapshot(observedV2))};
test('v1 historical hashes and original journal remain compatible',()=>{
 // Observed in real nftables CI #443/#444 for this exact fixture.
 assert.equal(policyHash,'2bb4c50a2ee49a863ada5cc170c943f6b5845c4231d5ebf187a896614c793ea1');
 assert.equal(sha(expectedSnapshot(config)),'5b7e8786404cb0a2cbc3833ab5dd5c16541d033b00e392a915d28f04adf41c4f');
 const state={version:1,status:'active',config,previousTable:'absent',policySha256:policyHash,tableSha256:sha(expectedSnapshot(config))};
 assert.equal(validateJournal(state,1),state);
 assert.throws(()=>validateJournal(state,2),/gpu_firewall_state_invalid/);
});
test('v2 snapshot matches actual Ubuntu nftables representation recorded in CI #444',()=>{
 assert.equal(expectedSnapshotV2(v2),normalizeSnapshot(observedV2));
 assert.equal(expectedSnapshotV2(v2),normalizeSnapshot(observedV2.replaceAll('counter','counter packets 5 bytes 256')));
 assert.notEqual(sha(expectedSnapshotV2({...v2,proxyUid:'61003'})),journalV2.tableSha256);
 assert.equal(validateV2Journal(journalV2,2),journalV2);
 const {tableSha256,...prepared}=journalV2;
 assert.equal(validateV2Journal({...prepared,status:'prepared'},2).status,'prepared');
 assert.equal(validateV2Journal({...journalV2,status:'rolled_back',rolledBackAt:'2026-12-06T00:00:00.000Z'},2).status,'rolled_back');
});
test('v2 requires exact version, config, policy digest and table digest',()=>{
 for(const patch of [
  {version:1},{version:'2'},{status:'unknown'},{previousTable:'present'},
  {policySha256:policyHash},{policySha256:'0'.repeat(64)},{policySha256:[journalV2.policySha256]},
  {tableSha256:undefined},{tableSha256:'0'.repeat(64)},{tableSha256:sha(expectedSnapshot(config))},
  {config:{...v2,proxyUid:'61003'}},{config:{...v2,version:1}},
  {config:{...v2,extra:true}},{config:null},{config:[]},
  {status:'prepared'},{restoredAt:'invalid'},{tableAlreadyAbsent:true},{unexpected:true}
 ])assert.throws(()=>validateV2Journal({...journalV2,...patch},2),/gpu_firewall_state_invalid/);
 assert.throws(()=>validateJournal(journalV2),/gpu_firewall_state_invalid/);
 assert.throws(()=>validateJournal(journalV2,3),/gpu_firewall_state_invalid/);
});
test('legacy mutation entry point refuses v2 config even with a valid ingress hash',()=>{
 const f=fixture();try{
  assert.throws(()=>doApply(f,{config:v2}),/gpu_firewall_state_invalid/);
  assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.stateDir),false);
 }finally{f.cleanup();}
});
test('legacy controller refuses v2 journal before any nft calls; does not auto-upgrade or overwrite',()=>{
 const f=fixture();try{
  fs.mkdirSync(f.stateDir,{mode:0o700});
  const file=path.join(f.stateDir,'transaction.json'),original=JSON.stringify(journalV2)+'\n';
  fs.writeFileSync(file,original,{mode:0o600});
  for(const operation of [()=>doApply(f),()=>restore({stateDir:f.stateDir},f.deps),()=>rollback({stateDir:f.stateDir},f.deps),()=>status({stateDir:f.stateDir},f.deps)]){
   assert.throws(operation,/gpu_firewall_state_invalid/);
  }
  assert.equal(f.calls.length,0);assert.equal(fs.readFileSync(file,'utf8'),original);
 }finally{f.cleanup();}
});
test('legacy journal cannot hide a v2 config under a v1 digest',()=>{
 const state={version:1,status:'active',config:v2,policySha256:policyHash,tableSha256:sha(expectedSnapshot(config))};
 assert.throws(()=>validateJournal(state,1),/gpu_firewall_state_invalid/);
});

const {spawnSync}=require('node:child_process');
const lockPath=f=>path.join(f.root,'source-ai-gpu-firewall.lock');
function runCompetingController(f,operation,crash=false){
 const modulePath=require.resolve('../infra/gpu/source-ai-firewall-transaction.cjs');
 const code=String.raw`
  const fs=require('node:fs'),path=require('node:path');
  const [file,root,configJson,operation,crash]=process.argv.slice(1);
  const m=require(file),config=JSON.parse(configJson);
  const stateDir=path.join(root,'competing-state');
  const deps={platform:'linux',uid:process.getuid(),rootRequired:false,tempRoot:root,
   auditFn:()=>{if(crash==='yes')process.kill(process.pid,'SIGKILL');throw Error('unexpected_competing_audit');},
   command:()=>{throw Error('unexpected_competing_nft');}};
  try{
   if(operation==='apply')m.apply({config,approvedPolicySha256:m.sha(require(path.join(path.dirname(file),'source-ai-firewall-policy.cjs')).render(config)),confirmation:m.CONFIRM,stateDir},deps);
   else m[operation]({stateDir},deps);
   process.exitCode=91;
  }catch(e){console.error(e.message);process.exitCode=2;}
 `;
 return spawnSync(process.execPath,['-e',code,modulePath,f.root,JSON.stringify(config),operation,crash?'yes':'no'],{encoding:'utf8',timeout:10000});
}
test('all public operations reject a concurrent process even with a different journal directory',()=>{
 const f=fixture();try{
  f.deps.auditFn=()=>{
   assert.equal(fs.statSync(lockPath(f)).mode&0o777,0o700);
   for(const operation of ['apply','restore','rollback','status']){
    const r=runCompetingController(f,operation);
    assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/^gpu_firewall_transaction_busy\s*$/);
   }
   assert.equal(fs.existsSync(path.join(f.root,'competing-state')),false);
   return {status:'READY_FOR_OPERATOR_REVIEW'};
  };
  assert.equal(doApply(f).status,'active');
  assert.equal(fs.existsSync(lockPath(f)),false);
  assert.equal(status({stateDir:f.stateDir},f.deps).status,'active');
  assert.equal(rollback({stateDir:f.stateDir},f.deps).status,'rolled_back');
 }finally{f.cleanup();}
});
test('a killed controller leaves a stale lock; subsequent operations fail closed',()=>{
 const f=fixture();try{
  const child=runCompetingController(f,'apply',true);
  assert.equal(child.signal,'SIGKILL');assert.equal(child.status,null);
  assert.equal(fs.statSync(lockPath(f)).mode&0o777,0o700);
  for(const op of [()=>doApply(f),()=>restore({stateDir:f.stateDir},f.deps),()=>rollback({stateDir:f.stateDir},f.deps),()=>status({stateDir:f.stateDir},f.deps)]){
   assert.throws(op,/gpu_firewall_transaction_busy/);
  }
  assert.equal(f.calls.length,0);
  assert.equal(fs.existsSync(f.stateDir),false);
  assert.equal(fs.existsSync(lockPath(f)),true);
 }finally{f.cleanup();}
});
test('lock is released on normal validation, audit and nft failures',()=>{
 const f=fixture({applyStatus:1});try{
  assert.throws(()=>doApply(f,{confirmation:'no'}),/gpu_firewall_explicit_confirmation_required/);
  assert.equal(fs.existsSync(lockPath(f)),false);
  f.deps.auditFn=()=>{throw Error('test_audit_failure');};
  assert.throws(()=>doApply(f),/test_audit_failure/);
  assert.equal(fs.existsSync(lockPath(f)),false);
  f.deps.auditFn=()=>({status:'READY_FOR_OPERATOR_REVIEW'});
  assert.throws(()=>doApply(f),/gpu_firewall_atomic_apply_failed/);
  assert.equal(fs.existsSync(lockPath(f)),false);
  assert.equal(status({stateDir:f.stateDir},f.deps).status,'missing');
  assert.equal(fs.existsSync(lockPath(f)),false);
 }finally{f.cleanup();}
});
test('lock refuses pre-existing files, symlinks and directories without modifying them',()=>{
 for(const kind of ['file','symlink','directory']){
  const f=fixture();try{
   const target=path.join(f.root,'target');
   fs.mkdirSync(target,{mode:0o700});
   const p=lockPath(f);
   if(kind==='file')fs.writeFileSync(p,'foreign',{mode:0o600});
   else if(kind==='symlink')fs.symlinkSync(target,p);
   else fs.mkdirSync(p,{mode:0o755});
   const before=fs.lstatSync(p);
   assert.throws(()=>doApply(f),/gpu_firewall_transaction_busy/);
   const after=fs.lstatSync(p);
   assert.equal(before.ino,after.ino);assert.equal(before.mode,after.mode);
   assert.equal(f.calls.length,0);
   assert.equal(fs.existsSync(f.stateDir),false);
  }finally{f.cleanup();}
 }
});
test('unsafe lock root fails before journal or nft access',()=>{
 const f=fixture();try{
  const unsafe=path.join(f.root,'unsafe');fs.mkdirSync(unsafe,{mode:0o777});fs.chmodSync(unsafe,0o777);
  f.deps.tempRoot=unsafe;
  assert.throws(()=>doApply(f),/gpu_firewall_lock_root_unsafe/);
  assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.stateDir),false);
  assert.equal(fs.readdirSync(unsafe).length,0);
 }finally{f.cleanup();}
});
test('release refuses a non-empty or replaced lock instead of recursively deleting it',()=>{
 for(const replaced of [false,true]){
  const f=fixture();try{
   f.deps.auditFn=()=>{
    if(replaced){
     fs.renameSync(lockPath(f),lockPath(f)+'.original');
     fs.mkdirSync(lockPath(f),{mode:0o700});
    }
    fs.writeFileSync(path.join(lockPath(f),'unexpected'),'retain');
    return {status:'REVIEW_REQUIRED'};
   };
   assert.throws(()=>doApply(f),/gpu_firewall_lock_release_failed/);
   assert.equal(fs.readFileSync(path.join(lockPath(f),'unexpected'),'utf8'),'retain');
   assert.equal(f.calls.length,0);
  }finally{f.cleanup();}
 }
});

const {applyV2Candidate,CONFIRM_V2}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
const cleanV2=()=>({status:'READY_FOR_OPERATOR_REVIEW',policyVersion:2,proxyUid:v2.proxyUid,applyAllowed:false,checks:{proxy_identity:'pass',proxy_uid_idle:'pass',proxy_uid_return_route:'pass',existing_egress_interactions:'pass'}});
function candidateFixture(options={}){
 const f=fixture({applyTable:expectedSnapshotV2(v2),...options});
 f.deps.auditV2Fn=cleanV2;
 return f;
}
function doV2(f,overrides={}){
 return applyV2Candidate({config:v2,approvedPolicySha256:sha(renderV2(v2)),confirmation:CONFIRM_V2,stateDir:f.stateDir,...overrides},f.deps);
}
const journalFile=f=>path.join(f.stateDir,'transaction.json');
const journal=f=>JSON.parse(fs.readFileSync(journalFile(f),'utf8'));
test('V2 candidate is confined to test support; production module and CLI remain V1-only',()=>{
 const production=require('../infra/gpu/source-ai-firewall-transaction.cjs');
 for(const name of ['applyV2Candidate','restoreV2Candidate','rollbackV2Candidate','statusV2Candidate','CONFIRM_V2','CONFIRM_ROLLBACK_V2','expectedSnapshotV2'])assert.equal(Object.hasOwn(production,name),false,name);
 const f=candidateFixture();try{
  for(const deps of [{},{...f.deps,rootRequired:true},{...f.deps,command:undefined},{...f.deps,auditV2Fn:undefined}]){
   assert.throws(()=>applyV2Candidate({config:v2,stateDir:f.stateDir},deps),/gpu_firewall_v2_activation_unavailable/);
  }
  const file=require.resolve('../infra/gpu/source-ai-firewall-transaction.cjs');
  const result=spawnSync(process.execPath,[file,'--apply-v2'],{encoding:'utf8',timeout:5000});
  assert.equal(result.status,2);assert.match(result.stderr,/gpu_firewall_transaction_arguments_invalid/);
  assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.stateDir),false);
 }finally{f.cleanup();}
});
test('V2 requires separate confirmation, exact digest and strict configuration before nft',()=>{
 const f=candidateFixture();try{
  assert.throws(()=>doV2(f,{confirmation:CONFIRM}),/gpu_firewall_explicit_confirmation_required/);
  assert.throws(()=>doV2(f,{approvedPolicySha256:policyHash}),/gpu_firewall_policy_approval_mismatch/);
  assert.throws(()=>doV2(f,{config:{...v2,unexpected:true}}),/gpu_firewall_state_invalid/);
  assert.equal(f.calls.length,0);assert.equal(fs.existsSync(f.stateDir),false);
 }finally{f.cleanup();}
});
test('V2 first installation rejects any prior journal, even a terminal v1 or v2 journal',()=>{
 for(const state of [{version:1,status:'rolled_back',config,policySha256:policyHash},{...journalV2,status:'rolled_back'},journalV2]){
  const f=candidateFixture();try{
   fs.mkdirSync(f.stateDir,{mode:0o700});
   const original=JSON.stringify(state)+'\n';fs.writeFileSync(journalFile(f),original,{mode:0o600});
   assert.throws(()=>doV2(f),/gpu_firewall_transaction_already_exists/);
   assert.equal(f.calls.length,0);assert.equal(fs.readFileSync(journalFile(f),'utf8'),original);
  }finally{f.cleanup();}
 }
});
test('V2 first and repeated preflight fail closed on review, wrong UID or missing checks',()=>{
 for(const patch of [{status:'REVIEW_REQUIRED'},{proxyUid:'61003'},{policyVersion:1},{applyAllowed:true},{checks:{}}]){
  const f=candidateFixture();try{
   f.deps.auditV2Fn=()=>({...cleanV2(),...patch});
   assert.throws(()=>doV2(f),/gpu_firewall_v2_preflight_requires_manual_review/);
   assert.equal(f.calls.length,0);assert.equal(fs.existsSync(journalFile(f)),false);
  }finally{f.cleanup();}
 }
 const f=candidateFixture();try{
  let n=0;f.deps.auditV2Fn=()=>++n===1?cleanV2():{...cleanV2(),status:'BLOCKED'};
  assert.throws(()=>doV2(f),/gpu_firewall_v2_preflight_requires_manual_review/);
  assert.equal(n,2);assert.ok(!f.calls.some(a=>a[0]==='--file'));assert.equal(fs.existsSync(journalFile(f)),false);
 }finally{f.cleanup();}
});
test('V2 checks exclusive atomic batch, publishes prepared before nft and verifies active journal',()=>{
 const f=candidateFixture();try{
  let reviews=0;f.deps.auditV2Fn=()=>{reviews++;return cleanV2();};
  const original=f.deps.command;
  f.deps.command=args=>{
   if(args[0]==='--check'||args[0]==='--file'){
    const file=args.at(-1);
    assert.equal(fs.readFileSync(file,'utf8'),'create table inet source_ai_gpu\n'+renderV2(v2));
    assert.equal(fs.statSync(file).mode&0o777,0o600);
    if(args[0]==='--file'){assert.equal(reviews,2);assert.equal(journal(f).status,'prepared');validateV2Journal(journal(f),2);}
   }
   return original(args);
  };
  const result=doV2(f);assert.equal(result.status,'active');assert.equal(result.version,2);
  assert.equal(f.table,expectedSnapshotV2(v2));assert.equal(validateV2Journal(journal(f),2).status,'active');
  assert.equal(result.tableSha256,journal(f).tableSha256);assert.equal(fs.existsSync(lockPath(f)),false);
 }finally{f.cleanup();}
});
test('V2 refuses existing table, syntax failure and table appearing after check',()=>{
 for(const options of [{table:'foreign'},{checkStatus:1}]){
  const f=candidateFixture(options);try{
   assert.throws(()=>doV2(f),/gpu_firewall_(dedicated_table_already_exists|nft_check_failed)/);
   assert.equal(fs.existsSync(journalFile(f)),false);assert.ok(!f.calls.some(a=>a[0]==='--file'));
  }finally{f.cleanup();}
 }
 const f=candidateFixture();try{
  let n=0;f.deps.auditV2Fn=()=>{if(++n===2)f.table='foreign';return cleanV2();};
  assert.throws(()=>doV2(f),/gpu_firewall_dedicated_table_already_exists/);
  assert.equal(f.table,'foreign');assert.ok(!f.calls.some(a=>a[0]==='--file'));assert.equal(fs.existsSync(journalFile(f)),false);
 }finally{f.cleanup();}
});
test('V2 atomic failure and unexpected table are journaled without blind delete',()=>{
 for(const options of [{applyStatus:1},{applyTable:'foreign'}]){
  const f=candidateFixture(options);try{
   assert.throws(()=>doV2(f),/gpu_firewall_(atomic_apply_failed|post_apply_verification_failed)/);
   assert.equal(journal(f).status,options.applyStatus?'failed':'recovery_required');
   validateV2Journal(journal(f),2);assert.ok(!f.calls.some(a=>a[0]==='delete'));
  }finally{f.cleanup();}
 }
});
test('V2 unknown mutation outcome or failed active journal publication requires recovery',()=>{
 for(const stage of ['command','snapshot','journal']){
  const f=candidateFixture();try{
   const original=f.deps.command;let attempted=false;
   f.deps.command=args=>{
    if(args[0]==='--file'){attempted=true;if(stage==='command')throw Error('unknown');}
    if(attempted&&stage==='snapshot'&&args[0]==='--json')return {status:1,stdout:''};
    return original(args);
   };
   if(stage==='journal'){
    f.deps.io=Object.create(fs);
    f.deps.io.writeFileSync=(fd,data,...rest)=>{
     if(typeof data==='string'&&data.includes('"status":"active"'))throw Error('disk error');
     return fs.writeFileSync(fd,data,...rest);
    };
   }
   assert.throws(()=>doV2(f),/gpu_firewall_(v2_apply_state_unknown|state_write_failed_recovery_required)/);
   assert.equal(journal(f).status,'recovery_required');validateV2Journal(journal(f),2);
   assert.ok(!f.calls.some(a=>a[0]==='delete'));assert.equal(fs.existsSync(lockPath(f)),false);
  }finally{f.cleanup();}
 }
});

const {restoreV2Candidate,rollbackV2Candidate,statusV2Candidate,CONFIRM_ROLLBACK_V2}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
const identityV2=()=>({policyVersion:2,proxyUid:v2.proxyUid,applyAllowed:false,checks:{proxy_identity:'pass'}});
const idleV2=()=>({policyVersion:2,proxyUid:v2.proxyUid,applyAllowed:false,checks:{proxy_uid_idle:'pass'}});
function lifecycleFixture(options={}){
 const f=candidateFixture(options);
 f.deps.identityV2Fn=identityV2;f.deps.idleV2Fn=idleV2;
 return f;
}
const v2restore=f=>restoreV2Candidate({stateDir:f.stateDir},f.deps);
const v2status=f=>statusV2Candidate({stateDir:f.stateDir},f.deps);
const v2rollback=(f,confirmation=CONFIRM_ROLLBACK_V2)=>rollbackV2Candidate({stateDir:f.stateDir,confirmation},f.deps);
function installJournal(f,state=journalV2){
 fs.mkdirSync(f.stateDir,{mode:0o700});fs.writeFileSync(journalFile(f),JSON.stringify(state)+'\n',{mode:0o600});
}
test('V2 lifecycle remains explicitly test-only; missing journal status is read-only',()=>{
 const f=lifecycleFixture();try{
  for(const op of [restoreV2Candidate,rollbackV2Candidate,statusV2Candidate]){
   assert.throws(()=>op({stateDir:f.stateDir}),/gpu_firewall_v2_activation_unavailable/);
   assert.throws(()=>op({stateDir:f.stateDir},{...f.deps,rootRequired:true}),/gpu_firewall_v2_activation_unavailable/);
  }
  assert.deepEqual(v2status(f),{version:2,status:'not_installed',active:false});
  assert.equal(fs.existsSync(f.stateDir),false);
  f.table='foreign';assert.equal(v2status(f).status,'unmanaged_table');
  assert.throws(()=>v2restore(f),/gpu_firewall_transaction_not_found/);
  assert.throws(()=>v2rollback(f),/gpu_firewall_transaction_not_found/);
  assert.ok(!f.calls.some(a=>a[0]==='--file'||a[0]==='delete'));
 }finally{f.cleanup();}
});
test('V2 already-active restore and status revalidate identity, even without mutation',()=>{
 const f=lifecycleFixture();try{
  doV2(f);
  assert.equal(v2status(f).status,'active');assert.equal(v2restore(f).alreadyActive,true);
  for(const fn of [()=>({...identityV2(),proxyUid:'61003'}),()=>({...identityV2(),checks:{proxy_identity:'unknown'}}),()=>{throw Error('unavailable');}]){
   f.deps.identityV2Fn=fn;
   assert.equal(v2status(f).status,'identity_unverified');
   assert.throws(()=>v2restore(f),/gpu_firewall_v2_identity_unverified/);
   assert.throws(()=>v2rollback(f),/gpu_firewall_v2_identity_unverified/);
  }
  assert.equal(journal(f).status,'active');assert.equal(f.table,expectedSnapshotV2(v2));
 }finally{f.cleanup();}
});
test('V2 restores missing approved table through repeated audit and exclusive batch',()=>{
 const f=lifecycleFixture();try{
  doV2(f);f.table=null;
  assert.equal(v2status(f).status,'missing');
  let reviews=0;f.deps.auditV2Fn=()=>{reviews++;return cleanV2();};
  const orig=f.deps.command;
  f.deps.command=args=>{
   if(args[0]==='--file'){assert.equal(journal(f).status,'recovery_required');assert.equal(reviews,2);assert.equal(fs.readFileSync(args.at(-1),'utf8'),'create table inet source_ai_gpu\n'+renderV2(v2));}
   return orig(args);
  };
  assert.equal(v2restore(f).restored,true);assert.equal(v2status(f).status,'active');
  assert.equal(validateV2Journal(journal(f),2).status,'active');assert.ok(journal(f).restoredAt);
 }finally{f.cleanup();}
});
test('V2 restore fails closed before mutation on preflight or syntax failure',()=>{
 const f=lifecycleFixture();try{
  doV2(f);f.table=null;f.calls.length=0;
  f.deps.auditV2Fn=()=>({...cleanV2(),status:'REVIEW_REQUIRED'});
  assert.throws(()=>v2restore(f),/gpu_firewall_v2_preflight_requires_manual_review/);
  f.deps.auditV2Fn=cleanV2;const orig=f.deps.command;
  f.deps.command=args=>args[0]==='--check'?{status:1,stdout:''}:orig(args);
  assert.throws(()=>v2restore(f),/gpu_firewall_nft_check_failed/);
  assert.equal(journal(f).status,'active');assert.equal(f.table,null);
  assert.ok(!f.calls.some(a=>a[0]==='--file'));
 }finally{f.cleanup();}
});
test('V2 restore leaves recovery journal on failed mutation, mismatch or lost identity',()=>{
 for(const kind of ['failed','foreign','identity']){
  const f=lifecycleFixture();try{
   doV2(f);f.table=null;const orig=f.deps.command;
   f.deps.command=args=>{
    if(args[0]==='--file'){
     if(kind==='failed')return {status:1,stdout:''};
     if(kind==='foreign'){f.table='foreign';return {status:0,stdout:''};}
     f.deps.identityV2Fn=()=>({...identityV2(),checks:{proxy_identity:'blocked'}});
    }
    return orig(args);
   };
   assert.throws(()=>v2restore(f),/gpu_firewall_(restore_apply_failed_recovery_required|restore_verification_failed|v2_identity_unverified)/);
   assert.equal(journal(f).status,'recovery_required');assert.equal(v2status(f).active,false);
   assert.throws(()=>v2restore(f),/gpu_firewall_restore_requires_active_transaction/);
  }finally{f.cleanup();}
 }
});
test('V2 rollback requires separate confirmation, quiescence, identity and matching table',()=>{
 const f=lifecycleFixture();try{
  doV2(f);
  assert.throws(()=>v2rollback(f,CONFIRM_V2),/gpu_firewall_explicit_confirmation_required/);
  f.deps.idleV2Fn=()=>({...idleV2(),checks:{proxy_uid_idle:'blocked'}});
  assert.throws(()=>v2rollback(f),/gpu_firewall_v2_proxy_not_quiescent/);
  f.deps.idleV2Fn=idleV2;f.table='foreign';
  assert.throws(()=>v2rollback(f),/gpu_firewall_rollback_refused_drift/);
  assert.equal(v2status(f).status,'drift');assert.ok(!f.calls.some(a=>a[0]==='delete'));
  f.table=expectedSnapshotV2(v2);const orig=f.deps.command;
  f.deps.command=args=>{if(args[0]==='delete')assert.equal(journal(f).status,'recovery_required');return orig(args);};
  assert.equal(v2rollback(f).status,'rolled_back');assert.equal(f.table,null);assert.equal(v2status(f).status,'rolled_back');
  assert.equal(v2rollback(f).alreadyRolledBack,true);assert.throws(()=>v2restore(f),/gpu_firewall_restore_requires_active_transaction/);
  f.table=expectedSnapshotV2(v2);
  assert.equal(v2status(f).status,'unexpected_table_after_rollback');
  assert.throws(()=>v2rollback(f),/gpu_firewall_rollback_refused_drift/);
 }finally{f.cleanup();}
});
test('V2 refuses rollback of ambiguous journals and preserves recovery after delete failure',()=>{
 for(const state of ['prepared','failed','recovery_required']){
  const f=lifecycleFixture();try{
   const {tableSha256,...rest}=journalV2;installJournal(f,{...rest,status:state});f.table=expectedSnapshotV2(v2);
   assert.equal(v2status(f).active,false);assert.throws(()=>v2rollback(f),/gpu_firewall_v2_rollback_requires_active_transaction/);
   assert.ok(!f.calls.some(a=>a[0]==='delete'));
  }finally{f.cleanup();}
 }
 const f=lifecycleFixture({deleteStatus:1});try{
  doV2(f);assert.throws(()=>v2rollback(f),/gpu_firewall_rollback_verification_failed/);
  assert.equal(journal(f).status,'recovery_required');assert.equal(v2status(f).active,false);
 }finally{f.cleanup();}
});
test('V2 absent rollback keeps terminal evidence, and V1 journals cannot enter V2 lifecycle',()=>{
 const f=lifecycleFixture();try{
  doV2(f);f.table=null;
  assert.equal(v2rollback(f).alreadyAbsent,true);assert.equal(journal(f).tableAlreadyAbsent,true);
  assert.equal(v2status(f).status,'rolled_back');assert.ok(!f.calls.some(a=>a[0]==='delete'));
 }finally{f.cleanup();}
 // Seed an actual V1 transaction with a V1 kernel snapshot, while retaining
 // V2 probe dependencies so the rejection specifically exercises journal version.
 const g=lifecycleFixture({applyTable:expectedSnapshot(config)});try{
  assert.equal(doApply(g).status,'active');
  assert.equal(g.table,expectedSnapshot(config));
  assert.equal(status({stateDir:g.stateDir},g.deps).active,true);
  const before=fs.readFileSync(journalFile(g),'utf8');g.calls.length=0;
  for(const op of [v2restore,v2rollback,v2status])assert.throws(()=>op(g),/gpu_firewall_state_invalid/);
  assert.equal(g.calls.length,0);assert.equal(journal(g).version,1);
  assert.equal(fs.readFileSync(journalFile(g),'utf8'),before);
  assert.equal(g.table,expectedSnapshot(config));
 }finally{g.cleanup();}
});
test('V2 lifecycle shares lock with V1 and does not bypass a busy controller',()=>{
 const f=lifecycleFixture();try{
  doV2(f);fs.mkdirSync(lockPath(f),{mode:0o700});f.calls.length=0;
  for(const op of [v2restore,v2rollback,v2status])assert.throws(()=>op(f),/gpu_firewall_transaction_busy/);
  assert.equal(f.calls.length,0);assert.equal(journal(f).status,'active');
 }finally{f.cleanup();}
});

test('V2 first-install candidate holds maintenance and transaction locks throughout commands and journal publication',()=>{
 if(process.platform!=='linux'||process.getuid()===0)return;
 const {applyV2UnderMaintenance}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
 const {probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const {prepareMaintenanceLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 const f=candidateFixture();
 try{
  const uid=process.getuid(),gid=process.getgid();
  const passwd='source-ai-gpu:x:'+uid+':'+gid+'::/nonexistent:/usr/sbin/nologin',group='source-ai-gpu:x:'+gid+':';
  const file=prepareMaintenanceLock({platform:'linux',uid,rootRequired:false,runDir:f.root,command(name,args){
   if(name==='/usr/bin/getent')return {status:0,stdout:(args[0]==='passwd'?passwd:group)+'\n'};
   if(name==='/usr/bin/id')return {status:0,stdout:String(gid)+'\n'};
   return {status:126,stdout:''};
  }});
  const options={config:v2,approvedPolicySha256:sha(renderV2(v2)),confirmation:CONFIRM_V2,stateDir:f.stateDir};
  const inspection={
   systemdCommand:(_name,args)=>{const unit=args.at(-1);return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(unit.includes('restore')?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){if(name==='ps')return {status:0,stdout:'0 0 0 0 1\n'};return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:'+v2.proxyUid+':24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>({status:0,stdout:'',stderr:''})
  };
  const locked=()=>{assert.equal(probeExclusiveLease(file),'busy');assert.ok(fs.statSync(lockPath(f)).isDirectory());};
  const command=f.deps.command;
  f.deps.command=args=>{locked();if(args[0]==='--file')assert.equal(journal(f).status,'prepared');return command(args);};
  f.deps.auditV2Fn=()=>{locked();return cleanV2();};
  fs.mkdirSync(lockPath(f),{mode:0o700});
  assert.throws(()=>applyV2UnderMaintenance(file,options,f.deps,inspection),/gpu_firewall_transaction_busy/);
  assert.equal(f.calls.length,0);assert.equal(probeExclusiveLease(file),'verified');
  fs.rmdirSync(lockPath(f));
  const result=applyV2UnderMaintenance(file,options,f.deps,inspection);
  assert.equal(result.status,'active');assert.equal(journal(f).status,'active');
  assert.equal(f.table,expectedSnapshotV2(v2));
  assert.equal(fs.existsSync(lockPath(f)),false);assert.equal(probeExclusiveLease(file),'verified');
 }finally{f.cleanup();}
});

test('V2 maintenance lifecycle binds journal config and retains recovery on uncertain mutation',()=>{
 if(process.platform!=='linux'||process.getuid()===0)return;
 const {restoreV2UnderMaintenance,rollbackV2UnderMaintenance}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
 const {probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const {prepareMaintenanceLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 for(const kind of ['success','restore-failure','rollback-failure']){
 const f=lifecycleFixture();
 try{
  const uid=process.getuid(),gid=process.getgid();
  const passwd='source-ai-gpu:x:'+uid+':'+gid+'::/nonexistent:/usr/sbin/nologin',group='source-ai-gpu:x:'+gid+':';
  const file=prepareMaintenanceLock({platform:'linux',uid,rootRequired:false,runDir:f.root,command(name,args){
   if(name==='/usr/bin/getent')return {status:0,stdout:(args[0]==='passwd'?passwd:group)+'\n'};
   if(name==='/usr/bin/id')return {status:0,stdout:String(gid)+'\n'};
   return {status:126,stdout:''};
  }});
  const options={config:v2,approvedPolicySha256:sha(renderV2(v2)),confirmation:CONFIRM_V2,stateDir:f.stateDir};
  const inspection={
   systemdCommand:(_name,args)=>{const unit=args.at(-1);return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(unit.includes('restore')?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){if(name==='ps')return {status:0,stdout:'0 0 0 0 1\n'};return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:'+v2.proxyUid+':24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>({status:0,stdout:'',stderr:''})
  };

  doV2(f);f.table=null;f.calls.length=0;
  const locked=()=>{assert.equal(probeExclusiveLease(file),'busy');assert.ok(fs.statSync(lockPath(f)).isDirectory());};
  const command=f.deps.command;
  f.deps.command=args=>{
   locked();
   if(args[0]==='--file'||args[0]==='delete'){
    assert.equal(journal(f).status,'recovery_required');
    if((kind==='restore-failure'&&args[0]==='--file')||(kind==='rollback-failure'&&args[0]==='delete'))throw Error('uncertain mutation');
   }
   return command(args);
  };
  f.deps.auditV2Fn=()=>{locked();return cleanV2();};
  f.deps.identityV2Fn=()=>{locked();return identityV2();};
  f.deps.idleV2Fn=()=>{locked();return idleV2();};
  assert.throws(()=>restoreV2UnderMaintenance(file,{...options,config:{...v2,tlsPort:'18444'}},f.deps,inspection),/gpu_firewall_v2_maintenance_config_mismatch/);
  assert.equal(f.calls.length,0);assert.equal(journal(f).status,'active');
  if(kind==='restore-failure'){
   assert.throws(()=>restoreV2UnderMaintenance(file,options,f.deps,inspection),/gpu_firewall_v2_restore_state_unknown/);
   assert.equal(journal(f).status,'recovery_required');
  }else{
   assert.equal(restoreV2UnderMaintenance(file,options,f.deps,inspection).restored,true);
   assert.equal(journal(f).status,'active');
   const rollbackOptions={...options,confirmation:CONFIRM_ROLLBACK_V2};
   if(kind==='rollback-failure'){
    assert.throws(()=>rollbackV2UnderMaintenance(file,rollbackOptions,f.deps,inspection),/gpu_firewall_v2_rollback_state_unknown/);
    assert.equal(journal(f).status,'recovery_required');
   }else{
    assert.equal(rollbackV2UnderMaintenance(file,rollbackOptions,f.deps,inspection).status,'rolled_back');
    assert.equal(journal(f).status,'rolled_back');assert.equal(f.table,null);
   }
  }
  assert.equal(fs.existsSync(lockPath(f)),false);assert.equal(probeExclusiveLease(file),'verified');
 }finally{f.cleanup();}
 }
});

test('V2 shared maintenance status permits a live shared holder and never mutates journal or table',()=>{
 if(process.platform!=='linux'||process.getuid()===0)return;
 const {statusV2UnderMaintenance}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
 const {probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const {prepareMaintenanceLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 const f=lifecycleFixture();let fd;
 try{
  const uid=process.getuid(),gid=process.getgid();
  const passwd='source-ai-gpu:x:'+uid+':'+gid+'::/nonexistent:/usr/sbin/nologin',group='source-ai-gpu:x:'+gid+':';
  const file=prepareMaintenanceLock({platform:'linux',uid,rootRequired:false,runDir:f.root,command(name,args){
   if(name==='/usr/bin/getent')return {status:0,stdout:(args[0]==='passwd'?passwd:group)+'\n'};
   if(name==='/usr/bin/id')return {status:0,stdout:String(gid)+'\n'};
   return {status:126,stdout:''};
  }});

  doV2(f);const before=fs.readFileSync(journalFile(f),'utf8');f.calls.length=0;
  const options={stateDir:f.stateDir};
  fd=fs.openSync(file,'r');
  assert.equal(spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000}).status,0);
  const command=f.deps.command;
  f.deps.command=args=>{
   assert.equal(probeExclusiveLease(file),'busy');
   assert.ok(fs.statSync(lockPath(f)).isDirectory());
   assert.ok(args[0]==='--json'||args[0]==='--stateless');
   return command(args);
  };
  f.deps.auditV2Fn=()=>assert.fail('status must not run apply audit');
  assert.equal(statusV2UnderMaintenance(file,options,f.deps).status,'active');
  f.table=null;assert.equal(statusV2UnderMaintenance(file,options,f.deps).status,'missing');
  f.table='foreign';assert.equal(statusV2UnderMaintenance(file,options,f.deps).status,'drift');
  f.table=expectedSnapshotV2(v2);
  fs.mkdirSync(lockPath(f),{mode:0o700});f.calls.length=0;
  assert.throws(()=>statusV2UnderMaintenance(file,options,f.deps),/gpu_firewall_transaction_busy/);
  assert.equal(f.calls.length,0);fs.rmdirSync(lockPath(f));
  fs.closeSync(fd);fd=fs.openSync(file,'r');
  assert.equal(spawnSync('/usr/bin/flock',['--exclusive','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000}).status,0);
  assert.deepEqual(statusV2UnderMaintenance(file,options,f.deps),{status:'busy'});
  assert.equal(f.calls.length,0);fs.closeSync(fd);fd=undefined;
  assert.equal(fs.readFileSync(journalFile(f),'utf8'),before);
  assert.equal(f.table,expectedSnapshotV2(v2));assert.equal(probeExclusiveLease(file),'verified');
 }finally{if(fd!==undefined)fs.closeSync(fd);f.cleanup();}
});

test('V2 maintenance lease replacement around mutation preserves uncertain journal and forbids blind recovery',{skip:process.platform!=='linux'||process.getuid()===0},()=>{
 const {applyV2UnderMaintenance,restoreV2UnderMaintenance,rollbackV2UnderMaintenance,statusV2UnderMaintenance}=require('./source-ai-gpu-firewall-v2-transaction.support.cjs');
 const {probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const {prepareMaintenanceLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 for(const kind of ['before-apply','after-apply','after-restore','after-rollback']){
  const f=lifecycleFixture();
  try{
  const uid=process.getuid(),gid=process.getgid();
  const passwd='source-ai-gpu:x:'+uid+':'+gid+'::/nonexistent:/usr/sbin/nologin',group='source-ai-gpu:x:'+gid+':';
  const file=prepareMaintenanceLock({platform:'linux',uid,rootRequired:false,runDir:f.root,command(name,args){
   if(name==='/usr/bin/getent')return {status:0,stdout:(args[0]==='passwd'?passwd:group)+'\n'};
   if(name==='/usr/bin/id')return {status:0,stdout:String(gid)+'\n'};
   return {status:126,stdout:''};
  }});
  const options={config:v2,approvedPolicySha256:sha(renderV2(v2)),confirmation:CONFIRM_V2,stateDir:f.stateDir};
  const inspection={
   systemdCommand:(_name,args)=>{const unit=args.at(-1);return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(unit.includes('restore')?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){if(name==='ps')return {status:0,stdout:'0 0 0 0 1\n'};return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:'+v2.proxyUid+':24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>({status:0,stdout:'',stderr:''})
  };

   if(kind==='after-restore'||kind==='after-rollback')doV2(f);
   if(kind==='after-restore')f.table=null;
   f.calls.length=0;
   const original=f.deps.command,old=path.join(f.root,'old-maintenance.lock');
   let mutations=0;
   f.deps.command=args=>{
    assert.equal(probeExclusiveLease(file),'busy');
    assert.ok(fs.statSync(lockPath(f)).isDirectory());
    const mutate=args[0]==='--file'||args[0]==='delete';
    const replace=kind==='before-apply'?args[0]==='--check':mutate;
    if(mutate){
     mutations++;
     assert.equal(journal(f).status,kind==='after-apply'?'prepared':'recovery_required');
    }
    const result=original(args);
    if(replace){
     fs.renameSync(file,old);fs.writeFileSync(file,'',{mode:0o640});fs.chmodSync(file,0o640);
    }
    return result;
   };
   const op=kind==='after-restore'?restoreV2UnderMaintenance:kind==='after-rollback'?rollbackV2UnderMaintenance:applyV2UnderMaintenance;
   assert.throws(()=>op(file,{...options,confirmation:kind==='after-rollback'?CONFIRM_ROLLBACK_V2:CONFIRM_V2},f.deps,inspection),
    /maintenance_probe_failed|gpu_firewall_v2_(apply|restore|rollback)_state_unknown/);
   assert.equal(mutations,kind==='before-apply'?0:1);
   assert.ok(fs.existsSync(old));assert.equal(fs.existsSync(lockPath(f)),false);
   assert.equal(probeExclusiveLease(file),'verified');
   f.deps.command=original;
   if(kind==='before-apply'){
    assert.equal(fs.existsSync(journalFile(f)),false);assert.equal(f.table,null);
   }else{
    assert.equal(journal(f).status,'recovery_required');
    assert.equal(statusV2UnderMaintenance(file,{stateDir:f.stateDir},f.deps).status,'recovery_required');
    const before=fs.readFileSync(journalFile(f),'utf8');
    const table=f.table;
    assert.throws(()=>restoreV2UnderMaintenance(file,options,f.deps,inspection),/gpu_firewall_restore_requires_active_transaction/);
    assert.throws(()=>rollbackV2UnderMaintenance(file,{...options,confirmation:CONFIRM_ROLLBACK_V2},f.deps,inspection),/gpu_firewall_v2_rollback_requires_active_transaction/);
    assert.equal(fs.readFileSync(journalFile(f),'utf8'),before);assert.equal(f.table,table);
   }
  }finally{f.cleanup();}
 }
});

// Cross-version status must never treat an incompatible journal or table as
// an active transaction. Keep the existing V1 semantics and V2 test-only gate.
test('V1 and V2 journal/table reconciliation refuses cross-version ownership without mutation',()=>{
 for(const version of [1,2]){
  const f=version===1?fixture():lifecycleFixture();
  try{
   if(version===1)doApply(f);else doV2(f);
   const before=fs.readFileSync(journalFile(f),'utf8');
   const matching=version===1?expectedSnapshot(config):expectedSnapshotV2(v2);
   const incompatible=version===1?expectedSnapshotV2(v2):expectedSnapshot(config);
   const own=()=>version===1?status({stateDir:f.stateDir},f.deps):v2status(f);
   const other=()=>version===1?v2status(f):status({stateDir:f.stateDir},f.deps);
   if(version===1){
    // Exercise journal-version rejection with the test-only V2 gate satisfied.
    // The public V2 activation guard must remain unchanged.
    f.deps.auditV2Fn=cleanV2;
    f.deps.identityV2Fn=identityV2;
   }
   for(const [table,want] of [[matching,'active'],[incompatible,'drift'],[null,'missing']]){
    f.table=table;f.calls.length=0;
    const result=own();assert.equal(result.status,want);assert.equal(result.active,want==='active');
    assert.throws(other,/gpu_firewall_state_invalid/);
    assert.equal(fs.readFileSync(journalFile(f),'utf8'),before);assert.equal(f.table,table);
    assert.ok(f.calls.every(args=>args[0]==='--json'||args[0]==='--stateless'));
    assert.equal(fs.existsSync(lockPath(f)),false);
   }
  }finally{f.cleanup();}
 }
});

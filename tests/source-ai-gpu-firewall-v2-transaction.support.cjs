'use strict';
process.env.SOURCE_AI_GPU_TEST_SUPPORT='1';
const fs=require('node:fs'),path=require('node:path');
const production=require('../infra/gpu/source-ai-firewall-transaction.cjs');
const core=production.__testSupport;
if(!core)throw Error('gpu_firewall_test_support_unavailable');
const {renderV2}=require('../infra/gpu/source-ai-firewall-policy.cjs');
const {expectedSnapshot}=production;
const {fail,sha,normalizeSnapshot,withTransactionLock,validateStateDir,ensureStateDir,readState,writeState,tableSnapshot,writePolicyFile,cleanupPolicyFile,DEFAULT_STATE_DIR,STATE_FILE}=core;
const stateStatuses=['prepared','active','failed','recovery_required','rolled_back'];
const isDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function expectedSnapshotV2(c){
 renderV2(c);
 const ingress=expectedSnapshot(c);
 return normalizeSnapshot([
  ingress.slice(0,-2),
  'chain gpu_output {',
  'type filter hook output priority filter - 10; policy accept;',
  'meta skuid '+c.proxyUid+' jump gpu_proxy_egress',
  '}',
  'chain gpu_proxy_egress {',
  'oifname "lo" ip saddr 127.0.0.1 ip daddr 127.0.0.1 tcp dport '+c.upstreamPort+' ct direction original ct state { established, new } ct original ip saddr 127.0.0.1 ct original ip daddr 127.0.0.1 ct original proto-dst '+c.upstreamPort+' accept',
  'oifname "'+c.iface+'" ip saddr '+c.address+' ip daddr '+c.workerAddress+' tcp sport '+c.tlsPort+' ct direction reply ct state established ct original ip saddr '+c.workerAddress+' ct original ip daddr '+c.address+' ct original proto-dst '+c.tlsPort+' accept',
  'drop',
  '}',
  '}'
 ].join('\n'));
}
function validateJournal(state,expectedVersion=2){
 try{
  if(expectedVersion!==2||!isRecord(state)||state.version!==2||!stateStatuses.includes(state.status)||!isRecord(state.config)||!isDigest(state.policySha256))throw Error();
  const c=state.config,keys=['version','address','workerAddress','iface','tlsPort','upstreamPort','proxyUid'];
  if(Object.keys(c).length!==keys.length||!keys.every(k=>Object.hasOwn(c,k))||state.previousTable!=='absent')throw Error();
  const allowed=['version','status','config','policySha256','previousTable','tableSha256','restoredAt','rolledBackAt','tableAlreadyAbsent'];
  if(Object.keys(state).some(k=>!allowed.includes(k)))throw Error();
  if(sha(renderV2(c))!==state.policySha256)throw Error();
  if(state.tableSha256!==undefined&&state.tableSha256!==sha(expectedSnapshotV2(c)))throw Error();
  for(const k of ['restoredAt','rolledBackAt'])if(Object.hasOwn(state,k)&&(typeof state[k]!=='string'||new Date(state[k]).toISOString()!==state[k]))throw Error();
  if(Object.hasOwn(state,'tableAlreadyAbsent')&&(state.tableAlreadyAbsent!==true||state.status!=='rolled_back'))throw Error();
  if(state.status==='prepared'&&state.tableSha256!==undefined)throw Error();
  if(state.tableSha256!==undefined&&!isDigest(state.tableSha256))throw Error();
  if(state.status==='active'&&!state.tableSha256)throw Error();
  return state;
 }catch{throw fail('gpu_firewall_state_invalid');}
}
// V2 first-install transaction core. Intentionally test-only until restore,
// rollback and service lifecycle gates exist. Never call real nft from this API.
const CONFIRM_V2='APPLY-SOURCE-AI-GPU-FIREWALL-V2';
function applyV2Candidate({config,approvedPolicySha256,confirmation,stateDir},deps={}){
 if(deps.rootRequired!==false||typeof deps.command!=='function'||typeof deps.auditV2Fn!=='function'||!stateDir||!deps.tempRoot)
  throw fail('gpu_firewall_v2_activation_unavailable');
 return withTransactionLock(deps,()=>applyV2Unlocked({config,approvedPolicySha256,confirmation,stateDir},deps));
}
function applyV2Unlocked({config,approvedPolicySha256,confirmation,stateDir},deps){
 const io=deps.io||fs,uid=deps.uid??process.getuid?.(),command=deps.command,auditFn=deps.auditV2Fn,tempRoot=deps.tempRoot;
 const policy=renderV2(config),policySha256=sha(policy);
 if(!isDigest(approvedPolicySha256)||approvedPolicySha256!==policySha256)throw fail('gpu_firewall_policy_approval_mismatch');
 if(confirmation!==CONFIRM_V2)throw fail('gpu_firewall_explicit_confirmation_required');
 const prepared={version:2,status:'prepared',config:{...config},policySha256,previousTable:'absent'};
 validateJournal(prepared,2);
 const expected=expectedSnapshotV2(prepared.config);
 const preflight=()=>{
  const report=auditFn(prepared.config);
  if(report?.status!=='READY_FOR_OPERATOR_REVIEW'||report.policyVersion!==2||report.proxyUid!==prepared.config.proxyUid||
     report.applyAllowed!==false||!['proxy_identity','proxy_uid_idle','proxy_uid_return_route','existing_egress_interactions'].every(k=>report.checks?.[k]==='pass'))
   throw fail('gpu_firewall_v2_preflight_requires_manual_review');
 };
 const absent=()=>{if(tableSnapshot(command)!==null)throw fail('gpu_firewall_dedicated_table_already_exists');};
 // No migration or terminal journal replacement yet. Retain even a failed
 // previous transaction; an authorized migration/recovery path is separate.
 ensureStateDir(stateDir,uid,io);
 const previous=path.join(stateDir,STATE_FILE);
 try{io.lstatSync(previous);throw fail('gpu_firewall_transaction_already_exists');}
 catch(e){if(e.code!=='ENOENT')throw e;}
 preflight();
 absent();
 // Create table exclusively in the same atomic batch, rather than allowing
 // nft's idempotent table declaration to append to a concurrently created table.
 const batch='create table inet source_ai_gpu\n'+policy;
 const staged=writePolicyFile(batch,tempRoot,io,uid);
 try{
  if(command(['--check','--file',staged.file]).status!==0)throw fail('gpu_firewall_nft_check_failed');
  preflight();
  absent();
  writeState(stateDir,prepared,uid,io);
  // Once a mutation is attempted, any uncertain result must remain visible.
  let result,actual;
  try{result=command(['--file',staged.file]);actual=tableSnapshot(command);}
  catch{
   writeState(stateDir,{...prepared,status:'recovery_required'},uid,io);
   throw fail('gpu_firewall_v2_apply_state_unknown');
  }
  if(result?.status!==0){
   writeState(stateDir,{...prepared,status:actual===null?'failed':'recovery_required'},uid,io);
   throw fail('gpu_firewall_atomic_apply_failed');
  }
  if(actual!==expected){
   writeState(stateDir,{...prepared,status:'recovery_required'},uid,io);
   throw fail('gpu_firewall_post_apply_verification_failed');
  }
  const active={...prepared,status:'active',tableSha256:sha(actual)};
  validateJournal(active,2);
  try{writeState(stateDir,active,uid,io);}
  catch{
   // Never blindly delete a table if durable journal publication is uncertain.
   try{writeState(stateDir,{...prepared,status:'recovery_required'},uid,io);}catch{}
   throw fail('gpu_firewall_state_write_failed_recovery_required');
  }
  return {status:'active',version:2,table:'inet source_ai_gpu',policySha256,tableSha256:active.tableSha256,persistent:false,rollbackRequired:true};
 }finally{cleanupPolicyFile(staged,io);}
}

// Test-only lifecycle API. Identity inspection is distinct from first-install
// audit: an existing approved table must not be mistaken for a new collision.
const CONFIRM_ROLLBACK_V2='ROLLBACK-SOURCE-AI-GPU-FIREWALL-V2';
function withV2Lifecycle(options,deps,operation,expectedConfig){
 if(deps.rootRequired!==false||typeof deps.command!=='function'||typeof deps.auditV2Fn!=='function'||typeof deps.identityV2Fn!=='function'||!options?.stateDir||!deps.tempRoot)
  throw fail('gpu_firewall_v2_activation_unavailable');
 return withTransactionLock(deps,()=>{
  const io=deps.io||fs,uid=deps.uid??process.getuid?.(),dir=options.stateDir,command=deps.command;
  try{validateStateDir(dir,uid,io);}catch(e){
   if(e.message==='gpu_firewall_state_directory_unavailable'){
    if(operation==='status')return {version:2,status:tableSnapshot(command)===null?'not_installed':'unmanaged_table',active:false};
    throw fail('gpu_firewall_transaction_not_found');
   }
   throw e;
  }
  const state=readState(dir,uid,io,state=>validateJournal(state,2));
  if(!state){
   if(operation==='status')return {version:2,status:tableSnapshot(command)===null?'not_installed':'unmanaged_table',active:false};
   throw fail('gpu_firewall_transaction_not_found');
  }
  if(expectedConfig&&sha(renderV2(state.config))!==sha(renderV2(expectedConfig)))throw fail('gpu_firewall_v2_maintenance_config_mismatch');
  const identity=()=>{
   let report;try{report=deps.identityV2Fn(state.config);}catch{return false;}
   return report?.policyVersion===2&&report.proxyUid===state.config.proxyUid&&report.applyAllowed===false&&report.checks?.proxy_identity==='pass';
  };
  const requireIdentity=()=>{if(!identity())throw fail('gpu_firewall_v2_identity_unverified');};
  const expected=expectedSnapshotV2(state.config);
  const matches=current=>current===expected&&(!state.tableSha256||sha(current)===state.tableSha256);
  const save=next=>writeState(dir,validateJournal(next,2),uid,io);
  const recovery=()=>save({...state,status:'recovery_required'});
  const current=tableSnapshot(command);
  if(operation==='status'){
   const base={version:2,active:false,transaction:state.status};
   if(current!==null&&!matches(current))return {...base,status:'drift'};
   if(state.status==='rolled_back')return {...base,status:current===null?'rolled_back':'unexpected_table_after_rollback'};
   if(state.status==='prepared'||state.status==='recovery_required')return {...base,status:'recovery_required'};
   if(state.status==='failed')return {...base,status:current===null?'failed':'recovery_required'};
   if(!identity())return {...base,status:'identity_unverified'};
   if(current===null)return {...base,status:'missing'};
   return {...base,status:'active',active:true,policySha256:state.policySha256,tableSha256:state.tableSha256};
  }
  if(operation==='restore'){
   if(state.status!=='active')throw fail('gpu_firewall_restore_requires_active_transaction');
   requireIdentity();
   if(current!==null){
    if(!matches(current))throw fail('gpu_firewall_restore_refused_existing_table');
    // No mutation. Identity and exact table were still revalidated.
    return {version:2,status:'active',alreadyActive:true,tableSha256:state.tableSha256};
   }
   const preflight=()=>{
    requireIdentity();
    const report=deps.auditV2Fn(state.config);
    if(report?.status!=='READY_FOR_OPERATOR_REVIEW'||report.policyVersion!==2||report.proxyUid!==state.config.proxyUid||
       report.applyAllowed!==false||!['proxy_identity','proxy_uid_idle','proxy_uid_return_route','existing_egress_interactions'].every(k=>report.checks?.[k]==='pass'))
     throw fail('gpu_firewall_v2_preflight_requires_manual_review');
    if(tableSnapshot(command)!==null)throw fail('gpu_firewall_restore_refused_existing_table');
   };
   preflight();
   const staged=writePolicyFile('create table inet source_ai_gpu\n'+renderV2(state.config),deps.tempRoot,io,uid);
   try{
    if(command(['--check','--file',staged.file]).status!==0)throw fail('gpu_firewall_nft_check_failed');
    preflight();
    // Persist uncertainty before mutation, including process death in nft.
    recovery();
    let result,after;
    try{result=command(['--file',staged.file]);after=tableSnapshot(command);}
    catch{throw fail('gpu_firewall_v2_restore_state_unknown');}
    if(result?.status!==0)throw fail('gpu_firewall_restore_apply_failed_recovery_required');
    if(!matches(after))throw fail('gpu_firewall_restore_verification_failed');
    requireIdentity();
    save({...state,status:'active',restoredAt:new Date().toISOString()});
    return {version:2,status:'active',restored:true,tableSha256:state.tableSha256};
   }finally{cleanupPolicyFile(staged,io);}
  }
  if(operation==='rollback'){
   if(options.confirmation!==CONFIRM_ROLLBACK_V2)throw fail('gpu_firewall_explicit_confirmation_required');
   if(state.status==='rolled_back'){
    if(current!==null)throw fail('gpu_firewall_rollback_refused_drift');
    return {version:2,status:'rolled_back',alreadyRolledBack:true};
   }
   // Ambiguous or failed journals do not establish ownership of a live table.
   if(state.status!=='active')throw fail('gpu_firewall_v2_rollback_requires_active_transaction');
   requireIdentity();
   if(current!==null&&!matches(current))throw fail('gpu_firewall_rollback_refused_drift');
   if(current===null){
    save({...state,status:'rolled_back',tableAlreadyAbsent:true,rolledBackAt:new Date().toISOString()});
    return {version:2,status:'rolled_back',alreadyAbsent:true};
   }
   // Rollback must be reviewed with the proxy stopped. The full first-install
   // audit is intentionally not used against an existing approved table.
   let idle;try{idle=deps.idleV2Fn?.(state.config);}catch{}
   if(idle?.policyVersion!==2||idle.proxyUid!==state.config.proxyUid||idle.applyAllowed!==false||idle.checks?.proxy_uid_idle!=='pass')
    throw fail('gpu_firewall_v2_proxy_not_quiescent');
   requireIdentity();
   if(!matches(tableSnapshot(command)))throw fail('gpu_firewall_rollback_refused_drift');
   recovery();
   let result,after;
   try{result=command(['delete','table','inet','source_ai_gpu']);after=tableSnapshot(command);}
   catch{throw fail('gpu_firewall_v2_rollback_state_unknown');}
   if(result?.status!==0||after!==null)throw fail('gpu_firewall_rollback_verification_failed');
   save({...state,status:'rolled_back',rolledBackAt:new Date().toISOString()});
   return {version:2,status:'rolled_back',table:'inet source_ai_gpu'};
  }
  throw fail('gpu_firewall_transaction_arguments_invalid');
 });
}
function restoreV2Candidate(options,deps={}){return withV2Lifecycle(options,deps,'restore');}
function rollbackV2Candidate(options,deps={}){return withV2Lifecycle(options,deps,'rollback');}
function statusV2Candidate(options,deps={}){return withV2Lifecycle(options,deps,'status');}

// First-install integration in a non-root, private CI fixture only.
// The existing V2 entry acquires its own transaction lock exactly once.
// No unlocked transaction API or caller-selected lock bypass is exported.
function runV2UnderMaintenance(lockPath,options,deps,inspection,operation){
 const {withVerifiedMaintenance}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 if(process.platform!=='linux'||process.getuid()===0||deps?.rootRequired!==false||
    typeof lockPath!=='string'||!options?.config||
    deps.uid!==process.getuid()||deps.tempRoot!==path.dirname(path.dirname(lockPath))||
    options.stateDir!==path.join(deps.tempRoot,'state')||
    deps.io!==undefined||typeof deps.command!=='function'||typeof deps.auditV2Fn!=='function'||
    (operation!=='apply'&&typeof deps.identityV2Fn!=='function'))throw fail('gpu_firewall_v2_activation_unavailable');
 const config=Object.freeze({...options.config});
 let result;
 const outcome=withVerifiedMaintenance(lockPath,config,checkpoint=>{
  const guard=fn=> (...args)=>{checkpoint();const r=fn(...args);checkpoint();return r;};
  const guarded={...deps,command:guard(deps.command),auditV2Fn:guard(deps.auditV2Fn)};
  for(const name of ['identityV2Fn','idleV2Fn'])if(typeof deps[name]==='function')guarded[name]=guard(deps[name]);
  result=operation==='apply'?applyV2Candidate({...options,config},guarded):
   withV2Lifecycle(options,guarded,operation,config);
  return result?.version===2&&result.status===(operation==='rollback'?'rolled_back':'active');
 },inspection);
 return outcome==='busy'?{status:'busy'}:result;
}
function applyV2UnderMaintenance(lockPath,options,deps,inspection){return runV2UnderMaintenance(lockPath,options,deps,inspection,'apply');}
function restoreV2UnderMaintenance(lockPath,options,deps,inspection){return runV2UnderMaintenance(lockPath,options,deps,inspection,'restore');}
function rollbackV2UnderMaintenance(lockPath,options,deps,inspection){return runV2UnderMaintenance(lockPath,options,deps,inspection,'rollback');}
// Read-only candidate: shared maintenance lease permits the live proxy;
// the existing inner directory lock serializes journal/table observations.
function statusV2UnderMaintenance(lockPath,options,deps){
 const {inspectUnderSharedLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 if(process.platform!=='linux'||process.getuid()===0||deps?.rootRequired!==false||
    typeof lockPath!=='string'||deps.uid!==process.getuid()||
    deps.tempRoot!==path.dirname(path.dirname(lockPath))||
    options?.stateDir!==path.join(deps.tempRoot,'state')||deps.io!==undefined||
    typeof deps.command!=='function'||typeof deps.identityV2Fn!=='function')throw fail('gpu_firewall_v2_activation_unavailable');
 let result;
 const outcome=inspectUnderSharedLease(lockPath,checkpoint=>{
  const guarded={...deps,
   command(args){
    if(JSON.stringify(args)!==JSON.stringify(['--json','list','ruleset'])&&
       JSON.stringify(args)!==JSON.stringify(['--stateless','list','table','inet','source_ai_gpu']))
     throw fail('gpu_firewall_status_mutation_refused');
    checkpoint();const r=deps.command(args);checkpoint();return r;
   },
   identityV2Fn(config){checkpoint();const r=deps.identityV2Fn(config);checkpoint();return r;},
   auditV2Fn(){throw fail('gpu_firewall_status_mutation_refused');}
  };
  result=statusV2Candidate(options,guarded);
  return result?.version===2&&typeof result.status==='string';
 });
 return outcome==='busy'?{status:'busy'}:result;
}
module.exports={statusV2UnderMaintenance,applyV2UnderMaintenance,restoreV2UnderMaintenance,rollbackV2UnderMaintenance,applyV2Candidate,restoreV2Candidate,rollbackV2Candidate,statusV2Candidate,CONFIRM_V2,CONFIRM_ROLLBACK_V2,expectedSnapshotV2,validateJournal,normalizeSnapshot,sha};

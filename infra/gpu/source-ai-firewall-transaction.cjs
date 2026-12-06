'use strict';
// Explicit, first-install-only nftables transaction. Never flush or rewrite other tables.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash,randomBytes}=require('node:crypto');
const {render,renderV2}=require('./source-ai-firewall-policy.cjs'),{audit}=require('./source-ai-firewall-audit.cjs');
const DEFAULT_STATE_DIR='/var/lib/source-ai-gpu-firewall',CONFIRM='APPLY-SOURCE-AI-GPU-FIREWALL',STATE_FILE='transaction.json';
const fail=code=>Error(code||'gpu_firewall_transaction_failed'),sha=value=>createHash('sha256').update(value).digest('hex');
function normalizeSnapshot(value){return String(value).replace(/\bcounter(?: packets \d+ bytes \d+)?/g,'').split(/\r?\n/).map(x=>x.trim().replace(/\s+/g,' ')).filter(Boolean).join('\n');}
function expectedSnapshot(c){return normalizeSnapshot(['table inet source_ai_gpu {','chain gpu_input {','type filter hook input priority filter - 10; policy accept;','iifname != "lo" tcp dport '+Number(c.upstreamPort)+' drop','iifname "'+c.iface+'" ip saddr '+c.workerAddress+' ip daddr '+c.address+' tcp dport '+Number(c.tlsPort)+' accept','tcp dport '+Number(c.tlsPort)+' drop','}','}'].join('\n'));}

// Keep the legacy renderer and snapshot contract byte-for-byte stable. V2 is
// explicitly selected here; no mutation command is authorized to use it yet.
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
const stateStatuses=['prepared','active','failed','recovery_required','rolled_back'];
const isDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function assertV1Config(c){
 if(!isRecord(c)||(Object.hasOwn(c,'version')&&c.version!==1)||Object.hasOwn(c,'proxyUid'))throw fail('gpu_firewall_state_invalid');
}
function validateJournal(state,expectedVersion=1){
 try{
  if(![1,2].includes(expectedVersion)||!isRecord(state)||state.version!==expectedVersion||!stateStatuses.includes(state.status)||!isRecord(state.config)||!isDigest(state.policySha256))throw Error();
  if(expectedVersion===1){
   assertV1Config(state.config);
   if(sha(render(state.config))!==state.policySha256)throw Error();
  }else{
   const c=state.config,keys=['version','address','workerAddress','iface','tlsPort','upstreamPort','proxyUid'];
   if(Object.keys(c).length!==keys.length||!keys.every(k=>Object.hasOwn(c,k))||state.previousTable!=='absent')throw Error();
   const allowed=['version','status','config','policySha256','previousTable','tableSha256','restoredAt','rolledBackAt','tableAlreadyAbsent'];
   if(Object.keys(state).some(k=>!allowed.includes(k)))throw Error();
   if(sha(renderV2(c))!==state.policySha256)throw Error();
   if(state.tableSha256!==undefined&&state.tableSha256!==sha(expectedSnapshotV2(c)))throw Error();
   for(const k of ['restoredAt','rolledBackAt'])if(Object.hasOwn(state,k)&&(typeof state[k]!=='string'||new Date(state[k]).toISOString()!==state[k]))throw Error();
   if(Object.hasOwn(state,'tableAlreadyAbsent')&&(state.tableAlreadyAbsent!==true||state.status!=='rolled_back'))throw Error();
   if(state.status==='prepared'&&state.tableSha256!==undefined)throw Error();
  }
  if(state.tableSha256!==undefined&&!isDigest(state.tableSha256))throw Error();
  if(state.status==='active'&&!state.tableSha256)throw Error();
  return state;
 }catch{throw fail('gpu_firewall_state_invalid');}
}
function nftCommand(args){
 const r=spawnSync('/usr/sbin/nft',args,{encoding:'utf8',timeout:10000,maxBuffer:2*1024*1024,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C',SYSTEMD_PAGER:'cat'}});
 if(r.error?.code==='ENOENT')return {status:127,stdout:'',stderr:''};
 if(r.error||r.signal||r.status===null)return {status:126,stdout:'',stderr:''};
 return {status:r.status,stdout:r.stdout||'',stderr:r.stderr||''};
}
function assertRuntime(platform,uid,rootRequired){if(platform!=='linux')throw fail('gpu_firewall_linux_required');if(rootRequired&&uid!==0)throw fail('gpu_firewall_root_required');}
function validateStateParent(dir,uid,io){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||path.resolve(dir)!==dir)throw fail('gpu_firewall_state_path_invalid');
 const parent=path.dirname(dir);let p;
 try{p=io.lstatSync(parent);}catch{throw fail('gpu_firewall_state_parent_unavailable');}
 if(!p.isDirectory()||p.isSymbolicLink()||p.uid!==uid||(p.mode&0o700)!==0o700||(p.mode&0o022)!==0||io.realpathSync(parent)!==parent)throw fail('gpu_firewall_state_parent_unsafe');
}

// A single host-runtime lock, independent of journal path, protects all
// cooperating controller operations. mkdir is atomic; a crash deliberately
// leaves a stale lock for operator recovery instead of guessing PID liveness.
const LOCK_NAME='source-ai-gpu-firewall.lock';
function withTransactionLock(deps,fn){
 const io=deps.io||fs,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false;
 assertRuntime(deps.platform||process.platform,uid,rootRequired);
 // Only the existing injected non-production test boundary may redirect it.
 const lockRoot=rootRequired?'/run':deps.tempRoot;
 if(typeof lockRoot!=='string'||!path.isAbsolute(lockRoot)||path.resolve(lockRoot)!==lockRoot)throw fail('gpu_firewall_lock_root_unsafe');
 const lock=path.join(lockRoot,LOCK_NAME);
 try{validateStateParent(lock,uid,io);}catch{throw fail('gpu_firewall_lock_root_unsafe');}
 try{io.mkdirSync(lock,{mode:0o700});}
 catch(e){throw fail(e.code==='EEXIST'?'gpu_firewall_transaction_busy':'gpu_firewall_lock_create_failed');}
 // Never repair or remove a path whose identity cannot be verified.
 let acquired;
 try{
  acquired=io.lstatSync(lock);
  if(!acquired.isDirectory()||acquired.isSymbolicLink()||acquired.uid!==uid||(acquired.mode&0o777)!==0o700||io.realpathSync(lock)!==lock)throw Error();
 }catch{throw fail('gpu_firewall_lock_unsafe');}
 try{return fn();}
 finally{
  try{
   const current=io.lstatSync(lock);
   if(!current.isDirectory()||current.isSymbolicLink()||current.uid!==uid||(current.mode&0o777)!==0o700||
      current.dev!==acquired.dev||current.ino!==acquired.ino||io.realpathSync(lock)!==lock)throw Error();
   // No recursive deletion: an unexpected entry must remain for investigation.
   io.rmdirSync(lock);
  }catch{throw fail('gpu_firewall_lock_release_failed');}
 }
}
function validateStateDir(dir,uid,io=fs){
 validateStateParent(dir,uid,io);
 let s;try{s=io.lstatSync(dir);}catch{throw fail('gpu_firewall_state_directory_unavailable');}
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o777)!==0o700||io.realpathSync(dir)!==dir)throw fail('gpu_firewall_state_directory_unsafe');
 return dir;
}
function ensureStateDir(dir,uid,io=fs){
 validateStateParent(dir,uid,io);
 try{io.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw fail('gpu_firewall_state_directory_create_failed');}
 return validateStateDir(dir,uid,io);
}
function readState(dir,uid,io=fs,version=1){
 const file=path.join(dir,STATE_FILE);let fd;
 try{fd=io.openSync(file,io.constants.O_RDONLY|io.constants.O_NOFOLLOW|io.constants.O_NONBLOCK);}
 catch(e){if(e.code==='ENOENT')return null;throw fail('gpu_firewall_state_unreadable');}
 try{
  const s=io.fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||s.uid!==uid||(s.mode&0o777)!==0o600||s.size<2||s.size>8192)throw fail('gpu_firewall_state_unsafe');
  let state;try{state=JSON.parse(io.readFileSync(fd,'utf8'));}catch{throw fail('gpu_firewall_state_invalid');}
  return validateJournal(state,version);
 }finally{io.closeSync(fd);}
}
function syncDirectory(dir,io=fs){const fd=io.openSync(dir,io.constants.O_RDONLY|io.constants.O_DIRECTORY);try{io.fsyncSync(fd);}finally{io.closeSync(fd);}}
function writeState(dir,state,uid,io=fs){
 const file=path.join(dir,STATE_FILE);
 try{const s=io.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==uid||(s.mode&0o777)!==0o600)throw fail('gpu_firewall_state_unsafe');}catch(e){if(e.code!=='ENOENT')throw e;}
 const temp=path.join(dir,'.transaction-'+process.pid+'-'+randomBytes(8).toString('hex')+'.tmp');let fd;
 try{
  fd=io.openSync(temp,io.constants.O_WRONLY|io.constants.O_CREAT|io.constants.O_EXCL|io.constants.O_NOFOLLOW,0o600);
  io.writeFileSync(fd,JSON.stringify(state)+'\n');io.fsyncSync(fd);io.closeSync(fd);fd=undefined;
  io.renameSync(temp,file);syncDirectory(dir,io);
 }catch{
  if(fd!==undefined)try{io.closeSync(fd);}catch{}
  try{io.unlinkSync(temp);}catch{}
  throw fail('gpu_firewall_state_write_failed');
 }
}
function archiveTerminalState(dir,state,uid,io=fs){
 const file=path.join(dir,STATE_FILE),name='transaction-'+state.status+'-'+Date.now()+'-'+randomBytes(4).toString('hex')+'.json',target=path.join(dir,name),s=io.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==uid||(s.mode&0o777)!==0o600)throw fail('gpu_firewall_state_unsafe');
 io.renameSync(file,target);syncDirectory(dir,io);
}
function tableSnapshot(command=nftCommand){
 const r=command(['--json','list','ruleset']);if(r.status!==0)throw fail('gpu_firewall_ruleset_unavailable');
 let data;try{data=JSON.parse(r.stdout);}catch{throw fail('gpu_firewall_ruleset_invalid');}
 if(!Array.isArray(data.nftables))throw fail('gpu_firewall_ruleset_invalid');
 if(!data.nftables.some(x=>x?.table?.family==='inet'&&x.table.name==='source_ai_gpu'))return null;
 const t=command(['--stateless','list','table','inet','source_ai_gpu']);if(t.status!==0)throw fail('gpu_firewall_table_unreadable');
 return normalizeSnapshot(t.stdout);
}
function writePolicyFile(policy,tempRoot,io=fs,uid=0){
 if(typeof tempRoot!=='string'||!path.isAbsolute(tempRoot)||io.realpathSync(tempRoot)!==tempRoot)throw fail('gpu_firewall_temp_root_unsafe');
 const s=io.lstatSync(tempRoot);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o022)!==0)throw fail('gpu_firewall_temp_root_unsafe');
 const dir=io.mkdtempSync(path.join(tempRoot,'source-ai-gpu-firewall-'));
 try{
  io.chmodSync(dir,0o700);const file=path.join(dir,'policy.nft');
  const fd=io.openSync(file,io.constants.O_WRONLY|io.constants.O_CREAT|io.constants.O_EXCL|io.constants.O_NOFOLLOW,0o600);
  try{io.writeFileSync(fd,policy);io.fsyncSync(fd);}finally{io.closeSync(fd);}
  return {dir,file};
 }catch{try{io.rmSync(dir,{recursive:true,force:true});}catch{}throw fail('gpu_firewall_policy_stage_failed');}
}
function cleanupPolicyFile(staged,io=fs){if(staged?.dir)try{io.rmSync(staged.dir,{recursive:true,force:true});}catch{}}
function applyUnlocked({config,approvedPolicySha256,confirmation,stateDir=DEFAULT_STATE_DIR},deps={}){
 const io=deps.io||fs,platform=deps.platform||process.platform,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false,command=deps.command||nftCommand,auditFn=deps.auditFn||audit,tempRoot=deps.tempRoot||'/run';
 assertRuntime(platform,uid,rootRequired);
 assertV1Config(config);
 const policy=render(config),policySha256=sha(policy);
 if(!/^[0-9a-f]{64}$/.test(approvedPolicySha256||'')||approvedPolicySha256!==policySha256)throw fail('gpu_firewall_policy_approval_mismatch');
 if(confirmation!==CONFIRM)throw fail('gpu_firewall_explicit_confirmation_required');
 ensureStateDir(stateDir,uid,io);
 const previous=readState(stateDir,uid,io);
 if(previous){
  if(!['rolled_back','failed'].includes(previous.status))throw fail('gpu_firewall_transaction_already_exists');
  if(tableSnapshot(command)!==null)throw fail('gpu_firewall_previous_table_still_present');
  archiveTerminalState(stateDir,previous,uid,io);
 }
 const report=auditFn(config);if(report?.status!=='READY_FOR_OPERATOR_REVIEW')throw fail('gpu_firewall_preflight_requires_manual_review');
 if(tableSnapshot(command)!==null)throw fail('gpu_firewall_dedicated_table_already_exists');
 const staged=writePolicyFile(policy,tempRoot,io,uid);
 try{
  if(command(['--check','--file',staged.file]).status!==0)throw fail('gpu_firewall_nft_check_failed');
  const prepared={version:1,status:'prepared',config,policySha256,previousTable:'absent'};
  writeState(stateDir,prepared,uid,io);
  const result=command(['--file',staged.file]);
  if(result.status!==0){const current=tableSnapshot(command);writeState(stateDir,{...prepared,status:current===null?'failed':'recovery_required'},uid,io);throw fail('gpu_firewall_atomic_apply_failed');}
  const current=tableSnapshot(command);
  if(current!==expectedSnapshot(config)){writeState(stateDir,{...prepared,status:'recovery_required'},uid,io);throw fail('gpu_firewall_post_apply_verification_failed');}
  const active={...prepared,status:'active',tableSha256:sha(current)};
  try{writeState(stateDir,active,uid,io);}
  catch{
   const latest=tableSnapshot(command);
   if(latest===expectedSnapshot(config)){const del=command(['delete','table','inet','source_ai_gpu']);if(del.status===0&&tableSnapshot(command)===null)throw fail('gpu_firewall_state_write_failed_rolled_back');}
   throw fail('gpu_firewall_state_write_failed_recovery_required');
  }
  return {status:'active',table:'inet source_ai_gpu',policySha256,tableSha256:active.tableSha256,persistent:false,rollbackRequired:true};
 }finally{cleanupPolicyFile(staged,io);}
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
function withV2Lifecycle(options,deps,operation){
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
  const state=readState(dir,uid,io,2);
  if(!state){
   if(operation==='status')return {version:2,status:tableSnapshot(command)===null?'not_installed':'unmanaged_table',active:false};
   throw fail('gpu_firewall_transaction_not_found');
  }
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
function rollbackUnlocked({stateDir=DEFAULT_STATE_DIR}={},deps={}){
 const io=deps.io||fs,platform=deps.platform||process.platform,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false,command=deps.command||nftCommand;
 assertRuntime(platform,uid,rootRequired);
 try{validateStateDir(stateDir,uid,io);}catch(e){if(e.message==='gpu_firewall_state_directory_unavailable')throw fail('gpu_firewall_transaction_not_found');throw e;}
 const state=readState(stateDir,uid,io);if(!state)throw fail('gpu_firewall_transaction_not_found');
 if(state.status==='rolled_back')return {status:'rolled_back',alreadyRolledBack:true};
 const current=tableSnapshot(command);
 if(current===null){writeState(stateDir,{...state,status:'rolled_back',tableAlreadyAbsent:true},uid,io);return {status:'rolled_back',alreadyAbsent:true};}
 if(current!==expectedSnapshot(state.config)||(state.tableSha256&&sha(current)!==state.tableSha256))throw fail('gpu_firewall_rollback_refused_drift');
 if(command(['delete','table','inet','source_ai_gpu']).status!==0)throw fail('gpu_firewall_rollback_command_failed');
 if(tableSnapshot(command)!==null)throw fail('gpu_firewall_rollback_verification_failed');
 writeState(stateDir,{...state,status:'rolled_back',rolledBackAt:new Date().toISOString()},uid,io);
 return {status:'rolled_back',table:'inet source_ai_gpu'};
}
function restoreUnlocked({stateDir=DEFAULT_STATE_DIR}={},deps={}){
 const io=deps.io||fs,platform=deps.platform||process.platform,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false,command=deps.command||nftCommand,auditFn=deps.auditFn||audit,tempRoot=deps.tempRoot||'/run';
 assertRuntime(platform,uid,rootRequired);
 validateStateDir(stateDir,uid,io);
 const state=readState(stateDir,uid,io);
 if(!state)throw fail('gpu_firewall_transaction_not_found');
 if(state.status!=='active')throw fail('gpu_firewall_restore_requires_active_transaction');
 const policy=render(state.config),policySha256=sha(policy);
 if(policySha256!==state.policySha256)throw fail('gpu_firewall_policy_approval_mismatch');
 const current=tableSnapshot(command);
 if(current!==null){
  if(current===expectedSnapshot(state.config)&&sha(current)===state.tableSha256)return {status:'active',alreadyActive:true,tableSha256:state.tableSha256};
  throw fail('gpu_firewall_restore_refused_existing_table');
 }
 const report=auditFn(state.config);
 if(report?.status!=='READY_FOR_OPERATOR_REVIEW')throw fail('gpu_firewall_restore_preflight_requires_manual_review');
 const staged=writePolicyFile(policy,tempRoot,io,uid);
 try{
  if(command(['--check','--file',staged.file]).status!==0)throw fail('gpu_firewall_nft_check_failed');
  const result=command(['--file',staged.file]);
  if(result.status!==0){
   let after;
   try{after=tableSnapshot(command);}
   catch{
    writeState(stateDir,{...state,status:'recovery_required'},uid,io);
    throw fail('gpu_firewall_restore_apply_failed_state_unknown');
   }
   if(after!==null){
    writeState(stateDir,{...state,status:'recovery_required'},uid,io);
    throw fail('gpu_firewall_restore_apply_failed_recovery_required');
   }
   throw fail('gpu_firewall_restore_apply_failed');
  }
  const latest=tableSnapshot(command);
  if(latest!==expectedSnapshot(state.config)){
   writeState(stateDir,{...state,status:'recovery_required'},uid,io);
   throw fail('gpu_firewall_restore_verification_failed');
  }
  const active={...state,status:'active',tableSha256:sha(latest),restoredAt:new Date().toISOString()};
  writeState(stateDir,active,uid,io);
  return {status:'active',restored:true,table:'inet source_ai_gpu',tableSha256:active.tableSha256};
 }finally{cleanupPolicyFile(staged,io);}
}
function statusUnlocked({stateDir=DEFAULT_STATE_DIR}={},deps={}){
 const io=deps.io||fs,platform=deps.platform||process.platform,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false,command=deps.command||nftCommand;
 assertRuntime(platform,uid,rootRequired);
 let stateDirExists=true;try{io.lstatSync(stateDir);}catch(e){if(e.code==='ENOENT')stateDirExists=false;else throw e;}
 if(stateDirExists)validateStateDir(stateDir,uid,io);
 const state=stateDirExists?readState(stateDir,uid,io):null,current=tableSnapshot(command);
 if(!state)return current===null?{status:'not_installed',active:false}:{status:'unmanaged_table',active:false};
 if(current===null)return {status:state.status==='rolled_back'?'rolled_back':'missing',active:false,transaction:state.status};
 if(current!==expectedSnapshot(state.config)||(state.tableSha256&&sha(current)!==state.tableSha256))return {status:'drift',active:false,transaction:state.status};
 if(state.status==='active')return {status:'active',active:true,policySha256:state.policySha256,tableSha256:sha(current)};
 if(state.status==='prepared')return {status:'prepared',active:false,policySha256:state.policySha256};
 if(state.status==='rolled_back')return {status:'unexpected_table_after_rollback',active:false};
 return {status:'recovery_required',active:false,transaction:state.status};
}
// All public entry points share the same lock; unlocked helpers remain private.
function apply(options,deps={}){return withTransactionLock(deps,()=>applyUnlocked(options,deps));}
function restore(options={},deps={}){return withTransactionLock(deps,()=>restoreUnlocked(options,deps));}
function rollback(options={},deps={}){return withTransactionLock(deps,()=>rollbackUnlocked(options,deps));}
function status(options={},deps={}){return withTransactionLock(deps,()=>statusUnlocked(options,deps));}
function main(){
 const a=process.argv.slice(2);
 if(a[0]==='--apply'&&(a.length===8||a.length===9))return apply({config:{address:a[1],workerAddress:a[2],iface:a[3],tlsPort:a[4],upstreamPort:a[5]},approvedPolicySha256:a[6],confirmation:a[7],stateDir:a[8]||DEFAULT_STATE_DIR});
 if(a[0]==='--rollback'&&(a.length===1||a.length===2))return rollback({stateDir:a[1]||DEFAULT_STATE_DIR});
 if(a[0]==='--restore'&&(a.length===1||a.length===2))return restore({stateDir:a[1]||DEFAULT_STATE_DIR});
 if(a[0]==='--status'&&(a.length===1||a.length===2))return status({stateDir:a[1]||DEFAULT_STATE_DIR});
 throw fail('gpu_firewall_transaction_arguments_invalid');
}
if(require.main===module){try{console.log(JSON.stringify(main()));}catch(e){console.error(e.message&&/^gpu_firewall_/.test(e.message)?e.message:'gpu_firewall_transaction_failed');process.exitCode=2;}}
module.exports={apply,applyV2Candidate,restoreV2Candidate,rollbackV2Candidate,statusV2Candidate,CONFIRM_V2,CONFIRM_ROLLBACK_V2,restore,rollback,status,expectedSnapshot,expectedSnapshotV2,validateJournal,normalizeSnapshot,sha,CONFIRM,DEFAULT_STATE_DIR};

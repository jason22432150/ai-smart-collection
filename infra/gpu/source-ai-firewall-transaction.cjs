'use strict';
// Explicit, first-install-only nftables transaction. Never flush or rewrite other tables.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash,randomBytes}=require('node:crypto');
const {render}=require('./source-ai-firewall-policy.cjs'),{audit}=require('./source-ai-firewall-audit.cjs');
const DEFAULT_STATE_DIR='/var/lib/source-ai-gpu-firewall',CONFIRM='APPLY-SOURCE-AI-GPU-FIREWALL',STATE_FILE='transaction.json';
const fail=code=>Error(code||'gpu_firewall_transaction_failed'),sha=value=>createHash('sha256').update(value).digest('hex');

const MAINTENANCE_LOCK='/run/source-ai-gpu/maintenance.lock';
function maintenanceIdentity(command){
 const output=(name,args)=>{
  let r;try{r=command(name,args);}catch{throw fail('gpu_firewall_maintenance_identity_unverified');}
  if(r?.status!==0||typeof r.stdout!=='string')throw fail('gpu_firewall_maintenance_identity_unverified');
  return r.stdout.trimEnd().split(/\r?\n/);
 };
 const passwd=output('/usr/bin/getent',['passwd','source-ai-gpu']),group=output('/usr/bin/getent',['group','source-ai-gpu']);
 if(passwd.length!==1||group.length!==1)throw fail('gpu_firewall_maintenance_identity_unverified');
 const u=passwd[0].split(':'),g=group[0].split(':'),uid=Number(u[2]),gid=Number(u[3]);
 if(u.length!==7||g.length!==4||u[0]!=='source-ai-gpu'||g[0]!=='source-ai-gpu'||
    !Number.isSafeInteger(uid)||uid<1||uid===65534||uid>4294967294||
    !Number.isSafeInteger(gid)||gid<1||gid===65534||gid>4294967294||u[3]!==g[2]||
    u[5]!=='/nonexistent'||u[6]!=='/usr/sbin/nologin'||g[3]!=='')
  throw fail('gpu_firewall_maintenance_identity_unverified');
 const byUid=output('/usr/bin/getent',['passwd',u[2]]),byGid=output('/usr/bin/getent',['group',g[2]]);
 const users=output('/usr/bin/getent',['passwd']),groups=output('/usr/bin/getent',['group']);
 if(byUid.length!==1||byGid.length!==1||byUid[0]!==passwd[0]||byGid[0]!==group[0]||
    users.filter(x=>{const v=x.split(':');return v[0]===u[0]||v[2]===u[2];}).length!==1||
    groups.filter(x=>{const v=x.split(':');return v[0]===g[0]||v[2]===g[2];}).length!==1)
  throw fail('gpu_firewall_maintenance_identity_unverified');
 const supplementary=output('/usr/bin/id',['-G','source-ai-gpu'])[0].trim().split(/\s+/);
 if(supplementary.length!==1||supplementary[0]!==g[2])throw fail('gpu_firewall_maintenance_identity_unverified');
 return {uid,gid};
}
function prepareMaintenanceLock(deps={}){
 const io=deps.io||fs,platform=deps.platform||process.platform,uid=deps.uid??process.getuid?.(),rootRequired=deps.rootRequired!==false;
 if(platform!=='linux')throw fail('gpu_firewall_maintenance_linux_required');
 if(typeof uid!=='number'||!Number.isSafeInteger(uid)||uid<0||(rootRequired&&uid!==0))throw fail('gpu_firewall_maintenance_root_required');
 const runDir=deps.runDir||(rootRequired?'/run':null);
 if(typeof runDir!=='string'||!path.isAbsolute(runDir)||path.resolve(runDir)!==runDir||(rootRequired&&runDir!=='/run'))
  throw fail('gpu_firewall_maintenance_lock_root_unsafe');
 const command=deps.command||((name,args)=>{const r=spawnSync(name,args,{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'}});return r.error||r.signal||r.status===null?{status:126,stdout:''}:{status:r.status,stdout:r.stdout||''};});
 const identity=maintenanceIdentity(command),owner=rootRequired?0:uid,parentGid=rootRequired?0:(deps.parentGid??process.getgid?.());
 let p;try{p=io.lstatSync(runDir);}catch{throw fail('gpu_firewall_maintenance_lock_root_unsafe');}
 if(!p.isDirectory()||p.isSymbolicLink()||p.uid!==owner||p.gid!==parentGid||(p.mode&0o022)!==0||io.realpathSync(runDir)!==runDir)
  throw fail('gpu_firewall_maintenance_lock_root_unsafe');
 const dir=path.join(runDir,'source-ai-gpu'),file=path.join(dir,'maintenance.lock');
 let created=false;
 try{io.mkdirSync(dir,{mode:0o750});created=true;}catch(e){if(e.code!=='EEXIST')throw fail('gpu_firewall_maintenance_lock_create_failed');}
 if(created){try{io.chownSync(dir,owner,identity.gid);io.chmodSync(dir,0o750);}catch{throw fail('gpu_firewall_maintenance_lock_create_failed');}}
 const checkDir=()=>{const s=io.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==owner||s.gid!==identity.gid||(s.mode&0o7777)!==0o750||io.realpathSync(dir)!==dir)throw fail('gpu_firewall_maintenance_lock_unsafe');};
 checkDir();
 let fd;
 try{
  fd=io.openSync(file,io.constants.O_WRONLY|io.constants.O_CREAT|io.constants.O_EXCL|io.constants.O_NOFOLLOW,0o640);
  io.fchownSync(fd,owner,identity.gid);io.fchmodSync(fd,0o640);io.fsyncSync(fd);io.closeSync(fd);fd=undefined;
 }catch(e){if(fd!==undefined)try{io.closeSync(fd);}catch{}if(e.code!=='EEXIST')throw fail('gpu_firewall_maintenance_lock_create_failed');}
 let readFd;
 try{
  const s=io.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==owner||s.gid!==identity.gid||(s.mode&0o7777)!==0o640||io.realpathSync(file)!==file)throw Error();
  readFd=io.openSync(file,io.constants.O_RDONLY|io.constants.O_NOFOLLOW|io.constants.O_NONBLOCK);
  const f=io.fstatSync(readFd);if(!f.isFile()||f.nlink!==1||f.uid!==owner||f.gid!==identity.gid||(f.mode&0o7777)!==0o640)throw Error();
 }catch{throw fail('gpu_firewall_maintenance_lock_unsafe');}
 finally{if(readFd!==undefined)io.closeSync(readFd);}
 const entries=io.readdirSync(dir).sort();if(entries.length!==1||entries[0]!=='maintenance.lock')throw fail('gpu_firewall_maintenance_lock_unsafe');
 const flock=deps.flockPath||'/usr/bin/flock';
 try{const s=io.statSync(flock);io.accessSync(flock,io.constants.X_OK);if(!s.isFile())throw Error();}catch{throw fail('gpu_firewall_maintenance_flock_unavailable');}
 return file;
}
function runMaintenanceLocked(mode,executable,args,deps={}){
 if(!['shared','exclusive'].includes(mode)||typeof executable!=='string'||!path.isAbsolute(executable)||!Array.isArray(args))
  throw fail('gpu_firewall_maintenance_lock_arguments_invalid');
 const lock=prepareMaintenanceLock(deps),flock=deps.flockPath||'/usr/bin/flock';
 const r=spawnSync(flock,[mode==='shared'?'--shared':'--exclusive','--nonblock','--conflict-exit-code','75',lock,executable,...args],{stdio:'inherit',timeout:deps.timeout});
 if(r.error)throw fail('gpu_firewall_maintenance_flock_unavailable');
 if(r.signal||r.status===null)throw fail('gpu_firewall_maintenance_lock_failed');
 if(r.status===75)throw fail('gpu_firewall_maintenance_busy');
 return r.status;
}
function assertFlockParent(){try{return fs.realpathSync('/proc/'+process.ppid+'/exe')==='/usr/bin/flock';}catch{return false;}}

function normalizeSnapshot(value){return String(value).replace(/\bcounter(?: packets \d+ bytes \d+)?/g,'').split(/\r?\n/).map(x=>x.trim().replace(/\s+/g,' ')).filter(Boolean).join('\n');}
function expectedSnapshot(c){return normalizeSnapshot(['table inet source_ai_gpu {','chain gpu_input {','type filter hook input priority filter - 10; policy accept;','iifname != "lo" tcp dport '+Number(c.upstreamPort)+' drop','iifname "'+c.iface+'" ip saddr '+c.workerAddress+' ip daddr '+c.address+' tcp dport '+Number(c.tlsPort)+' accept','tcp dport '+Number(c.tlsPort)+' drop','}','}'].join('\n'));}

const stateStatuses=['prepared','active','failed','recovery_required','rolled_back'];
const isDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function assertV1Config(c){
 if(!isRecord(c)||(Object.hasOwn(c,'version')&&c.version!==1)||Object.hasOwn(c,'proxyUid'))throw fail('gpu_firewall_state_invalid');
}
function validateJournal(state,expectedVersion=1){
 try{
  if(expectedVersion!==1||!isRecord(state)||state.version!==1||!stateStatuses.includes(state.status)||!isRecord(state.config)||!isDigest(state.policySha256))throw Error();
  assertV1Config(state.config);
  if(sha(render(state.config))!==state.policySha256)throw Error();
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
function readState(dir,uid,io=fs,validator=validateJournal){
 const file=path.join(dir,STATE_FILE);let fd;
 try{fd=io.openSync(file,io.constants.O_RDONLY|io.constants.O_NOFOLLOW|io.constants.O_NONBLOCK);}
 catch(e){if(e.code==='ENOENT')return null;throw fail('gpu_firewall_state_unreadable');}
 try{
  const s=io.fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||s.uid!==uid||(s.mode&0o777)!==0o600||s.size<2||s.size>8192)throw fail('gpu_firewall_state_unsafe');
  let state;try{state=JSON.parse(io.readFileSync(fd,'utf8'));}catch{throw fail('gpu_firewall_state_invalid');}
  return validator(state);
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
 if(report?.status!=='READY_FOR_OPERATOR_REVIEW'){
  if(process.env.SOURCE_AI_GPU_DEBUG_RESTORE_PREFLIGHT==='1')
   console.error(JSON.stringify({restorePreflight:{config:state.config,report}}));
  throw fail('gpu_firewall_restore_preflight_requires_manual_review');
 }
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
function dispatch(a){
 if(a[0]==='--apply'&&(a.length===8||a.length===9))return apply({config:{address:a[1],workerAddress:a[2],iface:a[3],tlsPort:a[4],upstreamPort:a[5]},approvedPolicySha256:a[6],confirmation:a[7],stateDir:a[8]||DEFAULT_STATE_DIR});
 if(a[0]==='--rollback'&&(a.length===1||a.length===2))return rollback({stateDir:a[1]||DEFAULT_STATE_DIR});
 if(a[0]==='--restore'&&(a.length===1||a.length===2))return restore({stateDir:a[1]||DEFAULT_STATE_DIR});
 if(a[0]==='--status'&&(a.length===1||a.length===2))return status({stateDir:a[1]||DEFAULT_STATE_DIR});
 throw fail('gpu_firewall_transaction_arguments_invalid');
}
function validCliArguments(a){
 return (a[0]==='--apply'&&(a.length===8||a.length===9))||
  (['--rollback','--restore','--status'].includes(a[0])&&(a.length===1||a.length===2));
}
function main(){
 const a=process.argv.slice(2);
 if(a[0]==='--prepare-lock'&&a.length===1)return {prepared:true,lockPath:prepareMaintenanceLock()};
 if(a[0]==='--_locked'){
  if(!assertFlockParent()&&process.env.SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD!=='1')throw fail('gpu_firewall_maintenance_lock_required');
  return dispatch(a.slice(1));
 }
 if(!validCliArguments(a))throw fail('gpu_firewall_transaction_arguments_invalid');
 const mode=a[0]==='--status'?'shared':'exclusive';
 const code=runMaintenanceLocked(mode,process.execPath,[__filename,'--_locked',...a]);
 process.exitCode=code;return undefined;
}
if(require.main===module){try{const result=main();if(result!==undefined)console.log(JSON.stringify(result));}catch(e){console.error(e.message&&/^gpu_firewall_/.test(e.message)?e.message:'gpu_firewall_transaction_failed');process.exitCode=2;}}
const exported={apply,restore,rollback,status,expectedSnapshot,validateJournal,normalizeSnapshot,sha,CONFIRM,DEFAULT_STATE_DIR};
if(process.env.SOURCE_AI_GPU_TEST_SUPPORT==='1'){
 Object.defineProperty(exported,'__testSupport',{enumerable:false,value:Object.freeze({
  fail,sha,normalizeSnapshot,withTransactionLock,validateStateDir,ensureStateDir,
  readState,writeState,tableSnapshot,writePolicyFile,cleanupPolicyFile,
  DEFAULT_STATE_DIR,STATE_FILE,prepareMaintenanceLock,runMaintenanceLocked,assertFlockParent
 })});
}
module.exports=exported;

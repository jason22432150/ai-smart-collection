'use strict';
// CI-only orchestration candidate. The adapter must acquire and hold the
// exclusive lease throughout inspection; no production mutation is exposed.
// Trusted synchronous test callbacks only. This is not a sandbox: ordinary
// functions can still schedule asynchronous work, so no production operation
// may be supplied by an untrusted caller.
function assertSyncOperation(fn){
 const {types}=require('node:util');
 if(typeof fn!=='function'||types.isAsyncFunction(fn)||types.isGeneratorFunction(fn))throw Error('maintenance_invalid_adapter');
}
function coordinateMaintenance({stop,attempt,delay,maxAttempts=5}){
 if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>10)throw Error('maintenance_invalid_attempts');
 if([stop,attempt,delay].some(fn=>typeof fn!=='function'))throw Error('maintenance_invalid_adapter');
 stop();
 for(let i=0;i<maxAttempts;i++){
  const result=attempt();
  if(result==='verified')return;
  if(result!=='busy')throw Error('maintenance_unverified');
  if(i+1<maxAttempts)delay();
 }
 throw Error('maintenance_busy');
}
// CI-only: validate the existing lock without creating or repairing it.
// Match the production prepare-lock layout; non-root fixtures use their own
// UID/GID. This is not a production trust boundary against arbitrary root.
function inspectUnderLease(lockPath,inspect,mode){
 const fs=require('node:fs'),path=require('node:path');
 const {spawnSync}=require('node:child_process');
 if(process.platform!=='linux'||typeof lockPath!=='string'||!path.isAbsolute(lockPath)||path.resolve(lockPath)!==lockPath||typeof inspect!=='function')throw Error('maintenance_invalid_probe');
 const dir=path.dirname(lockPath),parent=path.dirname(dir),uid=process.getuid();
 // Native CI uses the actual dedicated NSS identity. Temporary non-root
 // fixtures remain isolated and cannot select the installed runtime path.
 const installed=lockPath==='/run/source-ai-gpu/maintenance.lock';
 if(!installed&&uid===0)throw Error('maintenance_probe_failed');
 let identity;
 function trustedIdentity(){
  if(!installed)return {uid,gid:process.getgid()};
  if(uid!==0)throw Error('maintenance_probe_failed');
  // Reuse the existing pure validator without calling prepare-lock (which
  // could create files). Enable only the existing CI test export.
  const old=process.env.SOURCE_AI_GPU_TEST_SUPPORT;
  try{
   process.env.SOURCE_AI_GPU_TEST_SUPPORT='1';
   const validator=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport?.maintenanceIdentity;
   if(typeof validator!=='function')throw Error();
   return validator((name,args)=>{
    const r=spawnSync(name,args,{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'}});
    if(r.error||r.signal||r.status!==0||typeof r.stdout!=='string'||typeof r.stderr!=='string'||r.stderr.trim())throw Error();
    return r;
   });
  }catch{throw Error('maintenance_probe_failed');}
  finally{if(old===undefined)delete process.env.SOURCE_AI_GPU_TEST_SUPPORT;else process.env.SOURCE_AI_GPU_TEST_SUPPORT=old;}
 }
 let fd,initial;
 const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
 function snapshot(){
  const p=fs.lstatSync(parent),d=fs.lstatSync(dir),f=fs.lstatSync(lockPath);
  if(path.basename(dir)!=='source-ai-gpu'||path.basename(lockPath)!=='maintenance.lock'||
     fs.realpathSync(lockPath)!==lockPath||!p.isDirectory()||p.uid!==uid||p.gid!==(installed?0:process.getgid())||(p.mode&0o022)!==0||
     !d.isDirectory()||d.uid!==uid||d.gid!==identity.gid||(d.mode&0o7777)!==0o750||
     !f.isFile()||f.uid!==uid||f.gid!==d.gid||f.nlink!==1||(f.mode&0o7777)!==0o640||
     fs.readdirSync(dir).join(',')!=='maintenance.lock')throw Error('maintenance_probe_failed');
  return [p,d,f];
 }
 function verify(){
  try{
   const current=snapshot(),opened=fs.fstatSync(fd),f=current[2];
   if(!current.every((v,i)=>same(v,initial[i]))||!same(f,opened)||!opened.isFile()||
      opened.uid!==f.uid||opened.gid!==f.gid||opened.nlink!==1||(opened.mode&0o7777)!==0o640)throw Error();
  }catch{throw Error('maintenance_probe_failed');}
 }
 try{
  try{identity=trustedIdentity();initial=snapshot();fd=fs.openSync(lockPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch{throw Error('maintenance_probe_failed');}
  verify();
  const r=spawnSync('/usr/bin/flock',[mode==='shared'?'--shared':'--exclusive','--nonblock','--conflict-exit-code','75','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000});
  if(r.error||r.signal||r.status===null)throw Error('maintenance_probe_failed');
  verify();
  if(r.status===75)return 'busy';
  if(r.status!==0)throw Error('maintenance_probe_failed');
  const checkpoint=()=>{
   verify();
   const latest=trustedIdentity();
   if(latest.uid!==identity.uid||latest.gid!==identity.gid)throw Error('maintenance_probe_failed');
   verify();
  };
  if(inspect(checkpoint)!==true)throw Error('maintenance_unverified');
  checkpoint();
  return 'verified';
 }finally{if(fd!==undefined)fs.closeSync(fd);}
}
function inspectUnderExclusiveLease(lockPath,inspect){return inspectUnderLease(lockPath,inspect,'exclusive');}
// Only trusted, synchronous read-only test operations may use this path.
function inspectUnderSharedLease(lockPath,inspect){assertSyncOperation(inspect);return inspectUnderLease(lockPath,inspect,'shared');}
// Use the same descriptor validation for a fixed read-only probe.
function probeExclusiveLease(lockPath){return inspectUnderExclusiveLease(lockPath,()=>true);}
// Strict read-only snapshot of the installed proxy unit. Call under the
// exclusive lease; a stopped unit alone does not prove UID/socket quiescence.
function verifyProxyStopped(command=require('node:child_process').spawnSync){
 const expected={Id:'source-ai-gpu-proxy.service',LoadState:'loaded',ActiveState:'inactive',SubState:'dead',MainPID:'0',ControlPID:'0',Job:''};
 const keys=Object.keys(expected);
 const r=command('/usr/bin/systemctl',['show','--no-pager',...keys.map(k=>'--property='+k),'source-ai-gpu-proxy.service'],{encoding:'utf8',timeout:3000,maxBuffer:65536});
 if(!r||r.error||r.signal||r.status!==0||typeof r.stdout!=='string'||typeof r.stderr!=='string'||r.stderr.trim())throw Error('maintenance_systemd_unverified');
 const seen=new Map();
 for(const line of r.stdout.trimEnd().split('\n')){
  const i=line.indexOf('='),key=line.slice(0,i);
  if(i<1||!keys.includes(key)||seen.has(key))throw Error('maintenance_systemd_unverified');
  seen.set(key,line.slice(i+1));
 }
 if(keys.some(k=>!seen.has(k)))throw Error('maintenance_systemd_unverified');
 if(keys.some(k=>seen.get(k)!==expected[k]))throw Error('maintenance_proxy_not_stopped');
 return true;
}
// Reuse the existing read-only V2 identity and idle audits. A positive
// result is only point-in-time evidence in the visible PID/NSS namespace.
function verifyProxyUidIdle(config,probe){
 const {auditV2Identity,auditV2Idle}=require('../infra/gpu/source-ai-firewall-audit.cjs');
 const identity=auditV2Identity(config,probe);
 if(identity.checks.proxy_identity!=='pass'||identity.findings.length)throw Error('maintenance_uid_identity_unverified');
 const idle=auditV2Idle(config,probe);
 if(idle.checks.proxy_uid_idle==='blocked')throw Error('maintenance_uid_busy');
 if(idle.checks.proxy_uid_idle!=='pass'||idle.findings.length)throw Error('maintenance_uid_unverified');
 return true;
}
// Inspect all TCP states on the dedicated local TLS port, including IPv6,
// wildcard listeners and residual connections. A TIME-WAIT row is
// conservatively a blocker too. Only the current network namespace is visible.
function verifyProxySocketIdle(config,command=require('node:child_process').spawnSync){
 require('../infra/gpu/source-ai-firewall-policy.cjs').renderV2(config);
 const r=command('/usr/bin/ss',['-H','-n','-t','-a','state','all','sport','=',':'+config.tlsPort],{encoding:'utf8',timeout:3000,maxBuffer:2*1024*1024});
 if(!r||r.error||r.signal||r.status!==0||typeof r.stdout!=='string'||typeof r.stderr!=='string'||r.stderr.trim())throw Error('maintenance_socket_unverified');
 // The kernel-side port filter means any nonempty output is a blocker;
 // no parsing or assumptions about endpoint formatting are needed.
 if(r.stdout.trim())throw Error('maintenance_socket_busy');
 return true;
}
// CI-only: require the restore unit to be stopped cleanly, not merely unlocked.
// A successful active/exited oneshot must be stopped explicitly before maintenance.
function verifyRestoreStopped(command=require('node:child_process').spawnSync){
 const expected={Id:'source-ai-gpu-firewall-restore.service',LoadState:'loaded',ActiveState:'inactive',SubState:'dead',Result:'success',MainPID:'0',ControlPID:'0',Job:''};
 const keys=Object.keys(expected);
 const r=command('/usr/bin/systemctl',['show','--no-pager',...keys.map(k=>'--property='+k),expected.Id],{encoding:'utf8',timeout:3000,maxBuffer:65536});
 if(!r||r.error||r.signal||r.status!==0||typeof r.stdout!=='string'||typeof r.stderr!=='string'||r.stderr.trim())throw Error('maintenance_restore_unverified');
 const seen=new Map();
 for(const line of r.stdout.trimEnd().split('\n')){
  const i=line.indexOf('='),key=line.slice(0,i);
  if(i<1||!keys.includes(key)||seen.has(key))throw Error('maintenance_restore_unverified');
  seen.set(key,line.slice(i+1));
 }
 if(keys.some(k=>!seen.has(k)))throw Error('maintenance_restore_unverified');
 if(keys.some(k=>seen.get(k)!==expected[k]))throw Error('maintenance_restore_not_stopped');
 return true;
}
// CI-only synchronous transaction-shaped candidate. The operation is invoked
// only after inspection and identity revalidation, inside the same lease.
// No production transaction, journal or nft command is wired here.
function withVerifiedMaintenance(lockPath,config,operation,{systemdCommand,uidProbe,socketCommand}={}){
 assertSyncOperation(operation);
 require('../infra/gpu/source-ai-firewall-policy.cjs').renderV2(config);
 return inspectUnderExclusiveLease(lockPath,(checkpoint)=>{
  verifyProxyStopped(systemdCommand);
  verifyRestoreStopped(systemdCommand);
  verifyProxyUidIdle(config,uidProbe);
  verifyProxySocketIdle(config,socketCommand);
  verifyProxyStopped(systemdCommand);
  verifyRestoreStopped(systemdCommand);
  checkpoint();
  if(operation(checkpoint)!==true)throw Error('maintenance_operation_unverified');
  checkpoint();
  return true;
 });
}
function inspectProxyQuiescence(lockPath,config,options){
 return withVerifiedMaintenance(lockPath,config,()=>true,options);
}
// CI-only double-lock fixture: never select the installed transaction directory.
// The existing transaction lock is acquired exactly once inside maintenance.
function withCandidateTransactionLocks(lockPath,config,operation,options){
 const path=require('node:path');
 if(process.env.SOURCE_AI_GPU_TEST_SUPPORT!=='1'||process.getuid()===0||
    typeof lockPath!=='string'||typeof operation!=='function'||
    lockPath==='/run/source-ai-gpu/maintenance.lock')throw Error('maintenance_invalid_adapter');
 assertSyncOperation(operation);
 const {withTransactionLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 const tempRoot=path.dirname(path.dirname(lockPath));
 return withVerifiedMaintenance(lockPath,config,(checkpoint)=>withTransactionLock({
  platform:process.platform,uid:process.getuid(),rootRequired:false,tempRoot
 },()=>{
  checkpoint();
  if(operation()!==true)throw Error('maintenance_operation_unverified');
  checkpoint();
  return true;
 }),options);
}
module.exports={inspectUnderSharedLease,coordinateMaintenance,probeExclusiveLease,inspectUnderExclusiveLease,verifyProxyStopped,verifyProxyUidIdle,verifyProxySocketIdle,verifyRestoreStopped,inspectProxyQuiescence,withVerifiedMaintenance,withCandidateTransactionLocks};

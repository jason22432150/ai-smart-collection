'use strict';
process.env.SOURCE_AI_GPU_TEST_SUPPORT='1';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const {prepareMaintenanceLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
function fixture(options={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-maintenance-lock-'));
 const uid=process.getuid(),gid=process.getgid();
 const passwd='source-ai-gpu:x:'+uid+':'+gid+'::/nonexistent:/usr/sbin/nologin',group='source-ai-gpu:x:'+gid+':';
 const command=(name,args)=>{
  if(name==='/usr/bin/getent'){
   const [db,key]=args;
   if(db==='passwd'){
    if(key==='source-ai-gpu'||key===String(uid))return {status:0,stdout:passwd+'\n'};
    if(key===undefined)return {status:0,stdout:passwd+(options.duplicateUid?'\nother:x:'+uid+':999::/nonexistent:/usr/sbin/nologin':'')+'\n'};
   }
   if(db==='group'){
    if(key==='source-ai-gpu'||key===String(gid))return {status:0,stdout:group+'\n'};
    if(key===undefined)return {status:0,stdout:group+(options.duplicateGid?'\nother:x:'+gid+':':'')+'\n'};
   }
  }
  if(name==='/usr/bin/id'&&args[0]==='-G')return {status:0,stdout:String(gid)+(options.supplementary?' 9999':'')+'\n'};
  return {status:126,stdout:''};
 };
 return {root,uid,gid,deps:{platform:'linux',uid,rootRequired:false,runDir:root,command}};
}
test('prepare creates a private service-group lock path and is idempotent',()=>{
 const f=fixture();try{
  const file=prepareMaintenanceLock(f.deps),dir=path.dirname(file),d=fs.statSync(dir),s=fs.statSync(file);
  assert.equal(file,path.join(f.root,'source-ai-gpu','maintenance.lock'));
  assert.equal(d.uid,f.uid);assert.equal(d.gid,f.gid);assert.equal(d.mode&0o777,0o750);
  assert.equal(s.uid,f.uid);assert.equal(s.gid,f.gid);assert.equal(s.mode&0o777,0o640);assert.equal(s.size,0);
  assert.deepEqual(fs.readdirSync(dir),['maintenance.lock']);assert.equal(prepareMaintenanceLock(f.deps),file);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('prepare rejects duplicate identities and supplementary groups before creating lock',()=>{
 for(const o of [{duplicateUid:true},{duplicateGid:true},{supplementary:true}]){
  const f=fixture(o);try{assert.throws(()=>prepareMaintenanceLock(f.deps),/gpu_firewall_maintenance_identity_unverified/);assert.equal(fs.existsSync(path.join(f.root,'source-ai-gpu')),false);}
  finally{fs.rmSync(f.root,{recursive:true,force:true});}
 }
});
test('prepare refuses symlinked or unsafe existing paths without repairing them',()=>{
 const f=fixture();try{
  const target=path.join(f.root,'target');fs.mkdirSync(target,{mode:0o700});fs.symlinkSync(target,path.join(f.root,'source-ai-gpu'));
  assert.throws(()=>prepareMaintenanceLock(f.deps),/gpu_firewall_maintenance_lock_unsafe/);
  assert.ok(fs.lstatSync(path.join(f.root,'source-ai-gpu')).isSymbolicLink());
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
 const g=fixture();try{const file=prepareMaintenanceLock(g.deps);fs.chmodSync(file,0o660);assert.throws(()=>prepareMaintenanceLock(g.deps),/gpu_firewall_maintenance_lock_unsafe/);assert.equal(fs.statSync(file).mode&0o777,0o660);}
 finally{fs.rmSync(g.root,{recursive:true,force:true});}
});
test('a live shared proxy lease blocks exclusive maintenance until process exit',async()=>{
 if(process.platform!=='linux'||!fs.existsSync('/usr/bin/flock'))return;
 const f=fixture();let child,closed;
 try{
  const file=prepareMaintenanceLock(f.deps);
  child=spawn('/usr/bin/flock',['--shared','--no-fork',file,'/usr/bin/sleep','30'],{stdio:'ignore'});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  let blocked=false;
  for(let i=0;i<50;i++){
   const r=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75',file,'/usr/bin/true'],{encoding:'utf8',timeout:3000});
   if(r.status===75){blocked=true;break;}await new Promise(resolve=>setTimeout(resolve,20));
  }
  assert.equal(blocked,true);
  closed=new Promise(resolve=>child.once('close',resolve));child.kill('SIGTERM');await closed;
  const released=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75',file,'/usr/bin/true'],{encoding:'utf8',timeout:3000});
  assert.equal(released.status,0,released.stderr);
 }finally{
  if(child&&child.exitCode===null&&child.signalCode===null){closed=new Promise(resolve=>child.once('close',resolve));child.kill('SIGKILL');await closed;}
  fs.rmSync(f.root,{recursive:true,force:true});
 }
});

const {coordinateMaintenance}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
test('coordination retries only contention and stops before acquiring',()=>{
 const calls=[];let count=0;
 coordinateMaintenance({stop:()=>calls.push('stop'),attempt:()=>{calls.push('attempt');return ++count===3?'verified':'busy';},delay:()=>calls.push('delay')});
 assert.deepEqual(calls,['stop','attempt','delay','attempt','delay','attempt']);
});
test('coordination fails closed on exhausted contention or inspection error',()=>{
 let attempts=0,delays=0;
 assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{attempts++;return 'busy';},delay:()=>delays++,maxAttempts:3}),/maintenance_busy/);
 assert.equal(attempts,3);assert.equal(delays,2);
 attempts=0;
 assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{attempts++;return 'unverified';},delay:()=>assert.fail('unexpected retry')}),/maintenance_unverified/);
 assert.equal(attempts,1);
 assert.throws(()=>coordinateMaintenance({stop:()=>{throw Error('stop_failed');},attempt:()=>assert.fail('unexpected attempt'),delay:()=>{}}),/stop_failed/);
});

test('invalid retry budget or adapter never stops the service',()=>{
 for(const maxAttempts of [0,11,1.5,NaN,Infinity]){
  assert.throws(()=>coordinateMaintenance({stop:()=>assert.fail('unexpected stop'),attempt:()=>{},delay:()=>{},maxAttempts}),/maintenance_invalid_attempts/);
 }
 assert.throws(()=>coordinateMaintenance({stop:()=>assert.fail('unexpected stop'),attempt:null,delay:()=>{}}),/maintenance_invalid_adapter/);
});
test('unexpected adapter exceptions are not retried',()=>{
 const error=Error('inspection_failed');let count=0;
 assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{count++;throw error;},delay:()=>assert.fail('unexpected delay')}),e=>e===error);
 assert.equal(count,1);
});

test('real exclusive probe retries contention and releases after shared holder exits',()=>{
 if(process.platform!=='linux')return;
 const {probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const f=fixture();
 try{
  const file=prepareMaintenanceLock(f.deps);
  // A flock on an inherited descriptor persists while this parent keeps it open.
  const fd=fs.openSync(file,'r');
  try{
   const held=spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000});
   assert.equal(held.status,0,held.stderr?.toString());
   assert.equal(probeExclusiveLease(file),'busy');
   let attempts=0;
   assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{attempts++;return probeExclusiveLease(file);},delay:()=>{},maxAttempts:3}),/maintenance_busy/);
   assert.equal(attempts,3);
  }finally{fs.closeSync(fd);}
  let attempts=0;
  coordinateMaintenance({stop:()=>{},attempt:()=>{attempts++;return probeExclusiveLease(file);},delay:()=>assert.fail('unexpected retry')});
  assert.equal(attempts,1);
  assert.throws(()=>probeExclusiveLease(path.join(f.root,'missing','lock')),/maintenance_probe_failed/);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('exclusive lease persists throughout synchronous inspection and releases on all outcomes',()=>{
 if(process.platform!=='linux')return;
 const {inspectUnderExclusiveLease,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const f=fixture();
 try{
  const file=prepareMaintenanceLock(f.deps);
  const inspect=()=>{
   const competing=spawnSync('/usr/bin/flock',['--shared','--nonblock','--conflict-exit-code','75',file,'/usr/bin/true'],{timeout:3000});
   assert.equal(competing.status,75);
   assert.equal(probeExclusiveLease(file),'busy');
   return true;
  };
  assert.equal(inspectUnderExclusiveLease(file,inspect),'verified');
  assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>inspectUnderExclusiveLease(file,()=>{inspect();throw Error('inspection_failed');}),/inspection_failed/);
  assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>inspectUnderExclusiveLease(file,()=>false),/maintenance_unverified/);
  assert.equal(probeExclusiveLease(file),'verified');
  const fd=fs.openSync(file,'r');
  try{
   assert.equal(spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000}).status,0);
   assert.equal(inspectUnderExclusiveLease(file,()=>assert.fail('inspection during contention')),'busy');
  }finally{fs.closeSync(fd);}
  assert.equal(inspectUnderExclusiveLease(file,inspect),'verified');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('systemd snapshot requires loaded inactive dead proxy with zero PIDs and no queued job',()=>{
 const {verifyProxyStopped}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const good='Id=source-ai-gpu-proxy.service\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n';
 const command=(name,args,opts)=>{
  assert.equal(name,'/usr/bin/systemctl');assert.equal(args.at(-1),'source-ai-gpu-proxy.service');assert.equal(opts.timeout,3000);
  return {status:0,stdout:good,stderr:''};
 };
 assert.equal(verifyProxyStopped(command),true);
 for(const bad of [good.replace('MainPID=0','MainPID=42'),good.replace('ControlPID=0','ControlPID=42'),good.replace('ActiveState=inactive','ActiveState=activating'),good.replace('SubState=dead','SubState=stop-sigterm'),good.replace('LoadState=loaded','LoadState=not-found'),good.replace('Job=','Job=17'),good.replace('Job=\n',''),good+'MainPID=0\n',good.replace('Id=source-ai-gpu-proxy.service','Id=other.service')]){
  assert.throws(()=>verifyProxyStopped(()=>({status:0,stdout:bad,stderr:''})),/maintenance_(systemd_unverified|proxy_not_stopped)/);
 }
 for(const failure of [{status:1,stdout:good,stderr:''},{status:null,signal:'SIGTERM',stdout:good,stderr:''},{status:0,error:Error('timeout'),stdout:good,stderr:''},{status:0,stdout:good,stderr:'warning'},{status:0,stdout:good},{status:0,stdout:good,stderr:null},{status:0,stdout:undefined,stderr:''},{status:0,stdout:good.replace('Job=\n',''),stderr:''},null]){
  assert.throws(()=>verifyProxyStopped(()=>failure),/maintenance_systemd_unverified/);
 }
});
test('failed systemd inspection under a real exclusive lease releases it without retry',()=>{
 if(process.platform!=='linux')return;
 const {verifyProxyStopped,inspectUnderExclusiveLease,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const f=fixture();try{
  const file=prepareMaintenanceLock(f.deps);let attempts=0;
  assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{attempts++;return inspectUnderExclusiveLease(file,()=>verifyProxyStopped(()=>{
   assert.equal(probeExclusiveLease(file),'busy');return {status:1,stdout:''};
  }));},delay:()=>assert.fail('unexpected retry')}),/maintenance_systemd_unverified/);
  assert.equal(attempts,1);assert.equal(probeExclusiveLease(file),'verified');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('UID quiescence requires verified identity and all four process UID fields idle',()=>{
 const {verifyProxyUidIdle}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:'18443',upstreamPort:'18080'};
 const passwd='source-ai-gpu:x:24001:24002::/nonexistent:/usr/sbin/nologin\n',group='source-ai-gpu:x:24002:\n';
 const probe=(processes,identity=passwd)=>({platform:'linux',command(name,args){
  if(name==='getent')return {status:0,stdout:args[0]==='passwd'?identity:group};
  assert.equal(name,'ps');assert.deepEqual(args,['-eo','ruid=,euid=,suid=,fuid=,pid=']);
  return {status:0,stdout:processes};
 }});
 assert.equal(verifyProxyUidIdle(config,probe('0 0 0 0 1\n')),true);
 for(let i=0;i<4;i++){
  const row=['0','0','0','0','42'];row[i]='24001';
  assert.throws(()=>verifyProxyUidIdle(config,probe(row.join(' ')+'\n')),/maintenance_uid_busy/);
 }
 for(const invalid of ['', '0 0 0 1\n','0 0 unknown 0 1\n']){
  assert.throws(()=>verifyProxyUidIdle(config,probe(invalid)),/maintenance_uid_unverified/);
 }
 assert.throws(()=>verifyProxyUidIdle(config,probe('0 0 0 0 1\n',passwd.replace('24001','24003'))),/maintenance_uid_identity_unverified/);
 assert.throws(()=>verifyProxyUidIdle(config,{platform:'darwin',command:()=>assert.fail('unexpected command')}),/maintenance_uid_identity_unverified/);
 if(process.platform==='linux'){
  const f=fixture();try{
   const file=prepareMaintenanceLock(f.deps);
   const p=probe('0 24001 0 0 42\n');
   const command=p.command;
   p.command=(name,args)=>{assert.equal(require('./source-ai-gpu-maintenance-coordinator.support.cjs').probeExclusiveLease(file),'busy');return command(name,args);};
   assert.throws(()=>require('./source-ai-gpu-maintenance-coordinator.support.cjs').inspectUnderExclusiveLease(file,()=>verifyProxyUidIdle(config,p)),/maintenance_uid_busy/);
   assert.equal(require('./source-ai-gpu-maintenance-coordinator.support.cjs').probeExclusiveLease(file),'verified');
  }finally{fs.rmSync(f.root,{recursive:true,force:true});}
 }
});

test('TCP quiescence rejects all matching local-port rows and ambiguous command results',()=>{
 const {verifyProxySocketIdle}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:'18443',upstreamPort:'18080'};
 const clean={status:0,stdout:'',stderr:''};
 assert.equal(verifyProxySocketIdle(config,(name,args,opts)=>{
  assert.equal(name,'/usr/bin/ss');assert.deepEqual(args,['-H','-n','-t','-a','state','all','sport','=',':18443']);assert.equal(opts.timeout,3000);return clean;
 }),true);
 for(const row of ['LISTEN 0 128 0.0.0.0:18443 0.0.0.0:*','LISTEN 0 128 [::]:18443 [::]:*','ESTAB 0 0 10.20.0.2:18443 10.20.0.3:12345','TIME-WAIT 0 0 10.20.0.2:18443 10.20.0.3:12345','unexpected output']){
  assert.throws(()=>verifyProxySocketIdle(config,()=>({...clean,stdout:row+'\n'})),/maintenance_socket_busy/);
 }
 for(const failure of [{...clean,status:1},{...clean,error:Error('timeout')},{...clean,signal:'SIGTERM'},{...clean,stderr:'inspection warning'},{...clean,stdout:undefined}]){
  assert.throws(()=>verifyProxySocketIdle(config,()=>failure),/maintenance_socket_unverified/);
 }
});
test('combined quiescence inspects systemd UID and sockets under one real exclusive lease',()=>{
 if(process.platform!=='linux')return;
 const {inspectProxyQuiescence,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:'18443',upstreamPort:'18080'};
 const f=fixture();try{
  const file=prepareMaintenanceLock(f.deps),calls=[];
  const locked=()=>assert.equal(probeExclusiveLease(file),'busy');
  const options={
   systemdCommand:(_name,args)=>{locked();const unit=args.at(-1),restore=unit==='source-ai-gpu-firewall-restore.service';calls.push(restore?'restore':'systemd');return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(restore?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){locked();if(name==='ps'){calls.push('ps');return {status:0,stdout:'0 0 0 0 1\n'};}return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:24001:24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>{locked();calls.push('socket');return {status:0,stdout:'',stderr:''};}
  };
  assert.equal(inspectProxyQuiescence(file,config,options),'verified');
  assert.deepEqual(calls,['systemd','restore','ps','socket','systemd','restore']);
  assert.equal(probeExclusiveLease(file),'verified');
  calls.length=0;
  assert.throws(()=>inspectProxyQuiescence(file,config,{...options,socketCommand:()=>{locked();return {status:0,stdout:'LISTEN',stderr:''};}}),/maintenance_socket_busy/);
  assert.deepEqual(calls,['systemd','restore','ps']);assert.equal(probeExclusiveLease(file),'verified');
  calls.length=0;
  let attempts=0;
  assert.throws(()=>coordinateMaintenance({stop:()=>{},attempt:()=>{
   attempts++;
   return inspectProxyQuiescence(file,config,{...options,systemdCommand:(name,args)=>{
    const r=options.systemdCommand(name,args);
    return {...r,stderr:'unexpected systemctl diagnostic'};
   }});
  },delay:()=>assert.fail('unexpected retry')}),/maintenance_systemd_unverified/);
  assert.equal(attempts,1);
  assert.deepEqual(calls,['systemd']);
  assert.equal(probeExclusiveLease(file),'verified');
  calls.length=0;
  let restoreChecks=0;
  assert.throws(()=>inspectProxyQuiescence(file,config,{...options,systemdCommand:(name,args)=>{
   const r=options.systemdCommand(name,args);
   if(args.at(-1)==='source-ai-gpu-firewall-restore.service'&&++restoreChecks===2)return {...r,stdout:r.stdout.replace('Result=success','Result=exit-code')};
   return r;
  }}),/maintenance_restore_not_stopped/);
  assert.deepEqual(calls,['systemd','restore','ps','socket','systemd','restore']);
  assert.equal(probeExclusiveLease(file),'verified');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('real Linux TCP listeners and established connections block exclusive inspection', {timeout:15000}, async()=>{
 if(process.platform!=='linux')return;
 const net=require('node:net');
 const {verifyProxySocketIdle,inspectUnderExclusiveLease,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const f=fixture();
 try{
  const file=prepareMaintenanceLock(f.deps);
  for(const host of ['127.0.0.1','::1']){
   const sockets=new Set();
   const server=net.createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});});
   let client;
   try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen({host,port:0},resolve);});
    const port=server.address().port;
    const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:String(port),upstreamPort:port===18080?'18081':'18080'};
    const inspect=()=>inspectUnderExclusiveLease(file,()=>{
     assert.equal(probeExclusiveLease(file),'busy');
     return verifyProxySocketIdle(config);
    });
    assert.throws(inspect,/maintenance_socket_busy/);
    assert.equal(probeExclusiveLease(file),'verified');
    const accepted=new Promise(resolve=>server.once('connection',resolve));
    client=net.createConnection({host,port});
    await new Promise((resolve,reject)=>{client.once('connect',resolve);client.once('error',reject);});
    await accepted;
    // Stop listening but retain the accepted connection.
    const closed=new Promise(resolve=>server.close(resolve));
    assert.throws(inspect,/maintenance_socket_busy/);
    assert.equal(probeExclusiveLease(file),'verified');
    // Abort the accepted connection to avoid generating a local TIME-WAIT row.
    for(const socket of sockets)socket.resetAndDestroy();
    client.destroy();
    await closed;
    assert.equal(inspect(),'verified');
    assert.equal(probeExclusiveLease(file),'verified');
   }finally{
    if(client)client.destroy();
    for(const socket of sockets)socket.destroy();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
   }
  }
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('restore snapshot refuses active exited, failed, pending and ambiguous states',()=>{
 const {verifyRestoreStopped}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const good='Id=source-ai-gpu-firewall-restore.service\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nResult=success\nMainPID=0\nControlPID=0\nJob=\n';
 const clean={status:0,stderr:'',stdout:good};
 assert.equal(verifyRestoreStopped((name,args,opts)=>{
  assert.equal(name,'/usr/bin/systemctl');assert.equal(args.at(-1),'source-ai-gpu-firewall-restore.service');assert.equal(opts.timeout,3000);return clean;
 }),true);
 for(const stdout of [good.replace('ActiveState=inactive','ActiveState=active').replace('SubState=dead','SubState=exited'),good.replace('Result=success','Result=exit-code'),good.replace('ActiveState=inactive','ActiveState=failed'),good.replace('ActiveState=inactive','ActiveState=activating'),good.replace('MainPID=0','MainPID=42'),good.replace('ControlPID=0','ControlPID=42'),good.replace('Job=','Job=17'),good.replace('LoadState=loaded','LoadState=not-found')]){
  assert.throws(()=>verifyRestoreStopped(()=>({...clean,stdout})),/maintenance_restore_not_stopped/);
 }
 for(const r of [{...clean,stdout:good.replace('Result=success\n','')},{...clean,stdout:good+'Result=success\n'},{...clean,stderr:'warning'},{...clean,status:1},{...clean,error:Error('timeout')}]){
  assert.throws(()=>verifyRestoreStopped(()=>r),/maintenance_restore_unverified/);
 }
});

test('exclusive inspection refuses unsafe lock identity and detects replacement',()=>{
 if(process.platform!=='linux')return;
 const {inspectUnderExclusiveLease,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 for(const kind of ['mode','directory-mode','symlink','hardlink','replacement']){
  const f=fixture();try{
   const file=prepareMaintenanceLock(f.deps),dir=path.dirname(file),other=path.join(f.root,'other');
   if(kind==='mode')fs.chmodSync(file,0o660);
   if(kind==='directory-mode')fs.chmodSync(dir,0o770);
   if(kind==='symlink'){fs.renameSync(file,other);fs.symlinkSync(other,file);}
   if(kind==='hardlink')fs.linkSync(file,other);
   if(kind==='replacement'){
    assert.throws(()=>inspectUnderExclusiveLease(file,()=>{
     fs.renameSync(file,other);
     fs.writeFileSync(file,'',{mode:0o640});
     fs.chmodSync(file,0o640);
     return true;
    }),/maintenance_probe_failed/);
    assert.equal(probeExclusiveLease(file),'verified');
    assert.ok(fs.existsSync(other));
   }else{
    assert.throws(()=>inspectUnderExclusiveLease(file,()=>assert.fail('unsafe path inspected')),/maintenance_probe_failed/);
    assert.throws(()=>probeExclusiveLease(file),/maintenance_probe_failed/);
   }
  }finally{fs.rmSync(f.root,{recursive:true,force:true});}
 }
});

test('shared maintenance identity validator rejects ambiguous NSS records and supplementary groups',()=>{
 const {maintenanceIdentity}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 const f=fixture();
 try{
  assert.deepEqual(maintenanceIdentity(f.deps.command),{uid:f.uid,gid:f.gid});
  for(const options of [{duplicateUid:true},{duplicateGid:true},{supplementary:true}]){
   const bad=fixture(options);
   try{assert.throws(()=>maintenanceIdentity(bad.deps.command),/gpu_firewall_maintenance_identity_unverified/);}
   finally{fs.rmSync(bad.root,{recursive:true,force:true});}
  }
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('transaction-shaped maintenance callback stays inside same exclusive lease and fails closed',()=>{
 if(process.platform!=='linux')return;
 const {withVerifiedMaintenance,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const f=fixture();
 const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:'18443',upstreamPort:'18080'};
 try{
  const file=prepareMaintenanceLock(f.deps),calls=[];
  const locked=()=>assert.equal(probeExclusiveLease(file),'busy');
  const options={
   systemdCommand:(_name,args)=>{locked();const unit=args.at(-1);calls.push(unit.includes('restore')?'restore':'proxy');return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(unit.includes('restore')?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){locked();if(name==='ps'){calls.push('ps');return {status:0,stdout:'0 0 0 0 1\n'};}return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:24001:24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>{locked();calls.push('socket');return {status:0,stdout:'',stderr:''};}
  };
  const operation=()=>{locked();calls.push('operation');return true;};
  assert.equal(withVerifiedMaintenance(file,config,operation,options),'verified');
  assert.deepEqual(calls,['proxy','restore','ps','socket','proxy','restore','operation']);
  assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>withVerifiedMaintenance(file,config,()=>{locked();throw Error('operation_failed');},options),/operation_failed/);
  assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>withVerifiedMaintenance(file,config,()=>false,options),/maintenance_operation_unverified/);
  assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>withVerifiedMaintenance(file,config,()=>assert.fail('unsafe operation'),{...options,socketCommand:()=>({status:0,stdout:'LISTEN',stderr:''})}),/maintenance_socket_busy/);
  const fd=fs.openSync(file,'r');
  try{
   assert.equal(spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000}).status,0);
   assert.equal(withVerifiedMaintenance(file,config,()=>assert.fail('operation during contention'),options),'busy');
  }finally{fs.closeSync(fd);}
  assert.equal(probeExclusiveLease(file),'verified');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('candidate takes maintenance then transaction lock and releases in reverse order',()=>{
 if(process.platform!=='linux')return;
 const {withCandidateTransactionLocks,probeExclusiveLease}=require('./source-ai-gpu-maintenance-coordinator.support.cjs');
 const {withTransactionLock}=require('../infra/gpu/source-ai-firewall-transaction.cjs').__testSupport;
 const f=fixture();
 const config={version:2,proxyUid:'24001',address:'10.20.0.2',workerAddress:'10.20.0.3',iface:'eth0',tlsPort:'18443',upstreamPort:'18080'};
 try{
  const file=prepareMaintenanceLock(f.deps),tx=path.join(f.root,'source-ai-gpu-firewall.lock');
  const deps={platform:'linux',uid:f.uid,rootRequired:false,tempRoot:f.root};
  const options={
   systemdCommand:(_name,args)=>{assert.equal(probeExclusiveLease(file),'busy');const unit=args.at(-1);return {status:0,stderr:'',stdout:'Id='+unit+'\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nControlPID=0\nJob=\n'+(unit.includes('restore')?'Result=success\n':'')};},
   uidProbe:{platform:'linux',command(name,args){if(name==='ps')return {status:0,stdout:'0 0 0 0 1\n'};return {status:0,stdout:args[0]==='passwd'?'source-ai-gpu:x:24001:24002::/nonexistent:/usr/sbin/nologin\n':'source-ai-gpu:x:24002:\n'};}},
   socketCommand:()=>({status:0,stdout:'',stderr:''})
  };
  const both=()=>{
   assert.equal(probeExclusiveLease(file),'busy');
   assert.ok(fs.statSync(tx).isDirectory());
   assert.throws(()=>withTransactionLock(deps,()=>assert.fail('nested transaction')),/gpu_firewall_transaction_busy/);
   return true;
  };
  assert.equal(withCandidateTransactionLocks(file,config,both,options),'verified');
  for(const invalid of [async()=>assert.fail('async operation invoked'),function*(){assert.fail('generator invoked');},async function*(){assert.fail('async generator invoked');}]){
   assert.throws(()=>withCandidateTransactionLocks(file,config,invalid,options),/maintenance_invalid_adapter/);
   assert.equal(fs.existsSync(tx),false);assert.equal(probeExclusiveLease(file),'verified');
  }
  assert.throws(()=>withCandidateTransactionLocks(file,config,()=>Promise.resolve(true),options),/maintenance_operation_unverified/);
  assert.equal(fs.existsSync(tx),false);assert.equal(probeExclusiveLease(file),'verified');
  // A replacement during the operation must be rejected, with both locks cleaned up.
  const other=path.join(f.root,'old-maintenance.lock');
  assert.throws(()=>withCandidateTransactionLocks(file,config,()=>{
   both();fs.renameSync(file,other);fs.writeFileSync(file,'',{mode:0o640});fs.chmodSync(file,0o640);
   return true;
  },options),/maintenance_probe_failed/);
  assert.equal(fs.existsSync(tx),false);assert.equal(probeExclusiveLease(file),'verified');
  assert.ok(fs.existsSync(other));

  assert.equal(fs.existsSync(tx),false);assert.equal(probeExclusiveLease(file),'verified');
  assert.throws(()=>withCandidateTransactionLocks(file,config,()=>{both();throw Error('candidate_failed');},options),/candidate_failed/);
  assert.equal(fs.existsSync(tx),false);assert.equal(probeExclusiveLease(file),'verified');
  withTransactionLock(deps,()=>{
   assert.throws(()=>withCandidateTransactionLocks(file,config,()=>assert.fail('transaction busy'),options),/gpu_firewall_transaction_busy/);
   assert.equal(probeExclusiveLease(file),'verified');
   assert.ok(fs.existsSync(tx));
  });
  assert.equal(fs.existsSync(tx),false);
  const fd=fs.openSync(file,'r');
  try{
   assert.equal(spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000}).status,0);
   assert.equal(withCandidateTransactionLocks(file,config,()=>assert.fail('maintenance busy'),options),'busy');
   assert.equal(fs.existsSync(tx),false);
  }finally{fs.closeSync(fd);}
  assert.equal(probeExclusiveLease(file),'verified');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});


// R39: isolated persistent startup-interlock candidate. Positive clearance
// is required even when the transaction journal is absent. This helper is
// deliberately not installed or called by either production systemd unit.
// The caller supplies a private fixture directory, never a production path.
// This is a read-only classification, not a lease or permission to start.
function inspectPersistentStartupFixture(root){
 const fs=require('node:fs'),path=require('node:path');
 try{
  const dir=fs.lstatSync(root);
  if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o7777)!==0o700||
     fs.realpathSync(root)!==root)return 'blocked';
  const file=path.join(root,'startup-interlock.json'),before=fs.lstatSync(file);
  if(!before.isFile()||before.uid!==process.getuid()||before.nlink!==1||
     (before.mode&0o7777)!==0o600||before.size<2||before.size>256)return 'blocked';
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const opened=fs.fstatSync(fd);
   if(!opened.isFile()||opened.uid!==before.uid||opened.nlink!==1||
      (opened.mode&0o7777)!==0o600||opened.dev!==before.dev||opened.ino!==before.ino||
      opened.size!==before.size)return 'blocked';
   const bytes=Buffer.alloc(257),count=fs.readSync(fd,bytes,0,bytes.length,null);
   const after=fs.lstatSync(file),end=fs.fstatSync(fd),currentDir=fs.lstatSync(root);
   if(count!==opened.size||count>256||after.dev!==opened.dev||after.ino!==opened.ino||
      end.size!==opened.size||end.mtimeMs!==opened.mtimeMs||end.ctimeMs!==opened.ctimeMs||
      after.uid!==opened.uid||after.nlink!==1||(after.mode&0o7777)!==0o600||
      currentDir.dev!==dir.dev||currentDir.ino!==dir.ino||currentDir.uid!==dir.uid||
      (currentDir.mode&0o7777)!==0o700)return 'blocked';
   // R40 CI-only fixture: positive clearance requires exclusive ownership of
   // the dedicated fixture directory. A pending intent, temporary publication,
   // recovery marker, or unknown entry blocks startup even with clear bytes.
   const entries=fs.readdirSync(root);
   if(entries.length!==1||entries[0]!=='startup-interlock.json')return 'blocked';
   // Exact canonical encoding also rejects duplicate keys and unknown fields.
   if(bytes.subarray(0,count).equals(Buffer.from('{"version":1,"state":"clear"}\n')))return 'clear';
   return 'blocked';
  }finally{fs.closeSync(fd);}
 }catch{return 'blocked';}
}
test('R39 persistent startup interlock fixture fails closed across fresh processes and journal changes',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-persistent-interlock-'));
 const file=path.join(root,'startup-interlock.json'),journal=path.join(root,'transaction.json');
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const write=value=>{fs.writeFileSync(file,value,{mode:0o600});fs.chmodSync(file,0o600);};
 const fresh=()=>{
  const child=spawnSync(process.execPath,['-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:5000});
  assert.equal(child.status,0,child.stderr);return child.stdout;
 };
 try{
  assert.equal(fresh(),'blocked');
  write(clear);assert.equal(fresh(),'clear');
  write(hold);
  for(const value of [null,'not json','{"version":1}','{"version":2}']){
   if(value===null)fs.rmSync(journal,{force:true});else fs.writeFileSync(journal,value,{mode:0o600});
   assert.equal(fresh(),'blocked');
   assert.equal(fs.readFileSync(file,'utf8'),hold);
  }
  for(const value of ['', '{', '{"version":2,"state":"clear"}\n','{"version":1,"state":"hold","state":"clear"}\n','{"version":1,"state":"clear","extra":true}\n','x'.repeat(257)]){
   write(value);assert.equal(fresh(),'blocked');assert.equal(fs.readFileSync(file,'utf8'),value);
  }
  write(clear);fs.chmodSync(file,0o644);assert.equal(fresh(),'blocked');
  fs.chmodSync(file,0o600);fs.chmodSync(root,0o755);assert.equal(fresh(),'blocked');fs.chmodSync(root,0o700);
  const other=path.join(root,'other');fs.renameSync(file,other);fs.symlinkSync(other,file);
  assert.equal(fresh(),'blocked');assert.ok(fs.lstatSync(file).isSymbolicLink());
  fs.unlinkSync(file);fs.linkSync(other,file);assert.equal(fresh(),'blocked');
  fs.unlinkSync(file);fs.unlinkSync(other);fs.mkdirSync(file,{mode:0o700});assert.equal(fresh(),'blocked');
  fs.rmdirSync(file);assert.equal(fresh(),'blocked');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('R40 positive clearance fails closed on pending, unexpected, and unsafe directory entries after restart',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-persistent-interlock-r40-'));
 const file=path.join(root,'startup-interlock.json');
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const fresh=()=>{
  const child=spawnSync(process.execPath,['-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:5000});
  assert.equal(child.status,0,child.stderr);return child.stdout;
 };
 try{
  fs.writeFileSync(file,clear,{mode:0o600});fs.chmodSync(file,0o600);
  assert.equal(fresh(),'clear');
  for(const entry of ['migration-intent.json','migration-intent.json.tmp','startup-interlock.json.tmp','recovery-required.json','transaction.json','unknown']){
   const extra=path.join(root,entry);
   fs.writeFileSync(extra,'unverified',{mode:0o600});
   assert.equal(fresh(),'blocked',entry);
   assert.equal(fs.readFileSync(file,'utf8'),clear);
   fs.unlinkSync(extra);
   assert.equal(fresh(),'clear');
  }
  const extra=path.join(root,'migration-intent.json');
  fs.symlinkSync(file,extra);assert.equal(fresh(),'blocked');fs.unlinkSync(extra);
  fs.mkdirSync(extra,{mode:0o700});assert.equal(fresh(),'blocked');fs.rmdirSync(extra);
  fs.writeFileSync(file,hold);assert.equal(fresh(),'blocked');
  fs.writeFileSync(file,clear);assert.equal(fresh(),'clear');
  fs.renameSync(root,root+'-moved');assert.equal(fresh(),'blocked');
  fs.renameSync(root+'-moved',root);assert.equal(fresh(),'clear');
 }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(root+'-moved',{recursive:true,force:true});}
});


// R41 isolated durability candidate, intentionally confined to test-created
// directories. The real proxy/restore units and controller never call this.
// An intent blocks a positive "clear" classification while a new record is
// being published. Deliberate process exits leave evidence for restart review.
function publishPersistentInterlockFixture(root,next,exitAfter,onPhase=()=>{},sync=(fd)=>require('node:fs').fsyncSync(fd)){
 const fs=require('node:fs'),path=require('node:path');
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const dir=fs.lstatSync(root),file=path.join(root,'startup-interlock.json');
 const current=fs.lstatSync(file);
 if((next!=='clear'&&next!=='hold')||!dir.isDirectory()||
    dir.uid!==process.getuid()||(dir.mode&0o7777)!==0o700||fs.realpathSync(root)!==root||
    !current.isFile()||current.uid!==process.getuid()||current.nlink!==1||
    (current.mode&0o7777)!==0o600||
    fs.readdirSync(root).join('\n')!=='startup-interlock.json'||
    fs.readFileSync(file,'utf8')!==(next==='hold'?clear:hold))throw Error('fixture_unsafe_precondition');
 const marker=path.join(root,'migration-intent.json'),temporary=file+'.tmp';
 const stop=point=>{onPhase(point);if(exitAfter===point)process.exit(73);};
 const flags=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW;
 stop('before-intent');
 const intent=fs.openSync(marker,flags,0o600);
 try{fs.writeFileSync(intent,'{"version":1,"state":"pending"}\n');sync(intent,'intent-file');}
 finally{fs.closeSync(intent);}
 stop('intent-file-synced');
 const directory=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
 try{
  sync(directory,'intent-directory');stop('intent-directory-synced');
  const tmp=fs.openSync(temporary,flags,0o600);
  try{fs.writeFileSync(tmp,next==='hold'?hold:clear);sync(tmp,'temporary-file');}
  finally{fs.closeSync(tmp);}
  stop('temporary-file-synced');
  fs.renameSync(temporary,file);stop('record-renamed');
  sync(directory,'record-directory');stop('record-directory-synced');
  // R42/R44 cover both sides of final directory fsync; a visible clear
  // record alone is still not a durable admission permit.
  fs.unlinkSync(marker);stop('intent-removed');sync(directory,'intent-removal-directory');stop('intent-removal-synced');
 }finally{fs.closeSync(directory);}
}

test('R41 isolated hold/clear publication blocks fresh starts after interrupted durable stages',()=>{
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const phases=['intent-file-synced','intent-directory-synced','temporary-file-synced','record-renamed','record-directory-synced'];
 for(const next of ['hold','clear'])for(const phase of phases){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r41-crash-'));
  const file=path.join(root,'startup-interlock.json');
  const script='const publish='+publishPersistentInterlockFixture.toString()+';publish(process.argv[1],process.argv[2],process.argv[3]);';
  const fresh=()=>spawnSync(process.execPath,['-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:5000});
  try{
   fs.writeFileSync(file,next==='hold'?clear:hold,{mode:0o600});
   assert.equal(fresh().stdout,next==='hold'?'clear':'blocked');
   const interrupted=spawnSync(process.execPath,['-e',script,root,next,phase],{encoding:'utf8',timeout:5000});
   assert.equal(interrupted.status,73,interrupted.stderr);
   const result=fresh();assert.equal(result.status,0,result.stderr);
   assert.equal(result.stdout,'blocked',next+':'+phase);
   assert.ok(fs.lstatSync(path.join(root,'migration-intent.json')).isFile());
   // A retry must preserve the original evidence, not erase unknown state.
   assert.throws(()=>publishPersistentInterlockFixture(root,next),/fixture_unsafe_precondition/);
   assert.equal(fresh().stdout,'blocked');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
 }
});

test('R41 isolated publication requires an exact safe predecessor and only clears after marker removal',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r41-success-'));
 const file=path.join(root,'startup-interlock.json');
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const fresh=()=>spawnSync(process.execPath,['-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:5000}).stdout;
 try{
  fs.writeFileSync(file,clear,{mode:0o600});assert.equal(fresh(),'clear');
  assert.throws(()=>publishPersistentInterlockFixture(root,'clear'),/fixture_unsafe_precondition/);
  publishPersistentInterlockFixture(root,'hold');assert.equal(fresh(),'blocked');
  assert.deepEqual(fs.readdirSync(root),['startup-interlock.json']);
  publishPersistentInterlockFixture(root,'clear');assert.equal(fresh(),'clear');
  assert.deepEqual(fs.readdirSync(root),['startup-interlock.json']);
  fs.writeFileSync(file,'{"version":2,"state":"hold"}\n');
  assert.throws(()=>publishPersistentInterlockFixture(root,'clear'),/fixture_unsafe_precondition/);
  assert.equal(fresh(),'blocked');
  fs.writeFileSync(file,hold);fs.chmodSync(file,0o644);
  assert.throws(()=>publishPersistentInterlockFixture(root,'clear'),/fixture_unsafe_precondition/);
  assert.equal(fresh(),'blocked');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


// R42: distinguish visible state after unlink from proven durable admission.
// A fresh process is not a power-loss simulator. This regression deliberately
// demonstrates the read-only classifier's limitation, not production clearance.
test('R42 final intent removal exposes clear before directory sync and requires a separate admission gate',()=>{
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 for(const next of ['hold','clear'])for(const phase of ['intent-removed','intent-removal-synced']){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r42-'));
  const file=path.join(root,'startup-interlock.json');
  try{
   fs.writeFileSync(file,next==='hold'?clear:hold,{mode:0o600});
   const script='const publish='+publishPersistentInterlockFixture.toString()+';publish(process.argv[1],process.argv[2],process.argv[3]);';
   const child=spawnSync(process.execPath,['-e',script,root,next,phase],{encoding:'utf8',timeout:5000});
   assert.equal(child.status,73,child.stderr);
   assert.deepEqual(fs.readdirSync(root),['startup-interlock.json']);
   assert.equal(fs.readFileSync(file,'utf8'),next==='hold'?hold:clear);
   const observed=spawnSync(process.execPath,['-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:5000});
   assert.equal(observed.status,0,observed.stderr);
   assert.equal(observed.stdout,next==='clear'?'clear':'blocked',phase);
   // Both checkpoints are observationally indistinguishable to the reader.
   // Never use this observation as authority to start a real service.
  }finally{fs.rmSync(root,{recursive:true,force:true});}
 }
});


// R44: real process contention around the isolated publication fixture.
// The lease is not an admission permit and no production service is started.
function r44PublicationContenders(root,next,phase,lock){
 const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
 const {spawnSync}=require('node:child_process');
 const snapshot=()=>fs.readdirSync(root).sort().map(name=>[name,fs.readFileSync(path.join(root,name),'hex')]);
 const before=snapshot();
 for(const mode of ['shared','exclusive']){
  const contender=spawnSync('/usr/bin/flock',['--'+mode,'--nonblock','--conflict-exit-code','75','--no-fork',lock,process.execPath,'-e',
   'process.stdout.write("entered");'],{encoding:'utf8',timeout:3000});
  assert.ifError(contender.error);assert.equal(contender.signal,null);
  assert.equal(contender.status,75,mode+':'+phase+':'+contender.stderr);
  assert.equal(contender.stdout,'');
 }
 assert.deepEqual(snapshot(),before);
 process.stdout.write('blocked:'+next+':'+phase+'\n');
}

test('R44 exclusive publication lease excludes shared startup and competing writers at every checkpoint',()=>{
 assert.equal(process.platform,'linux','R44 requires the native Linux CI job');
 assert.ok(fs.existsSync('/usr/bin/flock'),'R44 requires real flock');
 const phases=['before-intent','intent-file-synced','intent-directory-synced','temporary-file-synced','record-renamed','record-directory-synced','intent-removed','intent-removal-synced'];
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 for(const next of ['hold','clear'])for(const phase of phases){
  const outer=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r44-'));
  const root=path.join(outer,'state'),lock=path.join(outer,'maintenance.lock');
  try{
   fs.mkdirSync(root,{mode:0o700});fs.writeFileSync(lock,'',{mode:0o600,flag:'wx'});
   fs.writeFileSync(path.join(root,'startup-interlock.json'),next==='hold'?clear:hold,{mode:0o600});
   const inode=fs.statSync(lock);
   const script='const publish='+publishPersistentInterlockFixture.toString()+';const probe='+r44PublicationContenders.toString()+';const [root,next,phase,lock]=process.argv.slice(1);publish(root,next,phase,p=>{if(p===phase)probe(root,next,p,lock);});';
   const writer=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75','--no-fork',lock,process.execPath,'-e',script,root,next,phase,lock],{encoding:'utf8',timeout:15000});
   assert.ifError(writer.error);assert.equal(writer.signal,null);assert.equal(writer.status,73,writer.stderr);
   assert.equal(writer.stdout,'blocked:'+next+':'+phase+'\n');
   assert.equal(fs.statSync(lock).ino,inode.ino);assert.equal(fs.statSync(lock).dev,inode.dev);
   // The crashed writer's volatile lease is released, but the raw state is
   // not proof of recovery or authority to start. Inspect without mutation.
   const before=fs.readdirSync(root).sort().map(name=>[name,fs.readFileSync(path.join(root,name),'hex')]);
   const reader=spawnSync('/usr/bin/flock',['--shared','--nonblock','--conflict-exit-code','75','--no-fork',lock,process.execPath,'-e','const inspect='+inspectPersistentStartupFixture.toString()+';process.stdout.write(inspect(process.argv[1]));',root],{encoding:'utf8',timeout:3000});
   assert.ifError(reader.error);assert.equal(reader.signal,null);assert.equal(reader.status,0,reader.stderr);
   const expected=phase==='before-intent'?(next==='hold'?'clear':'blocked'):
    ['intent-removed','intent-removal-synced'].includes(phase)&&next==='clear'?'clear':'blocked';
   assert.equal(reader.stdout,expected,next+':'+phase);
   const exclusive=spawnSync('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75',lock,'/usr/bin/true'],{timeout:3000});
   assert.ifError(exclusive.error);assert.equal(exclusive.status,0);
   assert.deepEqual(fs.readdirSync(root).sort().map(name=>[name,fs.readFileSync(path.join(root,name),'hex')]),before);
  }finally{fs.rmSync(outer,{recursive:true,force:true});}
 }
});


// R45 CI-only evidence classifier. A positive result is consistency, never
// authorization to start a service. Trust inputs are independent test doubles.
function r45EvidenceConsistency(root,trust,live){
 const hash=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
 const bytes=value=>JSON.stringify(value)+'\n';
 const names=['approval.json','completion.json','journal.json','startup-interlock.json'];
 try{
  const {operation,host,sourceDigest,targetDigest,approvalId,issued,expires,completed,now,boundOperation,revoked}=trust;
  if(![operation,host,approvalId].every(v=>typeof v==='string'&&/^[a-z0-9-]{1,64}$/.test(v))||
     ![sourceDigest,targetDigest].every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))||sourceDigest===targetDigest||
     ![issued,expires,completed,now].every(Number.isSafeInteger)||issued<0||issued>completed||completed>now||now>=expires||
     boundOperation!==operation||revoked!==false||live.host!==host||live.tableDigest!==targetDigest||live.identityVerified!==true||live.routeVerified!==true)return 'blocked';
  const dir=fs.lstatSync(root);
  if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o7777)!==0o700||fs.realpathSync(root)!==root||
     JSON.stringify(fs.readdirSync(root).sort())!==JSON.stringify(names))return 'blocked';
  const approval=bytes({version:1,operation,host,approvalId,sourceVersion:1,targetVersion:2,sourceDigest,targetDigest,issued,expires});
  const journal=bytes({version:2,state:'active',operation,host,tableDigest:targetDigest});
  const expected={
   'approval.json':approval,
   'journal.json':journal,
   'completion.json':bytes({version:1,operation,host,approvalDigest:hash(approval),journalDigest:hash(journal),tableDigest:targetDigest,completed}),
   'startup-interlock.json':bytes({version:1,state:'clear',operation,host})
  };
  const signatures=[];
  const signature=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs];
  for(const name of names){
   const file=path.join(root,name),before=fs.lstatSync(file);
   if(!before.isFile()||before.uid!==process.getuid()||(before.mode&0o7777)!==0o600||before.nlink!==1||before.size<2||before.size>2048)return 'blocked';
   const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   try{
    if(JSON.stringify(signature(fs.fstatSync(fd)))!==JSON.stringify(signature(before)))return 'blocked';
    const buf=Buffer.alloc(2049);let count=0;
    while(count<buf.length){const n=fs.readSync(fd,buf,count,buf.length-count,null);if(n===0)break;count+=n;}
    if(count!==before.size||!buf.subarray(0,count).equals(Buffer.from(expected[name]))||
       JSON.stringify(signature(fs.fstatSync(fd)))!==JSON.stringify(signature(before)))return 'blocked';
    signatures.push([file,signature(before)]);
   }finally{fs.closeSync(fd);}
  }
  if(JSON.stringify(signature(fs.lstatSync(root)))!==JSON.stringify(signature(dir))||
     JSON.stringify(fs.readdirSync(root).sort())!==JSON.stringify(names)||
     signatures.some(([file,sig])=>JSON.stringify(signature(fs.lstatSync(file)))!==JSON.stringify(sig)))return 'blocked';
  return 'consistent-only';
 }catch{return 'blocked';}
}
function r45Fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-evidence-r45-'));
 const sourceDigest='a'.repeat(64),targetDigest='b'.repeat(64);
 const trust={operation:'op-1',host:'host-1',approvalId:'approval-1',sourceDigest,targetDigest,issued:100,expires:200,completed:120,now:130,boundOperation:'op-1',revoked:false};
 const live={host:'host-1',tableDigest:targetDigest,identityVerified:true,routeVerified:true};
 const approval={version:1,operation:'op-1',host:'host-1',approvalId:'approval-1',sourceVersion:1,targetVersion:2,sourceDigest,targetDigest,issued:100,expires:200};
 const journal={version:2,state:'active',operation:'op-1',host:'host-1',tableDigest:targetDigest};
 const digest=v=>require('node:crypto').createHash('sha256').update(JSON.stringify(v)+'\n').digest('hex');
 const records={'approval.json':approval,'journal.json':journal,'completion.json':{version:1,operation:'op-1',host:'host-1',approvalDigest:digest(approval),journalDigest:digest(journal),tableDigest:targetDigest,completed:120},'startup-interlock.json':{version:1,state:'clear',operation:'op-1',host:'host-1'}};
 const write=(name,value)=>fs.writeFileSync(path.join(root,name),JSON.stringify(value)+'\n',{mode:0o600});
 for(const [name,value] of Object.entries(records))write(name,value);
 const snapshot=()=>fs.readdirSync(root).sort().map(name=>{const file=path.join(root,name),s=fs.lstatSync(file);return [name,s.mode,s.ino,s.nlink,s.isSymbolicLink()?fs.readlinkSync(file):s.isFile()?fs.readFileSync(file,'hex'):null];});
 return {root,trust,live,records,write,snapshot};
}
test('R45 independently bound evidence is consistent only, never startup authority',()=>{
 const f=r45Fixture();try{const before=f.snapshot();assert.equal(r45EvidenceConsistency(f.root,f.trust,f.live),'consistent-only');assert.deepEqual(f.snapshot(),before);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('R45 refuses missing, unsafe, stale, replayed and conflicting evidence without mutation',()=>{
 const cases=[];
 for(const name of ['approval.json','completion.json','journal.json','startup-interlock.json'])cases.push(['missing '+name,f=>fs.unlinkSync(path.join(f.root,name))]);
 for(const name of ['migration-intent.json','recovery-required.json','completion.json.tmp','unknown'])cases.push(['extra '+name,f=>f.write(name,{})]);
 for(const [name,key,value] of [['approval.json','operation','op-2'],['approval.json','host','host-2'],['approval.json','approvalId','approval-2'],['approval.json','sourceVersion',2],['approval.json','sourceDigest','c'.repeat(64)],['approval.json','targetDigest','c'.repeat(64)],['approval.json','expires',999],['journal.json','state','recovery_required'],['journal.json','version',1],['journal.json','operation','op-2'],['journal.json','tableDigest','c'.repeat(64)],['completion.json','operation','op-2'],['completion.json','host','host-2'],['completion.json','approvalDigest','c'.repeat(64)],['completion.json','journalDigest','c'.repeat(64)],['completion.json','tableDigest','c'.repeat(64)],['completion.json','completed',999],['startup-interlock.json','state','hold'],['startup-interlock.json','operation','op-2'],['startup-interlock.json','extra',true]])cases.push([name+':'+key,f=>f.write(name,{...f.records[name],[key]:value})]);
 for(const [key,value] of [['now',200],['now',119],['completed',99],['boundOperation','op-2'],['revoked',true],['host','host-2'],['operation','op-2']])cases.push(['trust '+key,f=>{f.trust[key]=value;}]);
 for(const [key,value] of [['host','host-2'],['tableDigest',null],['tableDigest','c'.repeat(64)],['identityVerified',false],['routeVerified',false]])cases.push(['live '+key,f=>{f.live[key]=value;}]);
 cases.push(['duplicate key',f=>fs.writeFileSync(path.join(f.root,'journal.json'),JSON.stringify(f.records['journal.json']).replace('"version":2','"version":2,"version":2')+'\n')],['oversized',f=>fs.writeFileSync(path.join(f.root,'journal.json'),'x'.repeat(2049))],['unsafe mode',f=>fs.chmodSync(path.join(f.root,'approval.json'),0o644)],['unsafe directory mode',f=>fs.chmodSync(f.root,0o755)],['symlink',f=>{fs.unlinkSync(path.join(f.root,'completion.json'));fs.symlinkSync('journal.json',path.join(f.root,'completion.json'));}],['hardlink',f=>{fs.unlinkSync(path.join(f.root,'completion.json'));fs.linkSync(path.join(f.root,'journal.json'),path.join(f.root,'completion.json'));}],['directory',f=>{fs.unlinkSync(path.join(f.root,'completion.json'));fs.mkdirSync(path.join(f.root,'completion.json'));}]);
 assert.equal(cases.length,47);
 for(const [name,mutate] of cases){const f=r45Fixture();try{mutate(f);const before=f.snapshot();assert.equal(r45EvidenceConsistency(f.root,f.trust,f.live),'blocked',name);assert.deepEqual(f.snapshot(),before,name);}finally{fs.rmSync(f.root,{recursive:true,force:true});}}
});


// R46: injected syscall failures, not actual media faults or power-loss tests.
test('R46 publication stops on every injected fsync failure and preserves visible evidence',()=>{
 const points=['intent-file','intent-directory','temporary-file','record-directory','intent-removal-directory'];
 const clear='{"version":1,"state":"clear"}\n',hold='{"version":1,"state":"hold"}\n';
 const record='startup-interlock.json',intent='migration-intent.json',temp=record+'.tmp';
 for(const next of ['hold','clear'])for(const code of ['EIO','ENOSPC'])for(const [index,point] of points.entries()){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r46-'));
  const original=next==='hold'?clear:hold,target=next==='hold'?hold:clear;
  const label=next+':'+code+':'+point,calls=[],phases=[];
  const failure=Object.assign(new Error('injected fsync failure'),{code});
  const snapshot=()=>fs.readdirSync(root).sort().map(name=>{const file=path.join(root,name),s=fs.lstatSync(file);return [name,s.ino,s.mode,s.nlink,fs.readFileSync(file,'hex')];});
  try{
   fs.writeFileSync(path.join(root,record),original,{mode:0o600});
   assert.throws(()=>publishPersistentInterlockFixture(root,next,undefined,p=>phases.push(p),(fd,stage)=>{
    calls.push(stage);
    assert.equal(fs.fstatSync(fd).isDirectory(),stage.endsWith('directory'),label);
    if(stage===point)throw failure;
    fs.fsyncSync(fd);
   }),e=>e===failure,label);
   assert.deepEqual(calls,points.slice(0,index+1),label);
   assert.ok(!phases.includes('intent-removal-synced'),label);
   const expected=index===4?[record]:index===2?[intent,record,temp]:[intent,record];
   assert.deepEqual(fs.readdirSync(root).sort(),expected.sort(),label);
   assert.equal(fs.readFileSync(path.join(root,record),'utf8'),index<3?original:target,label);
   if(index<4)assert.equal(fs.readFileSync(path.join(root,intent),'utf8'),'{"version":1,"state":"pending"}\n',label);
   if(index===2)assert.equal(fs.readFileSync(path.join(root,temp),'utf8'),target,label);
   const before=snapshot();
   assert.equal(inspectPersistentStartupFixture(root),index===4&&next==='clear'?'clear':'blocked',label);
   // A same-direction blind retry is rejected; no marker is repaired or erased.
   assert.throws(()=>publishPersistentInterlockFixture(root,next),/fixture_unsafe_precondition/,label);
   assert.deepEqual(snapshot(),before,label);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
 }
});
test('R46 normal publication synchronizes all five stages in order',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-interlock-r46-control-'));
 const calls=[],points=['intent-file','intent-directory','temporary-file','record-directory','intent-removal-directory'];
 try{
  fs.writeFileSync(path.join(root,'startup-interlock.json'),'{"version":1,"state":"clear"}\n',{mode:0o600});
  for(const next of ['hold','clear']){
   calls.length=0;
   publishPersistentInterlockFixture(root,next,undefined,()=>{},(fd,stage)=>{calls.push(stage);fs.fsyncSync(fd);});
   assert.deepEqual(calls,points);
   assert.equal(inspectPersistentStartupFixture(root),next==='clear'?'clear':'blocked');
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});


// R47: shared admission is read-only and must start from fresh evidence
// after any exclusive maintenance lease has ended. Pass the SAME open file
// description to a representative service process, without lock conversion.
// This is not the installed systemd service or a production admission gate.
function r47Probe(lock,mode,expected){
 const result=spawnSync('/usr/bin/flock',['--'+mode,'--nonblock','--conflict-exit-code','75',lock,'/usr/bin/true'],{encoding:'utf8',timeout:3000});
 assert.ifError(result.error);assert.equal(result.signal,null);assert.equal(result.status,expected,result.stderr);
}
function r47Acquire(fd){
 const result=spawnSync('/usr/bin/flock',['--shared','--nonblock','--conflict-exit-code','75','3'],{stdio:['ignore','pipe','pipe',fd],timeout:3000});
 assert.ifError(result.error);assert.equal(result.signal,null);assert.equal(result.status,0,result.stderr?.toString());
}
function r47Ready(child){
 return new Promise((resolve,reject)=>{
  let output='';
  const timer=setTimeout(()=>finish(Error('handoff_readiness_timeout')),5000);
  function finish(error){
   clearTimeout(timer);child.stdout.off('data',data);child.off('exit',exit);child.off('error',fail);
   if(error)reject(error);else resolve();
  }
  function data(chunk){
   output+=chunk.toString('utf8');
   if(output==='ready\n')finish();
   else if(!'ready\n'.startsWith(output))finish(Error('handoff_invalid_readiness'));
  }
  function exit(code,signal){finish(Error('handoff_exit:'+code+':'+signal));}
  function fail(error){finish(error);}
  child.stdout.on('data',data);child.once('exit',exit);child.once('error',fail);
 });
}
test('R47 shared admission descriptor handoff excludes writers through child lifetime and exit',async()=>{
 assert.equal(process.platform,'linux');assert.ok(fs.existsSync('/usr/bin/flock'));
 for(const termination of ['normal','SIGKILL']){
  const outer=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-handoff-r47-'));
  const lock=path.join(outer,'maintenance.lock'),evidence=r45Fixture();
  let fd,child,closed;
  try{
   fs.writeFileSync(lock,'',{mode:0o600,flag:'wx'});
   fd=fs.openSync(lock,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   const identity=fs.fstatSync(fd);r47Acquire(fd);
   r47Probe(lock,'exclusive',75);
   // Fresh consistency check while holding shared admission lease.
   assert.equal(r45EvidenceConsistency(evidence.root,evidence.trust,evidence.live),'consistent-only');
   const script='const fs=require("node:fs"),assert=require("node:assert/strict");const s=fs.fstatSync(3);assert.equal(String(s.dev),process.argv[1]);assert.equal(String(s.ino),process.argv[2]);process.stdout.write("ready\\n");process.stdin.resume();process.stdin.once("end",()=>process.exit(0));';
   child=spawn(process.execPath,['-e',script,String(identity.dev),String(identity.ino)],{stdio:['pipe','pipe','ignore',fd]});
   closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
   await r47Ready(child);
   r47Probe(lock,'exclusive',75);
   // Close only the parent's descriptor. Never LOCK_UN the inherited OFD.
   fs.closeSync(fd);fd=undefined;
   assert.equal(fs.statSync(lock).ino,identity.ino);
   r47Probe(lock,'exclusive',75);r47Probe(lock,'shared',0);
   if(termination==='normal')child.stdin.end();else child.kill(termination);
   const outcome=await closed;
   assert.deepEqual(outcome,termination==='normal'?{code:0,signal:null}:{code:null,signal:'SIGKILL'});
   r47Probe(lock,'exclusive',0);
  }finally{
   if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}
   if(fd!==undefined)fs.closeSync(fd);
   fs.rmSync(outer,{recursive:true,force:true});fs.rmSync(evidence.root,{recursive:true,force:true});
  }
 }
});
test('R47 failed child readiness retains parent lease and rejects stale evidence',()=>{
 assert.equal(process.platform,'linux');assert.ok(fs.existsSync('/usr/bin/flock'));
 const outer=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-handoff-r47-failure-'));
 const lock=path.join(outer,'maintenance.lock'),evidence=r45Fixture();let fd;
 try{
  fs.writeFileSync(lock,'',{mode:0o600,flag:'wx'});
  fd=fs.openSync(lock,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);r47Acquire(fd);
  assert.equal(r45EvidenceConsistency(evidence.root,evidence.trust,evidence.live),'consistent-only');
  const failed=spawnSync(process.execPath,['-e','process.exit(73)'],{stdio:['ignore','pipe','pipe',fd],timeout:3000});
  assert.ifError(failed.error);assert.equal(failed.status,73);assert.equal(failed.stdout.length,0);
  r47Probe(lock,'exclusive',75);
  // A new attempt must evaluate fresh evidence, not reuse the earlier result.
  evidence.live.tableDigest='c'.repeat(64);
  const before=evidence.snapshot();
  assert.equal(r45EvidenceConsistency(evidence.root,evidence.trust,evidence.live),'blocked');
  assert.deepEqual(evidence.snapshot(),before);
  r47Probe(lock,'exclusive',75);
  fs.closeSync(fd);fd=undefined;r47Probe(lock,'exclusive',0);
 }finally{
  if(fd!==undefined)fs.closeSync(fd);
  fs.rmSync(outer,{recursive:true,force:true});fs.rmSync(evidence.root,{recursive:true,force:true});
 }
});

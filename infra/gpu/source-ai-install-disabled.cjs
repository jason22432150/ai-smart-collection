'use strict';
// First installation only. No service activation or firewall changes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {capture}=require('./source-ai-verify-bundle.cjs');
const {inspect,command,exists}=require('./source-ai-host-preflight.cjs');
const {assertTrustedRuntime}=require('./source-ai-root-snapshot.cjs');
const fail=()=>Error('gpu_install_rejected');
const fixed={program:'/opt/source-ai-gpu',config:'/etc/source-ai-gpu',firewallRestoreUnit:'/etc/systemd/system/source-ai-gpu-firewall-restore.service',unit:'/etc/systemd/system/source-ai-gpu-proxy.service'};
function protectedAncestors(p){
 if(!path.isAbsolute(p)||path.resolve(p)!==p||fs.realpathSync(p)!==p)throw fail();
 for(let d=p;;d=path.dirname(d)){
  const s=fs.lstatSync(d);
  if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)throw fail();
  if(d==='/')break;
 }
}
// Keep the verified bytes in memory. Never re-read bundle paths during publication.
function publish({assets,uid,gid,dest,owner=0,ownerGroup=0,io=fs}){
 const created=[];
 const dir=(p,mode,u,g)=>{
  io.mkdirSync(p,{mode:0o700});created.push([p,true]);
  io.chownSync(p,u,g);io.chmodSync(p,mode);
 };
 const file=(p,b,mode,u,g)=>{
  const fd=io.openSync(p,io.constants.O_WRONLY|io.constants.O_CREAT|io.constants.O_EXCL|io.constants.O_NOFOLLOW,0o600);
  created.push([p,false]);
  try{io.writeFileSync(fd,b);io.fchownSync(fd,u,g);io.fchmodSync(fd,mode);io.fsyncSync(fd);}
  finally{io.closeSync(fd);}
 };
 try{
  dir(dest.program,0o755,owner,ownerGroup);
  dir(dest.config,0o750,owner,gid);
  dir(path.join(dest.config,'tls'),0o750,owner,gid);
  file(path.join(dest.program,'source-ai-reverse-proxy.cjs'),assets['source-ai-reverse-proxy.cjs'],0o644,owner,ownerGroup);
  for(const n of ['source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs'])file(path.join(dest.program,n),assets[n],0o644,owner,ownerGroup);
  file(path.join(dest.config,'proxy.env'),assets['proxy.env'],0o600,owner,ownerGroup);
  for(const n of ['ca.crt','server.crt'])file(path.join(dest.config,'tls',n),assets['tls/'+n],0o640,owner,gid);
  file(path.join(dest.config,'tls','server.key'),assets['tls/server.key'],0o600,uid,gid);
  // Publish units last. No daemon-reload, start or enable.
  file(dest.firewallRestoreUnit,assets['source-ai-gpu-firewall-restore.service'],0o644,owner,ownerGroup);
  file(dest.unit,assets['source-ai-gpu-proxy.service'],0o644,owner,ownerGroup);
 }catch{
  let incomplete=false;
  for(const [p,isDir] of created.reverse())try{if(isDir)io.rmdirSync(p);else io.unlinkSync(p);}catch{incomplete=true;}
  throw Error(incomplete?'gpu_install_rollback_incomplete':'gpu_install_publication_failed');
 }
 return {installed:true,activated:false,daemonReloaded:false};
}
function account(){
 const user=command('/usr/bin/getent',['passwd','source-ai-gpu']),group=command('/usr/bin/getent',['group','source-ai-gpu']);
 if(user.status!==0||group.status!==0)throw fail();
 const u=user.stdout.trim().split(':'),g=group.stdout.trim().split(':');
 if(u.length!==7||g.length!==4||u[0]!=='source-ai-gpu'||g[0]!==u[0]||u[5]!=='/nonexistent'||u[6]!=='/usr/sbin/nologin'||g[3]!==''||!/^\d+$/.test(u[2])||!/^\d+$/.test(u[3])||u[3]!==g[2]||Number(u[2])<1||Number(u[3])<1)throw fail();
 return {uid:Number(u[2]),gid:Number(u[3])};
}
function install(snapshot,approvedHash){
 if(process.platform!=='linux'||process.getuid?.()!==0||!/^[0-9a-f]{64}$/.test(approvedHash))throw fail();
 assertTrustedRuntime(0);
 protectedAncestors(__dirname);
 protectedAncestors(snapshot);
 protectedAncestors(path.join(snapshot,'tls'));
 for(const p of Object.values(fixed))protectedAncestors(path.dirname(p));
 const {assets,env,manifestHash}=capture(snapshot);
 if(manifestHash!==approvedHash)throw fail();
 const report=inspect({address:env.SOURCE_AI_GPU_BIND_ADDRESS,tlsPort:env.SOURCE_AI_GPU_TLS_PORT,upstreamPort:env.SOURCE_AI_GPU_UPSTREAM_PORT},{platform:process.platform,command,exists,interfaces:os.networkInterfaces});
 if(!report.ready)throw fail();
 const r=command('/usr/sbin/useradd',['--system','--user-group','--no-create-home','--home-dir','/nonexistent','--shell','/usr/sbin/nologin','source-ai-gpu']);
 if(r.status!==0)throw Error('gpu_install_account_state_requires_review');
 // Never automatically delete identities: an ambiguous account creation or later
 // failure requires operator review rather than deleting an account in use.
 try{return publish({assets,...account(),dest:fixed});}
 catch(e){throw Error(e.message==='gpu_install_rollback_incomplete'?'gpu_install_rollback_incomplete_account_retained':'gpu_install_account_retained');}
}
if(require.main===module){
 try{
  process.umask(0o077);
  const a=process.argv.slice(2);
  if(a.length!==3||a[0]!=='--install-disabled')throw fail();
  console.log(JSON.stringify(install(a[1],a[2])));
 }catch(e){
  const allowed=['gpu_install_account_state_requires_review','gpu_install_rollback_incomplete_account_retained','gpu_install_account_retained'];
  console.error(allowed.includes(e.message)?e.message:'gpu_install_rejected');process.exitCode=1;
 }
}
module.exports={publish};

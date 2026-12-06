'use strict';
// Root-owned handoff from an unprivileged staging bundle to an immutable snapshot.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {capture}=require('./source-ai-verify-bundle.cjs');
const fail=()=>Error('gpu_root_snapshot_rejected');
const stages=['trusted_runtime','source_ancestry','source_permissions','target_ancestry','target_permissions','destination','source_capture','manifest_approval','publication'];
function checkpoint(stage,fn){try{return fn();}catch{const e=fail();e.stage=stage;throw e;}}
const trusted=['source-ai-root-snapshot.cjs','source-ai-verify-bundle.cjs','source-ai-host-preflight.cjs','source-ai-reverse-proxy.cjs','source-ai-install-disabled.cjs','source-ai-gpu-proxy.service','source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs','source-ai-gpu-firewall-restore.service'];
const sha=b=>createHash('sha256').update(b).digest('hex');
function ancestors(p,owner,{allowSourceOwner=false}={}){
 if(typeof p!=='string'||!path.isAbsolute(p)||path.resolve(p)!==p||fs.realpathSync(p)!==p)throw fail();
 for(let d=p;;d=path.dirname(d)){
  const s=fs.lstatSync(d),mode=s.mode&0o7777;
  if(!s.isDirectory()||s.isSymbolicLink())throw fail();
  const stickyRoot=s.uid===0&&(mode&0o1000)!==0;
  if(s.uid!==owner&&s.uid!==0&&!(allowSourceOwner&&s.uid===owner))throw fail();
  if((mode&0o022)!==0&&!stickyRoot)throw fail();
  if(d==='/')break;
 }
}
function assertTrustedRuntime(rootUid=process.getuid()){
 ancestors(__dirname,rootUid);
 for(const name of trusted){
  const p=path.join(__dirname,name);
  if(fs.realpathSync(p)!==p)throw fail();
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const s=fs.fstatSync(fd);
   if(!s.isFile()||s.nlink!==1||s.uid!==rootUid||(s.mode&0o022)!==0||s.size<1||s.size>262144)throw fail();
  }finally{fs.closeSync(fd);}
 }
 return true;
}
function writeNew(dir,name,b,owner,group){
 const fd=fs.openSync(path.join(dir,name),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,b);fs.fchownSync(fd,owner,group);fs.fchmodSync(fd,0o600);fs.fsyncSync(fd);}
 finally{fs.closeSync(fd);}
}
function createSnapshot({source,sourceUid,targetParent,snapshotName,approvedManifestHash,rootUid=process.getuid(),rootGid=process.getgid()}){
 if(!Number.isSafeInteger(sourceUid)||sourceUid<=0||!Number.isSafeInteger(rootUid)||rootUid<0||!Number.isSafeInteger(rootGid)||rootGid<0||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(snapshotName)||!/^[0-9a-f]{64}$/.test(approvedManifestHash))throw fail();
 checkpoint('trusted_runtime',()=>assertTrustedRuntime(rootUid));
 checkpoint('source_ancestry',()=>ancestors(source,sourceUid,{allowSourceOwner:true}));
 checkpoint('source_permissions',()=>{
  const ss=fs.lstatSync(source);
  if(ss.uid!==sourceUid||(ss.mode&0o777)!==0o700)throw fail();
 });
 checkpoint('target_ancestry',()=>ancestors(targetParent,rootUid));
 checkpoint('target_permissions',()=>{
  const ps=fs.lstatSync(targetParent);
  if(ps.uid!==rootUid||(ps.mode&0o777)!==0o700)throw fail();
 });
 const target=path.join(targetParent,snapshotName);
 checkpoint('destination',()=>{try{fs.lstatSync(target);throw fail();}catch(e){if(e.code!=='ENOENT')throw e;}});
 const captured=checkpoint('source_capture',()=>capture(source,{uid:sourceUid}));
 checkpoint('manifest_approval',()=>{if(captured.manifestHash!==approvedManifestHash)throw fail();});
 const assets=captured.assets;
 const files={
  'source-ai-reverse-proxy.cjs':assets['source-ai-reverse-proxy.cjs'],
  'source-ai-gpu-proxy.service':assets['source-ai-gpu-proxy.service'],
  'source-ai-firewall-transaction.cjs':assets['source-ai-firewall-transaction.cjs'],
  'source-ai-firewall-policy.cjs':assets['source-ai-firewall-policy.cjs'],
  'source-ai-firewall-audit.cjs':assets['source-ai-firewall-audit.cjs'],
  'source-ai-gpu-firewall-restore.service':assets['source-ai-gpu-firewall-restore.service'],
  'proxy.env':assets['proxy.env'],
  'manifest.json':captured.manifestBytes,
  'tls/ca.crt':assets['tls/ca.crt'],
  'tls/server.crt':assets['tls/server.crt'],
  'tls/server.key':assets['tls/server.key']
 };
 checkpoint('destination',()=>fs.mkdirSync(target,{mode:0o700}));
 try{
  fs.chownSync(target,rootUid,rootGid);fs.chmodSync(target,0o700);
  fs.mkdirSync(path.join(target,'tls'),{mode:0o700});
  fs.chownSync(path.join(target,'tls'),rootUid,rootGid);fs.chmodSync(path.join(target,'tls'),0o700);
  for(const [name,b] of Object.entries(files)){
   const parentDir=name.startsWith('tls/')?path.join(target,'tls'):target;
   writeNew(parentDir,name.startsWith('tls/')?name.slice(4):name,b,rootUid,rootGid);
  }
  const fd=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const checked=capture(target,{uid:rootUid});
  if(checked.manifestHash!==approvedManifestHash)throw fail();
  return {captured:true,activated:false,files:10,manifestSha256:checked.manifestHash,snapshot:target};
 }catch(e){
  try{fs.rmSync(target,{recursive:true,force:true});}catch{}
  const rejected=fail();rejected.stage='publication';throw rejected;
 }
}
if(require.main===module){
 try{
  const a=process.argv.slice(2);
  if(process.platform!=='linux'||process.getuid?.()!==0||a.length!==6||a[0]!=='--capture')throw fail();
  const result=createSnapshot({source:a[1],sourceUid:Number(a[2]),targetParent:a[3],snapshotName:a[4],approvedManifestHash:a[5],rootUid:0,rootGid:0});
  console.log(JSON.stringify(result));
 }catch(e){console.error('gpu_root_snapshot_rejected'+(stages.includes(e.stage)?':'+e.stage:''));process.exitCode=1;}
}
module.exports={createSnapshot,assertTrustedRuntime};

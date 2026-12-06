'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {publish}=require('../infra/gpu/source-ai-install-disabled.cjs');
const names=['source-ai-reverse-proxy.cjs','source-ai-gpu-proxy.service','source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs','source-ai-gpu-firewall-restore.service','proxy.env','tls/ca.crt','tls/server.crt','tls/server.key'];
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-publish-'));
 const dest={program:path.join(root,'program'),config:path.join(root,'config'),firewallRestoreUnit:path.join(root,'firewall-restore.service'),unit:path.join(root,'proxy.service')};
 const uid=process.getuid(),gid=process.getgid();
 return {root,dest,args:{dest,uid,gid,owner:uid,ownerGroup:gid,assets:Object.fromEntries(names.map(n=>[n,Buffer.from(n)]))}};
}
test('publication uses captured bytes and installs disabled with exact permissions',()=>{
 const f=fixture();
 try{
  assert.deepEqual(publish(f.args),{installed:true,activated:false,daemonReloaded:false});
  assert.equal(fs.statSync(f.dest.program).mode&0o777,0o755);
  assert.equal(fs.statSync(f.dest.config).mode&0o777,0o750);
  assert.equal(fs.statSync(path.join(f.dest.config,'tls/server.key')).mode&0o777,0o600);
  assert.equal(fs.statSync(path.join(f.dest.config,'tls/ca.crt')).mode&0o777,0o640);
  assert.equal(fs.readFileSync(f.dest.unit,'utf8'),'source-ai-gpu-proxy.service');
  assert.equal(fs.readFileSync(f.dest.firewallRestoreUnit,'utf8'),'source-ai-gpu-firewall-restore.service');
  for(const n of ['source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs'])assert.equal(fs.readFileSync(path.join(f.dest.program,n),'utf8'),n);
  assert.throws(()=>publish(f.args),/gpu_install_publication_failed/);
  assert.equal(fs.readFileSync(f.dest.unit,'utf8'),'source-ai-gpu-proxy.service');
  assert.equal(fs.readFileSync(f.dest.firewallRestoreUnit,'utf8'),'source-ai-gpu-firewall-restore.service');
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('exclusive publication preserves conflicts and rolls back only new files',()=>{
 const f=fixture();
 try{
  fs.writeFileSync(f.dest.firewallRestoreUnit,'existing');
  assert.throws(()=>publish(f.args),/gpu_install_publication_failed/);
  assert.equal(fs.readFileSync(f.dest.firewallRestoreUnit,'utf8'),'existing');
  assert.equal(fs.existsSync(f.dest.program),false);assert.equal(fs.existsSync(f.dest.config),false);
  fs.unlinkSync(f.dest.firewallRestoreUnit);
  const io={...fs,fsyncSync:()=>{throw Error('injected');}};
  assert.throws(()=>publish({...f.args,io}),/gpu_install_publication_failed/);
  assert.deepEqual(fs.readdirSync(f.root),[]);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

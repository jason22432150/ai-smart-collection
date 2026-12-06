'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {stage}=require('../infra/gpu/source-ai-install-bundle.cjs');
const {createSnapshot,assertTrustedRuntime}=require('../infra/gpu/source-ai-root-snapshot.cjs');
const {verify}=require('../infra/gpu/source-ai-verify-bundle.cjs');
test('root snapshot handoff pins reviewed manifest and produces root-owned immutable layout',()=>{
 assert.notEqual(process.getuid(),0,'run as unprivileged CI user');
 assert.equal(assertTrustedRuntime(process.getuid()),true);
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-snapshot-'));
 try{
  const p=n=>path.join(d,n),pki=path.resolve(__dirname,'../infra/gpu/source-ai-pki.cjs');
  const run=(...a)=>execFileSync(process.execPath,[pki,...a],{stdio:'ignore'});
  run('init-ca',p('ca'),'365');run('issue',p('ca'),p('cert'),'server','gpu.internal','30');
  fs.writeFileSync(p('config'),['SOURCE_AI_GPU_BIND_ADDRESS=192.168.10.10','SOURCE_AI_GPU_TLS_PORT=18443','SOURCE_AI_GPU_UPSTREAM_PORT=8080','SOURCE_AI_GPU_MODEL=ci-model','SOURCE_AI_GPU_CLIENT_SHA256='+'a'.repeat(64)].join('\n')+'\n',{mode:0o600});
  const staged=stage({config:p('config'),certDir:p('cert'),target:p('bundle')});
  const parent=p('root-snapshots');fs.mkdirSync(parent,{mode:0o700});
  const result=createSnapshot({source:p('bundle'),sourceUid:process.getuid(),targetParent:parent,snapshotName:'approved-gpu-001',approvedManifestHash:staged.manifestSha256,rootUid:process.getuid(),rootGid:process.getgid()});
  assert.equal(result.captured,true);assert.equal(result.activated,false);assert.equal(result.files,10);
  assert.deepEqual(verify(result.snapshot),{verified:true,activated:false,files:10});
  assert.equal(fs.statSync(result.snapshot).mode&0o777,0o700);
  assert.equal(fs.statSync(path.join(result.snapshot,'tls')).mode&0o777,0o700);
  for(const n of ['manifest.json','proxy.env','source-ai-reverse-proxy.cjs','source-ai-gpu-proxy.service','source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs','source-ai-gpu-firewall-restore.service','tls/ca.crt','tls/server.crt','tls/server.key']){
   assert.equal(fs.statSync(path.join(result.snapshot,n)).mode&0o777,0o600);
   assert.equal(fs.statSync(path.join(result.snapshot,n)).uid,process.getuid());
  }
  assert.throws(()=>createSnapshot({source:p('bundle'),sourceUid:process.getuid(),targetParent:parent,snapshotName:'bad-hash',approvedManifestHash:'0'.repeat(64),rootUid:process.getuid()}),e=>e.stage==='manifest_approval');
  assert.ok(!fs.existsSync(p('root-snapshots/bad-hash')));
  assert.throws(()=>createSnapshot({source:p('bundle'),sourceUid:process.getuid(),targetParent:parent,snapshotName:'approved-gpu-001',approvedManifestHash:staged.manifestSha256,rootUid:process.getuid(),rootGid:process.getgid()}));
  fs.symlinkSync(p('bundle'),p('bundle-link'));
  assert.throws(()=>createSnapshot({source:p('bundle-link'),sourceUid:process.getuid(),targetParent:parent,snapshotName:'symlink',approvedManifestHash:staged.manifestSha256,rootUid:process.getuid(),rootGid:process.getgid()}),e=>e.stage==='source_ancestry');
  fs.appendFileSync(p('bundle/proxy.env'),'EXTRA=1\n');
  assert.throws(()=>createSnapshot({source:p('bundle'),sourceUid:process.getuid(),targetParent:parent,snapshotName:'tampered',approvedManifestHash:staged.manifestSha256,rootUid:process.getuid(),rootGid:process.getgid()}),e=>e.stage==='source_capture');
  assert.ok(!fs.existsSync(p('root-snapshots/tampered')));
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
test('root snapshot CLI refuses unprivileged execution',()=>{
 const script=path.resolve(__dirname,'../infra/gpu/source-ai-root-snapshot.cjs');
 const r=require('node:child_process').spawnSync(process.execPath,[script,'--capture','/unused','1','/unused','snapshot','0'.repeat(64)],{encoding:'utf8'});
 assert.notEqual(r.status,0);assert.match(r.stderr,/gpu_root_snapshot_rejected/);
});

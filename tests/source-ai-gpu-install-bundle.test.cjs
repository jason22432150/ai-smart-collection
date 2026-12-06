'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {stage}=require('../infra/gpu/source-ai-install-bundle.cjs');
const {verify}=require('../infra/gpu/source-ai-verify-bundle.cjs');
test('stage validates configuration and creates exclusive offline bundle',()=>{
 assert.notEqual(process.getuid(),0,'run as unprivileged CI user');
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-stage-'));
 try{
  const p=n=>path.join(d,n),pki=path.resolve(__dirname,'../infra/gpu/source-ai-pki.cjs');
  const run=(...a)=>execFileSync(process.execPath,[pki,...a],{stdio:'ignore'});
  run('init-ca',p('ca'),'365');run('issue',p('ca'),p('cert'),'server','gpu.internal','30');
  const config=['SOURCE_AI_GPU_BIND_ADDRESS=192.168.10.10','SOURCE_AI_GPU_TLS_PORT=18443','SOURCE_AI_GPU_UPSTREAM_PORT=8080','SOURCE_AI_GPU_MODEL=ci-model','SOURCE_AI_GPU_CLIENT_SHA256='+'a'.repeat(64)].join('\n')+'\n';
  fs.writeFileSync(p('config'),config,{mode:0o600});
  const args={config:p('config'),certDir:p('cert'),target:p('bundle')};
  const staged=stage(args);assert.deepEqual(staged,{staged:true,activated:false,files:10,manifestSha256:createHash('sha256').update(fs.readFileSync(p('bundle/manifest.json'))).digest('hex')});
  const m=JSON.parse(fs.readFileSync(p('bundle/manifest.json')));
  assert.equal(m.activation,false);assert.equal(m.files.length,10);
  for(const f of m.files){const b=fs.readFileSync(p('bundle/'+f.path));assert.equal(b.length,f.bytes);assert.equal(createHash('sha256').update(b).digest('hex'),f.sha256);}
  assert.deepEqual(fs.readdirSync(p('bundle/tls')).sort(),['ca.crt','server.crt','server.key']);
  assert.equal(fs.statSync(p('bundle/tls/server.key')).mode&0o777,0o600);
  assert.match(fs.readFileSync(p('bundle/proxy.env'),'utf8'),/SOURCE_AI_GPU_CERT_DIR=\/etc\/source-ai-gpu\/tls/);
  assert.deepEqual(verify(p('bundle')),{verified:true,activated:false,files:10});
  const firewallCodePath=p('bundle/source-ai-firewall-transaction.cjs');
  const firewallOriginal=fs.readFileSync(firewallCodePath),firewallManifestOriginal=fs.readFileSync(p('bundle/manifest.json'));
  const firewallManifest=JSON.parse(firewallManifestOriginal);
  fs.appendFileSync(firewallCodePath,'\n// tamper\n');
  const firewallEntry=firewallManifest.files.find(f=>f.path==='source-ai-firewall-transaction.cjs');
  const firewallModified=fs.readFileSync(firewallCodePath);firewallEntry.bytes=firewallModified.length;firewallEntry.sha256=createHash('sha256').update(firewallModified).digest('hex');
  fs.writeFileSync(p('bundle/manifest.json'),JSON.stringify(firewallManifest));assert.throws(()=>verify(p('bundle')));
  fs.writeFileSync(firewallCodePath,firewallOriginal);fs.writeFileSync(p('bundle/manifest.json'),firewallManifestOriginal);
  const manifestPath=p('bundle/manifest.json'),codePath=p('bundle/source-ai-reverse-proxy.cjs');
  const original=fs.readFileSync(codePath),manifestOriginal=fs.readFileSync(manifestPath);
  fs.appendFileSync(codePath,'\n// tamper\n');assert.throws(()=>verify(p('bundle')));
  const changed=JSON.parse(manifestOriginal),entry=changed.files.find(f=>f.path==='source-ai-reverse-proxy.cjs');
  const modified=fs.readFileSync(codePath);entry.bytes=modified.length;entry.sha256=createHash('sha256').update(modified).digest('hex');
  fs.writeFileSync(manifestPath,JSON.stringify(changed));assert.throws(()=>verify(p('bundle')));
  fs.writeFileSync(codePath,original);fs.writeFileSync(manifestPath,manifestOriginal);
  fs.writeFileSync(p('bundle/extra'),'unexpected');assert.throws(()=>verify(p('bundle')));fs.unlinkSync(p('bundle/extra'));
  const malformed=JSON.parse(manifestOriginal);malformed.files[0].path='../escape';fs.writeFileSync(manifestPath,JSON.stringify(malformed));assert.throws(()=>verify(p('bundle')));fs.writeFileSync(manifestPath,manifestOriginal);
  fs.renameSync(codePath,p('saved'));fs.symlinkSync(p('saved'),codePath);assert.throws(()=>verify(p('bundle')));fs.unlinkSync(codePath);fs.renameSync(p('saved'),codePath);
  fs.chmodSync(codePath,0o644);assert.throws(()=>verify(p('bundle')));fs.chmodSync(codePath,0o600);
  assert.deepEqual(verify(p('bundle')),{verified:true,activated:false,files:10});
  assert.throws(()=>stage(args));
  fs.symlinkSync(p('bundle'),p('link'));assert.throws(()=>stage({...args,target:p('link')}));
  for(const bad of ['EXTRA=1\n','SOURCE_AI_GPU_MODEL=duplicate\n','SOURCE_AI_GPU_MODEL=$(id)\n']){
   fs.writeFileSync(p('config'),config+bad);assert.throws(()=>stage({...args,target:p('rejected')}));assert.ok(!fs.existsSync(p('rejected')));
  }
  fs.writeFileSync(p('config'),config);fs.chmodSync(p('config'),0o644);
  assert.throws(()=>stage({...args,target:p('rejected')}));
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});

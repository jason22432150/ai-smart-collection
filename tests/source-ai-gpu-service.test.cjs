'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {readServiceConfig,createProxy}=require('../infra/gpu/source-ai-reverse-proxy.cjs');
test('service config uses protected credential files and fails closed',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-service-'));
 try{
  const p=n=>path.join(d,n),pki=path.resolve(__dirname,'../infra/gpu/source-ai-pki.cjs');
  const run=(...a)=>execFileSync(process.execPath,[pki,...a],{stdio:'ignore'});
  run('init-ca',p('ca'),'365');run('issue',p('ca'),p('tls'),'server','gpu.internal','30');
  const env={SOURCE_AI_GPU_BIND_ADDRESS:'192.168.10.10',SOURCE_AI_GPU_TLS_PORT:'18443',SOURCE_AI_GPU_UPSTREAM_PORT:'8080',SOURCE_AI_GPU_MODEL:'ci-model',SOURCE_AI_GPU_CLIENT_SHA256:'a'.repeat(64),SOURCE_AI_GPU_CERT_DIR:p('tls')};
  const cfg=readServiceConfig(env);assert.equal(cfg.port,18443);assert.ok(createProxy(cfg));
  for(const patch of [{SOURCE_AI_GPU_TLS_PORT:'0x480b'},{SOURCE_AI_GPU_TLS_PORT:'443'},{SOURCE_AI_GPU_TLS_PORT:'8080'},{SOURCE_AI_GPU_CERT_DIR:'relative'}])assert.throws(()=>readServiceConfig({...env,...patch}));
  fs.chmodSync(p('tls/server.key'),0o644);assert.throws(()=>readServiceConfig(env));
  fs.renameSync(p('tls/server.key'),p('tls/actual.key'));fs.symlinkSync(p('tls/actual.key'),p('tls/server.key'));assert.throws(()=>readServiceConfig(env));
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
test('unit runs as dedicated identity with restricted capabilities',()=>{
 const unit=fs.readFileSync(path.resolve(__dirname,'../infra/gpu/source-ai-gpu-proxy.service'),'utf8');
 for(const value of ['User=source-ai-gpu','Group=source-ai-gpu','NoNewPrivileges=yes','ProtectSystem=strict','ProtectHome=yes','CapabilityBoundingSet=','PrivateDevices=yes','--check','--serve'])assert.ok(unit.includes(value));
 assert.ok(!unit.includes('ExecStart=+'));
});

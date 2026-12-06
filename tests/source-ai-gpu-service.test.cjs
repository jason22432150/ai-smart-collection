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
test('proxy requires successful firewall restore when an approved journal exists',()=>{
 const unit=fs.readFileSync(path.resolve(__dirname,'../infra/gpu/source-ai-gpu-proxy.service'),'utf8');
 assert.ok(unit.includes('Requires=source-ai-gpu-firewall-restore.service'));
 assert.ok(unit.includes('After=network-online.target source-ai-gpu-firewall-restore.service'));
});
test('unit runs as dedicated identity with restricted capabilities',()=>{
 const unit=fs.readFileSync(path.resolve(__dirname,'../infra/gpu/source-ai-gpu-proxy.service'),'utf8');
 for(const value of ['User=source-ai-gpu','Group=source-ai-gpu','flock --shared --nonblock --conflict-exit-code 75 --no-fork /run/source-ai-gpu/maintenance.lock','ExecStartPre=+/usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --prepare-lock','RestartPreventExitStatus=75','NoNewPrivileges=yes','ProtectSystem=strict','ProtectHome=yes','CapabilityBoundingSet=','PrivateDevices=yes','--check','--serve'])assert.ok(unit.includes(value));
 assert.ok(!unit.includes('ExecStart=+'));
});

test('optional firewall restore unit is a hardened disabled-by-default oneshot',()=>{
 const unit=fs.readFileSync(path.resolve(__dirname,'../infra/gpu/source-ai-gpu-firewall-restore.service'),'utf8');
 for(const value of ['Type=oneshot','User=root','Group=root','ExecStartPre=+/usr/bin/node /opt/source-ai-gpu/source-ai-firewall-transaction.cjs --prepare-lock','SOURCE_AI_GPU_MAINTENANCE_LOCK_HELD=1','flock --exclusive --nonblock --conflict-exit-code 75 --no-fork /run/source-ai-gpu/maintenance.lock','--_locked --restore','RemainAfterExit=yes','ConditionPathExists=/var/lib/source-ai-gpu-firewall/transaction.json','After=network-online.target','Before=source-ai-gpu-proxy.service','CapabilityBoundingSet=CAP_NET_ADMIN','AmbientCapabilities=CAP_NET_ADMIN','NoNewPrivileges=yes','ProtectSystem=strict','ProtectHome=yes','RestrictNamespaces=yes','AF_NETLINK','ReadWritePaths=/run /var/lib/source-ai-gpu-firewall','WantedBy=multi-user.target'])assert.ok(unit.includes(value),value);
 assert.ok(!unit.includes('ExecStart=+'));
 const installer=fs.readFileSync(path.resolve(__dirname,'../infra/gpu/source-ai-install-disabled.cjs'),'utf8');
 assert.ok(!installer.includes('systemctl'));
});

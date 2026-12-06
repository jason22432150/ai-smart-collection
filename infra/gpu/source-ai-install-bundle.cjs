'use strict';
// Offline staging only. No root, systemctl, useradd, firewall or network operations.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {readServiceConfig,createProxy}=require('./source-ai-reverse-proxy.cjs');
const fail=()=>Error('gpu_install_bundle_rejected');
const sha=b=>createHash('sha256').update(b).digest('hex');
function directory(p){
 if(typeof p!=='string'||!path.isAbsolute(p)||path.resolve(p)!==p||fs.realpathSync(p)!==p)throw fail();
 const s=fs.statSync(p);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw fail();
}
function readConfigFile(p){
 if(typeof p!=='string'||!path.isAbsolute(p)||path.resolve(p)!==p||fs.realpathSync(p)!==p)throw fail();
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size<1||s.size>8192)throw fail();
  const b=Buffer.alloc(8193);let n=0;
  while(n<b.length){const c=fs.readSync(fd,b,n,b.length-n,null);if(!c)break;n+=c;}
  if(n!==s.size||n>8192)throw fail();
  return new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n));
 }finally{fs.closeSync(fd);}
}
const keys=['SOURCE_AI_GPU_BIND_ADDRESS','SOURCE_AI_GPU_TLS_PORT','SOURCE_AI_GPU_UPSTREAM_PORT','SOURCE_AI_GPU_MODEL','SOURCE_AI_GPU_CLIENT_SHA256'];
function parse(raw){
 const env=Object.create(null);
 for(const line of raw.split(/\r?\n/)){
  if(line===''||line.startsWith('#'))continue;
  const m=/^([A-Z_0-9]+)=([a-zA-Z0-9._:/-]+)$/.exec(line);
  if(!m||!keys.includes(m[1])||Object.hasOwn(env,m[1]))throw fail();
  env[m[1]]=m[2];
 }
 if(keys.some(k=>!Object.hasOwn(env,k)))throw fail();
 return env;
}
function stage({config,certDir,target}){
 if(typeof process.getuid!=='function'||process.getuid()===0)throw fail();
 directory(certDir);
 if(!path.isAbsolute(target)||path.resolve(target)!==target)throw fail();
 directory(path.dirname(target));
 const env=parse(readConfigFile(config));
 const checked=readServiceConfig({...env,SOURCE_AI_GPU_CERT_DIR:certDir});
 createProxy(checked);
 // Preserve the already-validated credential bytes, not a second unverified read.
 const assets={
  'source-ai-reverse-proxy.cjs':fs.readFileSync(path.join(__dirname,'source-ai-reverse-proxy.cjs')),
  'source-ai-gpu-proxy.service':fs.readFileSync(path.join(__dirname,'source-ai-gpu-proxy.service')),
  'source-ai-firewall-transaction.cjs':fs.readFileSync(path.join(__dirname,'source-ai-firewall-transaction.cjs')),
  'source-ai-firewall-policy.cjs':fs.readFileSync(path.join(__dirname,'source-ai-firewall-policy.cjs')),
  'source-ai-firewall-audit.cjs':fs.readFileSync(path.join(__dirname,'source-ai-firewall-audit.cjs')),
  'source-ai-gpu-firewall-restore.service':fs.readFileSync(path.join(__dirname,'source-ai-gpu-firewall-restore.service')),
  'proxy.env':Buffer.from(keys.map(k=>k+'='+env[k]).join('\n')+'\nSOURCE_AI_GPU_CERT_DIR=/etc/source-ai-gpu/tls\n'),
  'tls/ca.crt':Buffer.from(checked.ca),
  'tls/server.crt':Buffer.from(checked.cert),
  'tls/server.key':Buffer.from(checked.key)
 };
 fs.mkdirSync(target,{mode:0o700});
 try{
  fs.mkdirSync(path.join(target,'tls'),{mode:0o700});
  const manifest=[];
  for(const [name,b] of Object.entries(assets)){
   fs.writeFileSync(path.join(target,name),b,{mode:0o600,flag:'wx'});
   manifest.push({path:name,sha256:sha(b),bytes:b.length});
  }
  const manifestBytes=Buffer.from(JSON.stringify({version:1,activation:false,files:manifest},null,2)+'\n');
  fs.writeFileSync(path.join(target,'manifest.json'),manifestBytes,{mode:0o600,flag:'wx'});
  return {staged:true,activated:false,files:manifest.length,manifestSha256:sha(manifestBytes)};
 }catch(e){fs.rmSync(target,{recursive:true,force:true});throw e;}
}
if(require.main===module){
 try{
  process.umask(0o077);
  const a=process.argv.slice(2);
  if(a.length!==4||a[0]!=='--stage')throw fail();
  console.log(JSON.stringify(stage({config:a[1],certDir:a[2],target:a[3]})));
 }catch{console.error('gpu_install_bundle_rejected');process.exitCode=1;}
}
module.exports={stage};

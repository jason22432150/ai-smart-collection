'use strict';
// Read-only verification. Never execute code from the bundle.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {createProxy}=require('./source-ai-reverse-proxy.cjs');
const fail=()=>Error('gpu_bundle_verification_failed');
const names=['source-ai-reverse-proxy.cjs','source-ai-gpu-proxy.service','source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs','source-ai-gpu-firewall-restore.service','proxy.env','tls/ca.crt','tls/server.crt','tls/server.key'];
const sha=b=>createHash('sha256').update(b).digest('hex');
function dir(p,uid,entries){
 if(!path.isAbsolute(p)||path.resolve(p)!==p||fs.realpathSync(p)!==p)throw fail();
 const s=fs.lstatSync(p);
 if(!s.isDirectory()||s.uid!==uid||(s.mode&0o777)!==0o700)throw fail();
 if(JSON.stringify(fs.readdirSync(p).sort())!==JSON.stringify([...entries].sort()))throw fail();
}
function read(p,uid,max){
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const s=fs.fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||s.uid!==uid||(s.mode&0o777)!==0o600||s.size<1||s.size>max)throw fail();
  const b=Buffer.alloc(max+1);let n=0;
  while(n<b.length){const c=fs.readSync(fd,b,n,b.length-n,null);if(!c)break;n+=c;}
  if(n!==s.size||n>max)throw fail();
  return b.subarray(0,n);
 }finally{fs.closeSync(fd);}
}
const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
function capture(target,{uid=process.getuid()}={}){
 if(typeof process.getuid!=='function'||!Number.isSafeInteger(uid)||uid<0)throw fail();
 dir(target,uid,[...names.filter(n=>!n.startsWith('tls/')),'manifest.json','tls']);
 dir(path.join(target,'tls'),uid,['ca.crt','server.crt','server.key']);
 const manifestBytes=read(path.join(target,'manifest.json'),uid,8192);
 const manifest=JSON.parse(decode(manifestBytes));
 if(!manifest||Object.keys(manifest).sort().join(',')!=='activation,files,version'||manifest.version!==1||manifest.activation!==false||!Array.isArray(manifest.files)||manifest.files.length!==names.length)throw fail();
 const assets=Object.create(null);
 for(const row of manifest.files){
  if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||!names.includes(row.path)||Object.hasOwn(assets,row.path)||!Number.isSafeInteger(row.bytes)||!/^[0-9a-f]{64}$/.test(row.sha256))throw fail();
  const b=read(path.join(target,row.path),uid,65536);
  if(b.length!==row.bytes||sha(b)!==row.sha256)throw fail();
  assets[row.path]=b;
 }
 const trustedNames=['source-ai-reverse-proxy.cjs','source-ai-gpu-proxy.service','source-ai-firewall-transaction.cjs','source-ai-firewall-policy.cjs','source-ai-firewall-audit.cjs','source-ai-gpu-firewall-restore.service'];
 for(const n of trustedNames){
  if(!assets[n].equals(fs.readFileSync(path.join(__dirname,n))))throw fail();
 }
 const keys=['SOURCE_AI_GPU_BIND_ADDRESS','SOURCE_AI_GPU_TLS_PORT','SOURCE_AI_GPU_UPSTREAM_PORT','SOURCE_AI_GPU_MODEL','SOURCE_AI_GPU_CLIENT_SHA256','SOURCE_AI_GPU_CERT_DIR'];
 const env=Object.create(null);
 for(const line of decode(assets['proxy.env']).split('\n')){
  if(line==='')continue;
  const m=/^([A-Z_0-9]+)=([a-zA-Z0-9._:/-]+)$/.exec(line);
  if(!m||!keys.includes(m[1])||Object.hasOwn(env,m[1]))throw fail();
  env[m[1]]=m[2];
 }
 if(keys.some(k=>!Object.hasOwn(env,k))||env.SOURCE_AI_GPU_CERT_DIR!=='/etc/source-ai-gpu/tls')throw fail();
 const port=k=>{if(!/^[0-9]{1,5}$/.test(env[k]))throw fail();return Number(env[k]);};
 const tlsPort=port(keys[1]),upstreamPort=port(keys[2]);
 if(tlsPort<1024||tlsPort===upstreamPort)throw fail();
 createProxy({address:env[keys[0]],port:tlsPort,upstreamPort,model:env[keys[3]],clientFingerprint:env[keys[4]],ca:decode(assets['tls/ca.crt']),cert:decode(assets['tls/server.crt']),key:decode(assets['tls/server.key'])});
 return {assets,env,manifestBytes,manifestHash:sha(manifestBytes)};
}
function verify(target){
 if(process.getuid?.()===0)throw fail();
 capture(target);
 return {verified:true,activated:false,files:names.length};
}
if(require.main===module){
 try{
  const a=process.argv.slice(2);
  if(a.length!==2||a[0]!=='--verify')throw fail();
  console.log(JSON.stringify(verify(a[1])));
 }catch{console.error('gpu_bundle_verification_failed');process.exitCode=1;}
}
module.exports={verify,capture};

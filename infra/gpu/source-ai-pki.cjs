'use strict';
// Offline, operator-invoked issuance. Never run inside a service container.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {X509Certificate,createPrivateKey,randomBytes}=require('node:crypto');
const fail=()=>Error('gpu_pki_failed');
const dns=s=>typeof s==='string'&&s.length<=253&&s.includes('.')&&s.split('.').every(p=>/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p));
const days=(s,min,max)=>{if(!/^[0-9]+$/.test(s)||Number(s)<min||Number(s)>max)throw fail();return String(Number(s));};
function secureDir(dir){
 if(!path.isAbsolute(dir)||path.resolve(dir)!==dir||fs.realpathSync(dir)!==dir)throw fail();
 const s=fs.statSync(dir);if(!s.isDirectory()||(s.mode&0o077)!==0||s.uid!==process.getuid())throw fail();
}
function read(dir,name,consume=b=>b){
 secureDir(dir);
 const fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const s=fs.fstatSync(fd);
  if(!s.isFile()||s.size<1||s.size>32768||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw fail();
  const b=Buffer.alloc(32769);let n=0;
  while(n<b.length){const c=fs.readSync(fd,b,n,b.length-n,n);if(!c)break;n+=c;}
  if(n!==s.size||n>32768)throw fail();
  return consume(b.subarray(0,n),fd);
 }finally{fs.closeSync(fd);}
}
function openssl(dir,...args){execFileSync('openssl',args,{cwd:dir,stdio:'ignore',timeout:30000,env:{PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C'}});}
function fresh(target,work){
 if(!path.isAbsolute(target)||path.resolve(target)!==target)throw fail();
 const parent=path.dirname(target);
 secureDir(parent);
 // Exclusive mkdir: never overwrite even an existing empty directory or symlink.
 fs.mkdirSync(target,{mode:0o700});
 try{return work(target);}catch(e){fs.rmSync(target,{recursive:true,force:true});throw e;}
}
function root(target,validity){
 const duration=days(validity,30,3650);
 return fresh(target,d=>{
  openssl(d,'req','-x509','-newkey','rsa:3072','-nodes','-sha256','-days',duration,'-subj','/CN=Collection GPU Offline CA','-keyout','ca.key','-out','ca.crt','-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign','-addext','subjectKeyIdentifier=hash');
  for(const name of ['ca.key','ca.crt'])fs.chmodSync(path.join(d,name),0o600);
  const ca=new X509Certificate(read(d,'ca.crt'));
  if(!ca.ca||!ca.verify(ca.publicKey)||!ca.checkPrivateKey(createPrivateKey(read(d,'ca.key'))))throw fail();
  return {type:'ca',expires:ca.validTo};
 });
}
function issue(caDir,target,role,name,validity){
 if(!['server','client'].includes(role)||!dns(name))throw fail();
 const duration=days(validity,1,90),caBytes=read(caDir,'ca.crt'),caKey=read(caDir,'ca.key'),ca=new X509Certificate(caBytes);
 const now=Date.now();
 if(!ca.ca||!ca.verify(ca.publicKey)||!ca.checkPrivateKey(createPrivateKey(caKey))||Date.parse(ca.validFrom)>now||Date.parse(ca.validTo)<now+Number(duration)*86400000+60000)throw fail();
 return fresh(target,d=>{
  const write=(n,v)=>fs.writeFileSync(path.join(d,n),v,{mode:0o600,flag:'wx'});
  write('ca.crt',caBytes);
  // Pass a validated regular file descriptor, not a socket-backed stdin.
  const ext='basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage='+ (role==='server'?'serverAuth':'clientAuth')+'\nsubjectAltName=DNS:'+name+'\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n';
  write('leaf.ext',ext);
  openssl(d,'req','-new','-newkey','rsa:3072','-nodes','-sha256','-subj','/CN='+name,'-keyout',role+'.key','-out','leaf.csr');
  read(caDir,'ca.key',(current,fd)=>{
   if(!current.equals(caKey))throw fail();
   execFileSync('openssl',['x509','-req','-in','leaf.csr','-CA','ca.crt','-CAkey','/dev/fd/3','-set_serial','0x'+randomBytes(19).toString('hex'),'-days',duration,'-sha256','-extfile','leaf.ext','-out',role+'.crt'],{cwd:d,stdio:['ignore','ignore','ignore',fd],timeout:30000,env:{PATH:process.env.PATH??'/usr/bin:/bin',LANG:'C'}});
  });
  fs.unlinkSync(path.join(d,'leaf.csr'));fs.unlinkSync(path.join(d,'leaf.ext'));
  for(const n of [role+'.key',role+'.crt'])fs.chmodSync(path.join(d,n),0o600);
  const leaf=new X509Certificate(read(d,role+'.crt'));
  if(leaf.ca||!leaf.verify(ca.publicKey)||!leaf.checkIssued(ca)||!leaf.checkPrivateKey(createPrivateKey(read(d,role+'.key')))||leaf.checkHost(name,{subject:'never'})!==name||Date.parse(leaf.validTo)>Date.parse(ca.validTo))throw fail();
  openssl(d,'verify','-purpose',role==='server'?'sslserver':'sslclient','-CAfile','ca.crt',role+'.crt');
  return {type:role,expires:leaf.validTo,fingerprint256:leaf.fingerprint256.replace(/:/g,'').toLowerCase()};
 });
}
function main(args){
 if(process.platform!=='linux'&&process.platform!=='darwin')throw fail();
 process.umask(0o077);
 if(args.length===3&&args[0]==='init-ca')return root(args[1],args[2]);
 if(args.length===6&&args[0]==='issue')return issue(...args.slice(1));
 throw fail();
}
if(require.main===module){try{console.log(JSON.stringify(main(process.argv.slice(2))));}catch{console.error('gpu_pki_failed');process.exitCode=1;}}
module.exports={main};

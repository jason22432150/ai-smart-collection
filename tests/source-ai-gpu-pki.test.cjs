'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {X509Certificate}=require('node:crypto');
const script=path.resolve(__dirname,'../infra/gpu/source-ai-pki.cjs');
test('offline CA and separated server/client bundles; reject unsafe issuance',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-pki-'));
 try{
  const p=n=>path.join(d,n);
  const run=(...a)=>JSON.parse(execFileSync(process.execPath,[script,...a],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
  const ca=p('ca'),server=p('server'),client=p('client');
  assert.equal(run('init-ca',ca,'365').type,'ca');
  assert.equal(run('issue',ca,server,'server','gpu.internal','30').type,'server');
  const result=run('issue',ca,client,'client','worker.internal','30');
  assert.match(result.fingerprint256,/^[0-9a-f]{64}$/);
  for(const [dir,role] of [[server,'server'],[client,'client']]){
   assert.deepEqual(fs.readdirSync(dir).sort(),['ca.crt',role+'.crt',role+'.key'].sort());
   assert.equal(fs.statSync(dir).mode&0o777,0o700);
   assert.equal(fs.statSync(path.join(dir,role+'.key')).mode&0o777,0o600);
   const leaf=new X509Certificate(fs.readFileSync(path.join(dir,role+'.crt')));
   assert.equal(leaf.ca,false);
   assert.equal(leaf.checkHost(role==='server'?'gpu.internal':'worker.internal',{subject:'never'}),role==='server'?'gpu.internal':'worker.internal');
   assert.equal(leaf.keyUsage.length,1);
   assert.equal(leaf.keyUsage[0],role==='server'?'1.3.6.1.5.5.7.3.1':'1.3.6.1.5.5.7.3.2');
  }
  const before=fs.readFileSync(path.join(client,'client.key'));
  assert.throws(()=>run('issue',ca,client,'client','worker.internal','30'));
  assert.deepEqual(fs.readFileSync(path.join(client,'client.key')),before);
  assert.throws(()=>run('issue',ca,p('bad'),'server','gpu.internal\nCA:TRUE','30'));
  assert.throws(()=>run('issue',ca,p('long'),'client','worker.internal','91'));
  fs.symlinkSync(client,p('link'));assert.throws(()=>run('issue',ca,p('link'),'client','worker.internal','30'));
  fs.chmodSync(path.join(ca,'ca.key'),0o644);assert.throws(()=>run('issue',ca,p('unsafe'),'client','worker.internal','30'));
  assert.ok(!fs.existsSync(p('unsafe')));
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});

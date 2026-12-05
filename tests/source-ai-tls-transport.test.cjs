'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createSourceAiTlsTransport}=require('../apps/api/src/source-ai-tls-transport.cjs');
const {createLocalAiProvider}=require('../apps/api/src/source-ai-local-provider.cjs');
const {mkdtempSync,readFileSync,rmSync,copyFileSync,chmodSync,symlinkSync,unlinkSync}=require('node:fs');
const {readConfig}=require('../apps/api/src/source-ai-job-runner.cjs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const https=require('node:https');
const os=require('node:os');
test('real mutual TLS, fixed destination, request allowlist and fail-closed verification',async()=>{
 const d=mkdtempSync(join(tmpdir(),'ai-tls-'));
 let server;
 try{
  const openssl=(...args)=>execFileSync('openssl',args,{cwd:d,stdio:'ignore'});
  openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=CI Root','-keyout','ca.key','-out','ca.crt','-addext','basicConstraints=critical,CA:TRUE');
  for(const name of ['gpu.internal','worker']){
   openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN='+name,'-keyout',name+'.key','-out',name+'.csr');
   openssl('x509','-req','-in',name+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out',name+'.crt');
  }
  const read=name=>readFileSync(join(d,name),'utf8');
  const address=Object.values(os.networkInterfaces()).flat().find(n=>n.family==='IPv4'&&!n.internal&&(/^(10\.|192\.168\.)/.test(n.address)||/^172\.(1[6-9]|2\d|3[01])\./.test(n.address)))?.address;
  assert.ok(address,'CI requires private IPv4 interface');
  let requests=0,mode='ok';
  server=https.createServer({key:read('gpu.internal.key'),cert:read('gpu.internal.crt'),ca:read('ca.crt'),requestCert:true,rejectUnauthorized:true},(req,res)=>{
   requests++;assert.ok(req.socket.authorized);
   if(mode==='redirect'){res.writeHead(302,{Location:'https://example.invalid/'});res.end();return;}
   if(mode==='large'){res.writeHead(200,{'Content-Type':'application/json'});res.end('x'.repeat(65537));return;}
   if(req.url==='/v1/models'){assert.equal(req.method,'GET');res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'ci-model'}]}));return;}
   assert.equal(req.url,'/v1/chat/completions');assert.equal(req.method,'POST');
   const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
    assert.equal(JSON.parse(Buffer.concat(chunks)).model,'ci-model');
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}));
   });
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,address,resolve);});
  const cfg={address,port:server.address().port,serverName:'gpu.internal',ca:read('ca.crt'),cert:read('worker.crt'),key:read('worker.key'),model:'ci-model'};
  const transport=createSourceAiTlsTransport(cfg);
  const provider=createLocalAiProvider({origin:'http://127.0.0.1:18888',model:'ci-model',http:transport});
  assert.equal(await provider.ready(),true);
  const signal=new AbortController().signal;
  assert.equal(await provider.generate({signal,messages:[{role:'system',content:'test'},{role:'user',content:'fixture'}]}),'{}');
  copyFileSync(join(d,'worker.crt'),join(d,'client.crt'));
  copyFileSync(join(d,'worker.key'),join(d,'client.key'));chmodSync(join(d,'client.key'),0o600);
  const env={SOURCE_AI_WORKER_MODE:'private-mtls',SOURCE_AI_WORKER_DB_PASSWORD:'0123456789abcdef'.repeat(4),SOURCE_AI_WORKER_MODEL:'ci-model',SOURCE_AI_WORKER_TLS_ADDRESS:address,SOURCE_AI_WORKER_TLS_PORT:String(server.address().port),SOURCE_AI_WORKER_TLS_SERVER_NAME:'gpu.internal',SOURCE_AI_WORKER_TLS_CERT_DIR:d};
  const configured=readConfig(env);
  assert.equal(await configured.provider.ready(),true);
  assert.equal(await configured.provider.generate({signal,messages:[{role:'system',content:'test'},{role:'user',content:'fixture'}]}),'{}');
  for(const patch of [{SOURCE_AI_WORKER_ORIGIN:'http://127.0.0.1:18888'},{SOURCE_AI_WORKER_MODE:'loopback-only'},{SOURCE_AI_WORKER_TLS_PORT:''},{SOURCE_AI_WORKER_TLS_ADDRESS:'8.8.8.8'}])assert.throws(()=>readConfig({...env,...patch}));
  chmodSync(join(d,'client.key'),0o644);assert.throws(()=>readConfig(env),/invalid_ai_runner_credentials/);
  unlinkSync(join(d,'client.key'));symlinkSync(join(d,'worker.key'),join(d,'client.key'));assert.throws(()=>readConfig(env),/invalid_ai_runner_credentials/);
  const before=requests;
  const opts={method:'GET',redirect:'error',credentials:'omit',signal};
  for(const url of ['http://127.0.0.1:18888/admin','http://127.0.0.1:18888/v1/models?x=1','http://example.org:18888/v1/models'])await assert.rejects(transport(url,opts));
  await assert.rejects(transport('http://127.0.0.1:18888/v1/chat/completions',{...opts,method:'POST',body:JSON.stringify({model:'other'})}));
  assert.equal(requests,before);
  assert.throws(()=>createSourceAiTlsTransport({...cfg,address:'8.8.8.8'}));
  assert.throws(()=>createSourceAiTlsTransport({...cfg,address:'127.0.0.1'}));
  assert.throws(()=>createSourceAiTlsTransport({...cfg,key:read('gpu.internal.key')}));
  const wrong=createLocalAiProvider({origin:'http://127.0.0.1:18888',model:'ci-model',http:createSourceAiTlsTransport({...cfg,serverName:'wrong.internal'})});
  assert.equal(await wrong.ready(),false);assert.equal(requests,before);
  mode='redirect';assert.equal(await provider.ready(),false);
  mode='large';assert.equal(await provider.ready(),false);
 }finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}rmSync(d,{recursive:true,force:true});}
});

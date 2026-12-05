'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createProxy}=require('../infra/gpu/source-ai-reverse-proxy.cjs');
const {createSourceAiTlsTransport}=require('../apps/api/src/source-ai-tls-transport.cjs');
const {createLocalAiProvider}=require('../apps/api/src/source-ai-local-provider.cjs');
const {mkdtempSync,readFileSync,rmSync}=require('node:fs');
const {tmpdir,networkInterfaces}=require('node:os');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {X509Certificate}=require('node:crypto');
const http=require('node:http'),https=require('node:https');
const listen=(s,p,h)=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(p,h,resolve);});
const close=async s=>{if(s){s.closeAllConnections();await new Promise(resolve=>s.close(resolve));}};
test('real GPU proxy enforces client identity, fixed upstream, route and request bounds',async()=>{
 const d=mkdtempSync(join(tmpdir(),'gpu-proxy-'));let upstream,proxy;
 try{
  const openssl=(...a)=>execFileSync('openssl',a,{cwd:d,stdio:'ignore'});
  openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=CI CA','-keyout','ca.key','-out','ca.crt','-addext','basicConstraints=critical,CA:TRUE');
  for(const n of ['gpu.internal','worker','other']){
   openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN='+n,'-keyout',n+'.key','-out',n+'.csr');
   openssl('x509','-req','-in',n+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-days','1','-out',n+'.crt');
  }
  const read=n=>readFileSync(join(d,n),'utf8');
  const address=Object.values(networkInterfaces()).flat().find(n=>n.family==='IPv4'&&!n.internal&&(/^(10\.|192\.168\.)/.test(n.address)||/^172\.(1[6-9]|2\d|3[01])\./.test(n.address)))?.address;
  assert.ok(address);
  let calls=0,mode='ok';
  upstream=http.createServer((req,res)=>{
   calls++;assert.ok(!req.headers.authorization);
   if(mode==='redirect'){res.writeHead(302,{Location:'/admin'});res.end();return;}
   res.setHeader('Content-Type','application/json');
   if(mode==='large'){res.end('x'.repeat(65537));return;}
   if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'ci-model'}]}));return;}
   assert.equal(req.url,'/v1/chat/completions');
   let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{assert.equal(JSON.parse(raw).model,'ci-model');res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'{}'}}]}));});
  });
  await listen(upstream,0,'127.0.0.1');
  const clientFingerprint=new X509Certificate(read('worker.crt')).fingerprint256.replace(/:/g,'').toLowerCase();
  const cfg={address,port:18443,upstreamPort:upstream.address().port,model:'ci-model',ca:read('ca.crt'),cert:read('gpu.internal.crt'),key:read('gpu.internal.key'),clientFingerprint};
  assert.throws(()=>createProxy({...cfg,address:'0.0.0.0'}));assert.throws(()=>createProxy({...cfg,clientFingerprint:'bad'}));
  proxy=createProxy(cfg);await listen(proxy,0,address);
  const port=proxy.address().port;
  const transport=createSourceAiTlsTransport({address,port,serverName:'gpu.internal',model:'ci-model',ca:read('ca.crt'),cert:read('worker.crt'),key:read('worker.key')});
  const provider=createLocalAiProvider({origin:'http://127.0.0.1:18888',model:'ci-model',http:transport});
  assert.equal(await provider.ready(),true);
  assert.equal(await provider.generate({signal:new AbortController().signal,messages:[{role:'system',content:'test'},{role:'user',content:'fixture'}]}),'{}');
  const before=calls;
  const raw=(path,identity='worker',method='GET',body)=>new Promise((resolve,reject)=>{
   const r=https.request({hostname:address,port,servername:'gpu.internal',ca:read('ca.crt'),...(identity?{cert:read(identity+'.crt'),key:read(identity+'.key')}:{}),method,path,agent:false,headers:body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
   r.on('error',reject);r.end(body);
  });
  await assert.rejects(raw('/v1/models',null));
  assert.equal(await raw('/v1/models','other'),403);
  assert.equal(await raw('/admin'),404);
  assert.equal(await raw('/v1/models?x=1'),404);
  assert.equal(await raw('/v1/chat/completions','worker','POST','{"model":"wrong"}'),400);
  assert.equal(calls,before);
  mode='redirect';assert.equal(await provider.ready(),false);
  mode='large';assert.equal(await provider.ready(),false);
 }finally{await close(proxy);await close(upstream);rmSync(d,{recursive:true,force:true});}
});

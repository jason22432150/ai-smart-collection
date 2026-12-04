'use strict';
// Run ONLY via scripts/ci/verify-source-tls.sh in the disposable namespace.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const https=require('node:https');
const {readFileSync}=require('node:fs');
const {networkInterfaces}=require('node:os');
const {join}=require('node:path');
const {createPublicWebTransport}=require('../apps/api/src/source-https.cjs');
const {compileEgressPolicy}=require('../apps/api/src/source-egress-policy.cjs');
const address='93.184.216.34',host='article.example.org',url='https://'+host+'/start';
const directory=process.env.SOURCE_TLS_FIXTURE_DIR;
assert.ok(directory);
assert.deepEqual(Object.keys(networkInterfaces()),['lo']);
assert.ok(networkInterfaces().lo.some(r=>r.address===address));
const read=name=>readFileSync(join(directory,name));
async function withServer(cert,run,{slow=false}={}){
 const received=[],sockets=new Set();
 const server=https.createServer({key:read(cert+'.key'),cert:read(cert+'.crt'),minVersion:'TLSv1.2'},(req,res)=>{
  received.push({path:req.url,host:req.headers.host,sni:req.socket.servername,
   cookie:req.headers.cookie,authorization:req.headers.authorization});
  if(slow)return;
  if(req.url==='/start'){res.writeHead(302,{location:'/next'});res.end();return;}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
  res.end('<article>isolated TLS fixture</article>');
 });
 server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
 server.on('tlsClientError',()=>{});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(443,address,resolve);});
 try{await run(received);}
 finally{for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));}
}
function transport(records=()=>[{address,family:4}]){
 const dns=[];
 const fetch=createPublicWebTransport({resolveHost:async h=>{
  assert.equal(h,host);dns.push(h);return records(dns.length);
 }});
 return {fetch,dns};
}
test('trusted certificate, SNI, actual pinned peer and authorized same-origin redirect',async()=>{
 await withServer('valid',async received=>{
  const {fetch,dns}=transport(),targets=[];
  const r=await fetch(url,{beforeRequest:async value=>{targets.push(value);return true;}});
  assert.equal(r.body.toString(),'<article>isolated TLS fixture</article>');
  assert.equal(r.finalUrl,'https://'+host+'/next');assert.equal(r.redirects,1);
  assert.equal(dns.length,2);
  assert.deepEqual(targets,[url,url,url,r.finalUrl,r.finalUrl,r.finalUrl]);
  assert.deepEqual(received.map(r=>r.path),['/start','/next']);
  assert.ok(received.every(r=>r.host===host&&r.sni===host&&!r.cookie&&!r.authorization));
 });
});
test('static egress resolver works with actual pinned TLS, refuses unknown host',async()=>{
 await withServer('valid',async received=>{
  const p=compileEgressPolicy([{host,addresses:[address]}]);
  const fetch=createPublicWebTransport({resolveHost:p.resolveHost});
  assert.equal((await fetch(url)).finalUrl,'https://'+host+'/next');
  assert.equal(received.length,2);
  await assert.rejects(fetch('https://other.example.org/'),{message:'source_dns_failed'});
  assert.equal(received.length,2);
 });
});
test('wrong hostname and untrusted certificate never send HTTP request',async()=>{
 for(const cert of ['wrong-host','untrusted']){
  await withServer(cert,async received=>{
   await assert.rejects(transport().fetch(url),{message:'source_connection_failed'});
   assert.equal(received.length,0);
  });
 }
});
test('DNS rebinding on redirect and denied target block a second real request',async()=>{
 await withServer('valid',async received=>{
  const f=transport(n=>n===1?[{address,family:4}]:[{address:'127.0.0.1',family:4}]);
  await assert.rejects(f.fetch(url),{message:'source_dns_blocked'});
  assert.equal(received.length,1);
  const g=transport();
  await assert.rejects(g.fetch(url,{beforeRequest:async target=>target===url}),{message:'source_authorization_blocked'});
  assert.equal(g.dns.length,1);assert.equal(received.length,2);
 });
});
test('late authorization revocation suppresses real response content',async()=>{
 await withServer('valid',async received=>{
  const f=transport();let checks=0;
  await assert.rejects(f.fetch(url,{beforeRequest:async()=>++checks!==3}),{message:'source_authorization_blocked'});
  assert.equal(received.length,1);assert.equal(f.dns.length,1);
  const pre=new AbortController();pre.abort();
  await assert.rejects(f.fetch(url,{signal:pre.signal}),{message:'source_timeout'});
  assert.equal(received.length,1);assert.equal(f.dns.length,1);
 });
});
test('abort real in-flight HTTPS request without returning content',async()=>{
 await withServer('valid',async received=>{
  const controller=new AbortController(),pending=transport().fetch(url,{signal:controller.signal});
  // Observe the request without arbitrary fixed delay.
  const timer=setInterval(()=>{if(received.length)controller.abort();},10);
  const watchdog=setTimeout(()=>controller.abort(),3000);
  try{await assert.rejects(pending,{message:'source_timeout'});assert.equal(received.length,1);}
  finally{clearInterval(timer);clearTimeout(watchdog);}
 },{slow:true});
});

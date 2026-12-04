'use strict';
// Disposable fixture only; this image is NOT a production fetch worker.
const assert=require('node:assert/strict');
const net=require('node:net');
const https=require('node:https');
const dgram=require('node:dgram');
const {readFileSync,writeFileSync}=require('node:fs');
const {networkInterfaces}=require('node:os');
const {compileEgressPolicy}=require('./source-egress-policy.cjs');
const {createPublicWebTransport}=require('./source-https.cjs');
const {egressSession,createChannel}=require('./source-egress-ipc.cjs');
const allowed='93.184.216.34',other='93.184.216.35',lan='10.20.30.1',metadata='169.254.169.254',gateway='198.18.0.1';
const host='article.example.org',url='https://'+host+'/fixture';
const policy=()=>compileEgressPolicy([{host,addresses:[allowed]}]);
const blocked=[[other,443],[lan,443],[metadata,443],[gateway,443],[allowed,80],[allowed,5432],[allowed,53]];
const [mode]=process.argv.slice(2);
function listen(server,port,address){
 return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,address,resolve);});
}
function verifyProcess(){
 assert.equal(process.getuid(),1000);
 const status=readFileSync('/proc/self/status','utf8');
 for(const key of ['CapEff','CapPrm','CapBnd','CapAmb'])assert.match(status,new RegExp('^'+key+':\\s+0+$','m'));
 assert.match(status,/^NoNewPrivs:\s+1$/m);
 for(const key of Object.keys(process.env))assert.ok(!/^(AUTH_PRIVATE_|PRIVATE_.*PASSWORD|DATABASE_URL$|PGPASSWORD$|POSTGRES_PASSWORD$|CI_FETCH_DB_PASSWORD$|SOURCE_.*DB_PASSWORD)/.test(key));
 assert.equal(require('node:fs').existsSync('/var/run/docker.sock'),false);
 assert.throws(()=>writeFileSync('/validation/probe-write','x'),e=>['EROFS','EACCES'].includes(e.code));
}
async function serve(){
 assert.ok(networkInterfaces().lo.some(r=>r.address===allowed));
 let requests=0;writeFileSync('/tmp/requests','0');
 const server=https.createServer({cert:readFileSync('/fixture/server.crt'),key:readFileSync('/fixture/server.key')},(req,res)=>{
  if(!['/fixture','/redirect'].includes(req.url)||req.headers.host!==host||req.socket.servername!==host||req.headers.cookie||req.headers.authorization){res.writeHead(400);res.end();return;}
  writeFileSync('/tmp/requests',String(++requests));
  if(req.url==='/redirect'){res.writeHead(302,{location:'/fixture'});res.end();return;}
  res.writeHead(200,{'content-type':'text/plain; charset=utf-8'});res.end('isolated Docker TLS fixture');
 });
 server.on('tlsClientError',()=>{});
 await listen(server,443,allowed);
 for(const [ip,port] of blocked){
  const s=net.createServer(socket=>{socket.on('error',()=>{});socket.end('fixture');});
  await listen(s,port,ip);
 }
 const udp=dgram.createSocket('udp4');
 udp.on('message',(_msg,r)=>udp.send(Buffer.from('fixture'),r.port,r.address));
 await new Promise((resolve,reject)=>{udp.once('error',reject);udp.bind(53,allowed,resolve);});
 writeFileSync('/tmp/ready','ready');
}
function tcp(ip,port){
 return new Promise(resolve=>{
  const s=net.connect({host:ip,port});let done=false;
  const finish=v=>{if(done)return;done=true;clearTimeout(t);s.destroy();resolve(v);};
  const t=setTimeout(()=>finish(false),700);
  s.once('data',d=>finish(d.toString()==='fixture'));s.once('error',()=>finish(false));s.once('end',()=>finish(false));
 });
}
function dnsPort(){
 return new Promise(resolve=>{
  const s=dgram.createSocket('udp4');let done=false;
  const finish=v=>{if(done)return;done=true;clearTimeout(t);s.close();resolve(v);};
  const t=setTimeout(()=>finish(false),700);
  s.once('message',d=>finish(d.toString()==='fixture'));s.once('error',()=>finish(false));s.send(Buffer.from('fixture'),53,allowed);
 });
}
async function probe(filtered){
 verifyProcess();
 assert.ok(networkInterfaces()['egress-client']);
 const p=policy();
 const fetch=createPublicWebTransport({resolveHost:p.resolveHost});
 assert.equal((await fetch(url,{beforeRequest:async target=>target===url})).body.toString(),'isolated Docker TLS fixture');
 for(const [ip,port] of blocked)assert.equal(await tcp(ip,port),!filtered,'unexpected TCP reachability '+ip+':'+port);
 assert.equal(await dnsPort(),!filtered,'unexpected UDP DNS reachability');
 await assert.rejects(fetch('https://other.example.org/'),{message:'source_dns_failed'});
 console.log('SOURCE-04b2d3d '+(filtered?'filtered':'baseline')+' PASS');
}
async function ipc(snapshotMode=false){
 verifyProcess();
 assert.ok(networkInterfaces()['egress-client']);
 const r=await egressSession({input:process.stdin,output:process.stdout,transport:createPublicWebTransport({resolveHost:policy().resolveHost}),snapshotMode});
 assert.deepEqual(r,{outcome:snapshotMode?'CAPTURED':'VALIDATED',networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
}
async function disconnect(){
 verifyProcess();
 const signal=AbortSignal.timeout(12000);
 const channel=createChannel({input:process.stdin,output:process.stdout,signal});
 const start=await channel.read();
 assert.equal(start.kind,'start');assert.equal(start.url,url);
 channel.close();
 process.exitCode=7;
}
if(mode==='snapshot')ipc(true).catch(()=>{process.exitCode=1;});
else if(mode==='ipc')ipc().catch(()=>{process.exitCode=1;});
else if(mode==='disconnect')disconnect().catch(()=>{process.exitCode=1;});
else if(mode==='rules')process.stdout.write(policy().rules);
else if(mode==='serve')serve().catch(e=>{console.error(e.message);process.exit(1);});
else if(mode==='baseline'||mode==='filtered')probe(mode==='filtered').catch(e=>{console.error(e.message);process.exitCode=1;});
else throw Error('invalid validation mode');

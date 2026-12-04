'use strict';
// Only called by the disposable CI namespace script. No external sockets.
const assert=require('node:assert/strict');
const net=require('node:net');
const dgram=require('node:dgram');
const {writeFileSync}=require('node:fs');
const {networkInterfaces}=require('node:os');
const {compileEgressPolicy}=require('../apps/api/src/source-egress-policy.cjs');
const allowed='93.184.216.34',other='93.184.216.35',lan='10.20.30.1',metadata='169.254.169.254',gateway='198.18.0.1',v6='fd42:504::1';
const [mode,arg]=process.argv.slice(2);
const policy=()=>compileEgressPolicy([{host:'article.example.org',addresses:[allowed]}]);
function listen(server,port,host){
 return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
}
async function serve(){
 assert.ok(networkInterfaces().lo.some(r=>r.address===allowed));
 const servers=[];
 for(const [host,port] of [[allowed,443],[other,443],[lan,443],[metadata,443],[gateway,443],[allowed,80],[allowed,5432],[allowed,53],[v6,443]]){
  const server=net.createServer(socket=>{socket.on('error',()=>{});socket.end('fixture');});
  await listen(server,port,host);servers.push(server);
 }
 const udp=dgram.createSocket('udp4');
 udp.on('message',(_msg,r)=>udp.send(Buffer.from('fixture'),r.port,r.address));
 await new Promise((resolve,reject)=>{udp.once('error',reject);udp.bind(53,allowed,resolve);});
 writeFileSync(arg,'ready',{mode:0o600});
}
function tcp(host,port){
 return new Promise(resolve=>{
  const socket=net.connect({host,port});let done=false;
  const finish=value=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve(value);};
  const timer=setTimeout(()=>finish(false),700);
  socket.once('data',data=>finish(data.toString()==='fixture'));
  socket.once('error',()=>finish(false));
  socket.once('end',()=>finish(false));
 });
}
function udp(){
 return new Promise(resolve=>{
  const socket=dgram.createSocket('udp4');let done=false;
  const finish=value=>{if(done)return;done=true;clearTimeout(timer);socket.close();resolve(value);};
  const timer=setTimeout(()=>finish(false),700);
  socket.once('message',data=>finish(data.toString()==='fixture'));
  socket.once('error',()=>finish(false));
  socket.send(Buffer.from('fixture'),53,allowed);
 });
}
async function probe(){
 assert.ok(networkInterfaces()['egress-client']);
 assert.equal(process.getuid()===0,false,'probe must not run as root');
 const filtered=arg==='filtered';
 assert.ok(filtered||arg==='unfiltered');
 assert.equal(await tcp(allowed,443),true,'approved IPv4 HTTPS port reachable');
 for(const [host,port] of [[other,443],[lan,443],[metadata,443],[gateway,443],[allowed,80],[allowed,5432],[allowed,53],[v6,443]])
  assert.equal(await tcp(host,port),!filtered,'unexpected TCP reachability '+host+':'+port);
 assert.equal(await udp(),!filtered,'unexpected DNS-port UDP reachability');
 const p=policy();
 assert.deepEqual(await p.resolveHost('article.example.org'),[{address:allowed,family:4}]);
 await assert.rejects(p.resolveHost('other.example.org'),/source_egress_host_denied/);
 console.log('SOURCE-04b2d3c '+arg+' PASS');
}
if(mode==='rules')process.stdout.write(policy().rules);
else if(mode==='serve')serve().catch(e=>{console.error(e.message);process.exit(1);});
else if(mode==='probe')probe().catch(e=>{console.error(e.message);process.exitCode=1;});
else throw Error('invalid fixture mode');

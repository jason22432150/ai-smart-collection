'use strict';
// 觸發 Origin CI：此檔在 baseline inputs 內，空提交不會選到 job。
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
const {createPublicWebTransport,publicAddress}=require('../apps/api/src/source-https.cjs');
const host='https://article.example.org';
const good={address:'93.184.216.34',family:4};
test('conservative public IPv4 and IPv6 policy',()=>{
 for(const a of ['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','172.30.239.2','192.0.0.1','192.0.2.1','192.168.1.1','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','240.0.0.1','255.255.255.255'])assert.equal(publicAddress(a,4),false,a);
 for(const a of ['::','::1','::ffff:93.184.216.34','64:ff9b::a00:1','fc00::1','fe80::1','ff02::1','2001::1','2001:db8::1','2002:a00:1::1','3fff::1','fe80::1%eth0'])assert.equal(publicAddress(a,6),false,a);
 assert.equal(publicAddress(good.address,4),true);
 assert.equal(publicAddress('2606:4700:4700::1111',6),true);
 assert.equal(publicAddress(good.address,6),false);
});
function fixture(responses,{records=[good],resolver}={}){
 const seen=[],dns=[];
 const fetch=createPublicWebTransport({
  resolveHost:async(h,o)=>{dns.push(h);assert.equal(o.all,true);return resolver?resolver(dns.length):records;},
  send(url,options,callback){
   const config=responses[seen.length]??{};
   seen.push({url:url.href,options});
   assert.equal(options.method,'GET');assert.equal(options.agent,false);
   assert.equal(options.rejectUnauthorized,true);assert.equal(options.autoSelectFamily,false);
   assert.equal(options.servername,url.hostname);
   assert.equal(options.headers['Accept-Encoding'],'identity');
   assert.deepEqual(Object.keys(options.headers).sort(),['Accept','Accept-Encoding','User-Agent'].sort());
   let address;
   options.lookup(url.hostname,{},(error,a,family)=>{assert.ifError(error);address=a;assert.equal(family,options.family);});
   const req=new EventEmitter();
   req.destroy=()=>{};
   req.end=()=>queueMicrotask(()=>{
    if(config.error){req.emit('error',Error('private failure detail'));return;}
    const body=config.body??[Buffer.from('hello')];
    const res=Readable.from(body);
    res.statusCode=config.status??200;res.headers=config.headers??{'content-type':'text/html; charset=utf-8'};
    res.socket={remoteAddress:config.peer??address};res.complete=config.complete??true;
    callback(res);
   });
   return req;
  }
 });
 return {fetch,seen,dns};
}
test('only public HTTPS WEB candidates, no external calls on blocked target',async()=>{
 const f=fixture([]);
 for(const url of ['http://article.example.org','https://127.1','https://router.local','https://article.example.org:8443','https://a:b@article.example.org','https://youtube.com/watch?v=1','https://instagram.com/p/a','https://article.example.org/ bad','file:///etc/passwd'])await assert.rejects(f.fetch(url),{message:'source_target_blocked'});
 assert.equal(f.dns.length,0);assert.equal(f.seen.length,0);
});
test('mixed, malformed or empty DNS results fail before connection',async()=>{
 for(const records of [[],[good,{address:'10.0.0.1',family:4}],[good,{address:'::1',family:6}],[{address:good.address,family:6}],Array(65).fill(good)]){
  const f=fixture([],{records});await assert.rejects(f.fetch(host),{message:'source_dns_blocked'});assert.equal(f.seen.length,0);
 }
});
test('pins validated addresses and retains TLS hostname, bounded HTML response',async()=>{
 const f=fixture([{}]);const result=await f.fetch(host+'/article?x=1#ignored');
 assert.equal(result.body.toString(),'hello');assert.equal(result.contentType,'text/html');
 assert.equal(result.finalUrl,host+'/article?x=1');assert.equal(result.redirects,0);
 assert.equal(f.seen.length,1);assert.equal(f.dns.length,1);
 const v=fixture([{}],{records:[{address:'2606:4700:4700::1111',family:6}]});
 assert.equal((await v.fetch(host)).body.toString(),'hello');
 const mismatch=fixture([{peer:'10.0.0.2'}]);await assert.rejects(mismatch.fetch(host),{message:'source_peer_mismatch'});
});
test('same-origin redirects revalidate DNS, cross-origin and downgrade rejected',async()=>{
 const red=location=>({status:302,headers:{location}});
 const f=fixture([red('/next'),{}]);assert.equal((await f.fetch(host)).redirects,1);assert.equal(f.dns.length,2);
 const rebind=fixture([red('/next')],{resolver:n=>n===1?[good]:[{address:'127.0.0.1',family:4}]});
 await assert.rejects(rebind.fetch(host),{message:'source_dns_blocked'});assert.equal(rebind.seen.length,1);
 for(const location of ['https://other.example.org/','http://article.example.org/','https://127.0.0.1/','//youtube.com/','https://user@article.example.org/','/ bad']){
  const x=fixture([red(location)]);await assert.rejects(x.fetch(host));assert.equal(x.seen.length,1);
 }
 const loop=fixture([red('/a'),red('/b'),red('/c')]);await assert.rejects(loop.fetch(host),{message:'source_redirect_limit'});assert.equal(loop.seen.length,3);
});
test('rejects nontext, compression, oversize, partial and connection errors',async()=>{
 for(const [config,message] of [
  [{headers:{'content-type':'image/png'}},'source_type_blocked'],
  [{headers:{'content-type':'text/html','content-encoding':'gzip'}},'source_encoding_blocked'],
  [{headers:{'content-type':'text/html','content-length':'1048577'}},'source_body_limit'],
  [{body:[Buffer.alloc(1048576),Buffer.from('x')]},'source_body_limit'],
  [{complete:false},'source_response_failed'],
  [{headers:{'content-type':'text/html','content-length':'7'}},'source_response_failed'],
  [{status:403},'source_http_status'],[{error:true},'source_connection_failed']
 ]){const f=fixture([config]);await assert.rejects(f.fetch(host),{message});}
});
test('DNS failures are sanitized',async()=>{
 const f=fixture([],{resolver:()=>{throw Error('private DNS details');}});
 await assert.rejects(f.fetch(host),{message:'source_dns_failed'});assert.equal(f.seen.length,0);
});

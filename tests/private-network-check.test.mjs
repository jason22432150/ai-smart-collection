import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {overlaps,inspectOverlap,diagnose,probeHttps} from '../scripts/private-network-check.mjs';
const summary={apiOrigin:'https://api.collection-demo.net',webOrigin:'https://web.collection-demo.net'};
const own={Id:'a'.repeat(64),Name:'ai-smart-collection-private_ingress',Internal:true,Driver:'bridge',Labels:{'com.docker.compose.project':'ai-smart-collection-private','com.docker.compose.network':'ingress'},IPAM:{Config:[{Subnet:'172.30.239.0/28'}]}};
test('IPv4 overlap handles CIDR boundaries and broad VPN routes',()=>{
 assert.equal(overlaps('172.30.239.0/28','172.30.0.0/16'),true);
 assert.equal(overlaps('172.30.239.0/28','172.30.239.15/32'),true);
 assert.equal(overlaps('172.30.239.0/28','172.30.239.16/28'),false);
 assert.throws(()=>overlaps('172.30.239.0/28','300.1.1.1/16'));
});
test('own exact ingress and its routes allowed, other network and host route blocked',()=>{
 assert.equal(inspectOverlap([own],[{dst:'default'},{dst:'172.30.239.0/28',dev:'br-aaaaaaaaaaaa'},{dst:'172.30.239.1',dev:'br-aaaaaaaaaaaa'}]).clear,true);
 assert.equal(inspectOverlap([{Id:'c'.repeat(64),Name:'host',Driver:'host',IPAM:{Config:null}},{Id:'d'.repeat(64),Name:'none',Driver:'null',IPAM:{Config:[]}}],[]).clear,true);
 const foreign={...own,Id:'b'.repeat(64),Name:'other',Labels:{}};
 const r=inspectOverlap([own,foreign],[{dst:'172.30.0.0/16',dev:'wg0'}]);
 assert.equal(r.clear,false);assert.equal(r.conflicts.length,2);
 assert.equal(inspectOverlap([{...own,Internal:false}],[]).clear,false);
 assert.equal(inspectOverlap([own],[{dst:'172.30.0.0/16',dev:'br-aaaaaaaaaaaa'}]).clear,false);
});
test('preflight only resolves configured hosts and inspects network',async()=>{
 const seen=[];
 const r=await diagnose(summary,{resolveHost:async h=>{seen.push(h);return [{address:'192.0.2.10',family:4}];},inspect:()=>({clear:true}),probe:()=>assert.fail('unexpected live probe')});
 assert.equal(r.ready,true);assert.equal(r.https,null);assert.equal(r.externalReachabilityVerified,false);
 assert.deepEqual(seen.sort(),['api.collection-demo.net','web.collection-demo.net']);
});
test('live checks exact unauthenticated endpoints, cache policy and no credentials',async()=>{
 const calls=[];
 const opts={live:true,resolveHost:async()=>[{address:'192.0.2.10',family:4}],inspect:()=>({clear:true}),probe:async(url,headers)=>{
  calls.push({url,headers});const p=new URL(url).pathname;
  return {reachable:true,status:p==='/'?200:p==='/health'?404:401,noStore:p==='/api/web/session'};
 }};
 const r=await diagnose(summary,opts);assert.equal(r.ready,true);assert.equal(calls.length,4);
 assert.deepEqual(calls.find(v=>v.url.endsWith('/api/web/session')).headers,{'X-Smart-Collection-Web':'1'});
 assert.ok(calls.every(v=>Object.keys(v.headers).every(k=>k==='X-Smart-Collection-Web')));
 assert.equal((await diagnose(summary,{...opts,probe:async()=>({reachable:true,status:302,noStore:true})})).ready,false);
 assert.equal((await diagnose(summary,{...opts,probe:async()=>({reachable:true,status:401,noStore:false})})).https.webUnauthorized.passed,false);
});
test('DNS failure or unavailable network inventory never reports ready',async()=>{
 const r=await diagnose(summary,{live:true,resolveHost:async()=>{throw Error('fixture');},inspect:()=>{throw Error('fixture');},probe:()=>assert.fail()});
 assert.equal(r.ready,false);assert.equal(r.network.unavailable,true);assert.equal(r.dns.api.resolved,false);
 assert.ok(Object.values(r.https).every(v=>!v.passed));
});
test('HTTPS probe enforces certificate verification, sends GET once, does not follow redirect',async()=>{
 let count=0;
 const res=await probeHttps(summary.apiOrigin+'/api/v1/me',{},(target,options,callback)=>{
  count++;assert.equal(target.origin,summary.apiOrigin);assert.equal(options.method,'GET');assert.equal(options.rejectUnauthorized,true);assert.equal(options.agent,false);
  const req=new EventEmitter();req.destroy=()=>{};req.end=()=>callback({statusCode:302,headers:{location:'https://other.invalid'},destroy(){}});
  return req;
 });
 assert.equal(count,1);assert.equal(res.status,302);
 await assert.rejects(probeHttps('http://example.com'),/invalid_probe_target/);
});

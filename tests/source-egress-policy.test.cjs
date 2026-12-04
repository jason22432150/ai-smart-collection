'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compileEgressPolicy}=require('../apps/api/src/source-egress-policy.cjs');
test('static host mapping never falls back to system DNS',async()=>{
 const input=[{host:'article.example.org',addresses:['93.184.216.34']},{host:'other.example.org',addresses:['93.184.216.35']}];
 const p=compileEgressPolicy(input);
 input[0].addresses[0]='127.0.0.1';
 assert.deepEqual(await p.resolveHost('article.example.org'),[{address:'93.184.216.34',family:4}]);
 const r=await p.resolveHost('article.example.org');r[0].address='10.0.0.1';
 assert.equal((await p.resolveHost('article.example.org'))[0].address,'93.184.216.34');
 await assert.rejects(p.resolveHost('unknown.example.org'),/source_egress_host_denied/);
 assert.match(p.rules,/elements = \{ 93\.184\.216\.34, 93\.184\.216\.35 \}/);
 assert.match(p.rules,/ip daddr @allowed_v4 tcp dport 443 ct state \{ new, established \} accept/);
 assert.equal((p.rules.match(/policy drop/g)||[]).length,3);
 assert.doesNotMatch(p.rules,/flush ruleset|udp|ip6|iifname|oifname/);
});
test('reject unsafe address, nonweb hostname, ranges and malformed inputs',()=>{
 const base={host:'article.example.org',addresses:['93.184.216.34']};
 for(const entry of [
  {...base,addresses:['127.0.0.1']},{...base,addresses:['169.254.169.254']},
  {...base,addresses:['10.0.0.1']},{...base,addresses:['192.168.1.1']},
  {...base,addresses:['93.184.216.0/24']},{...base,addresses:['2606:4700:4700::1111']},
  {...base,addresses:['93.184.216.34','93.184.216.34']},{...base,addresses:[]},
  {...base,addresses:['93.184.216.34; accept']},{...base,host:'localhost'},
  {...base,host:'youtube.com'},{...base,host:'Article.example.org'},
  {...base,host:'article.example.org:443'},{...base,host:'article.example.org.'},
  {...base,host:'article.example.org\n'},{...base,port:443}
 ])assert.throws(()=>compileEgressPolicy([entry]),/invalid_egress_policy/);
 for(const v of [null,[],[base,base],Array(33).fill(base)])assert.throws(()=>compileEgressPolicy(v),/invalid_egress_policy/);
});

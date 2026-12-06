'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {render,renderV2}=require('../infra/gpu/source-ai-firewall-policy.cjs');
const config={address:'192.168.250.1',workerAddress:'192.168.250.2',iface:'gpuin0',tlsPort:'18443',upstreamPort:'18080'};
test('render limits dedicated ports without changing unrelated traffic',()=>{
 const text=render(config);
 assert.equal(text,'table inet source_ai_gpu {\n  chain gpu_input {\n    type filter hook input priority -10; policy accept;\n    iifname != "lo" tcp dport 18080 counter drop\n    iifname "gpuin0" ip saddr 192.168.250.2 ip daddr 192.168.250.1 tcp dport 18443 counter accept\n    tcp dport 18443 counter drop\n  }\n}\n');
 assert.doesNotMatch(text,/flush|delete|policy drop/);
});
test('reject invalid, public, ambiguous and injected values',()=>{
 for(const patch of [{address:'8.8.8.8'},{workerAddress:'172.32.0.1'},{workerAddress:config.address},{workerAddress:'192.168.250.0/24'},{address:'::1'},{iface:'lo'},{iface:'gpuin0"; flush ruleset'},{iface:'a'.repeat(16)},{tlsPort:'443'},{tlsPort:'65536'},{tlsPort:'018443'},{upstreamPort:'18443'},{upstreamPort:'22'},{upstreamPort:'18080; drop'}])assert.throws(()=>render({...config,...patch}),/invalid_gpu_firewall_policy/);
});

const v2={...config,version:2,proxyUid:'1234'};
const expectedV2=render(config).slice(0,-2)+[
 '  chain gpu_output {',
 '    type filter hook output priority -10; policy accept;',
 '    meta skuid 1234 jump gpu_proxy_egress',
 '  }',
 '  chain gpu_proxy_egress {',
 '    oifname "lo" ip saddr 127.0.0.1 ip daddr 127.0.0.1 tcp dport 18080 ct direction original ct state { new, established } ct original ip saddr 127.0.0.1 ct original ip daddr 127.0.0.1 ct original proto-dst 18080 counter accept',
 '    oifname "gpuin0" ip saddr 192.168.250.1 ip daddr 192.168.250.2 tcp sport 18443 ct direction reply ct state established ct original ip saddr 192.168.250.2 ct original ip daddr 192.168.250.1 ct original proto-dst 18443 counter accept',
 '    counter drop',
 '  }',
 '}',
 ''
].join('\n');
test('v2 exact candidate snapshot, dedicated UID dispatch, narrow accepts and terminal drop',()=>{
 const actual=renderV2(v2);
 assert.equal(actual,expectedV2);
 assert.equal(renderV2({...v2}),actual);
 assert.equal(render(v2),render(config)); // old API remains byte-identical, not version dispatch
 assert.doesNotMatch(actual,/flush|delete|policy drop|related/);
 assert.equal(actual.match(/hook output/g).length,1);
});
test('v2 requires explicit version and canonical non-root numeric UID',()=>{
 for(const version of [undefined,1,3,'2',null])assert.throws(()=>renderV2({...v2,version}),/invalid_gpu_firewall_policy/);
 for(const proxyUid of [undefined,null,0,1234,'','0','00','01234','-1','+1','1.0','1e3','65534','4294967295','4294967296','99999999999','1234 ','1234\n','1234; flush ruleset','source-ai-gpu'])assert.throws(()=>renderV2({...v2,proxyUid}),/invalid_gpu_firewall_policy/);
 for(const proxyUid of ['1','4294967294'])assert.match(renderV2({...v2,proxyUid}),new RegExp('meta skuid '+proxyUid+' jump'));
});
test('v2 also rejects unsafe ingress values',()=>{
 for(const patch of [{address:'8.8.8.8'},{workerAddress:config.address},{workerAddress:'::1'},{iface:'lo'},{iface:'gpuin0"; flush ruleset'},{tlsPort:'443'},{upstreamPort:'18443'},{upstreamPort:'18080; drop'}])assert.throws(()=>renderV2({...v2,...patch}),/invalid_gpu_firewall_policy/);
});
test('CLI requires explicit v2 flag and UID; v1 output remains identical',()=>{
 const {spawnSync}=require('node:child_process');
 const file=require.resolve('../infra/gpu/source-ai-firewall-policy.cjs');
 const args=[config.address,config.workerAddress,config.iface,config.tlsPort,config.upstreamPort];
 const run=(...a)=>spawnSync(process.execPath,[file,...a],{encoding:'utf8',timeout:5000});
 const old=run('--render',...args);
 assert.equal(old.status,0);assert.equal(old.stdout,render(config));
 const preview=run('--render-v2',...args,v2.proxyUid);
 assert.equal(preview.status,0);assert.equal(preview.stdout,expectedV2);
 for(const a of [['--render',...args,v2.proxyUid],['--render-v2',...args],['--render-v2',...args,'0'],['--render-v2',...args,'1234','extra']]){
  const result=run(...a);
  assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/invalid_gpu_firewall_policy/);
 }
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {render}=require('../infra/gpu/source-ai-firewall-policy.cjs');
const config={address:'192.168.250.1',workerAddress:'192.168.250.2',iface:'gpuin0',tlsPort:'18443',upstreamPort:'18080'};
test('render limits dedicated ports without changing unrelated traffic',()=>{
 const text=render(config);
 assert.equal(text,'table inet source_ai_gpu {\n  chain gpu_input {\n    type filter hook input priority -10; policy accept;\n    iifname != "lo" tcp dport 18080 counter drop\n    iifname "gpuin0" ip saddr 192.168.250.2 ip daddr 192.168.250.1 tcp dport 18443 counter accept\n    tcp dport 18443 counter drop\n  }\n}\n');
 assert.doesNotMatch(text,/flush|delete|policy drop/);
});
test('reject invalid, public, ambiguous and injected values',()=>{
 for(const patch of [{address:'8.8.8.8'},{workerAddress:'172.32.0.1'},{workerAddress:config.address},{workerAddress:'192.168.250.0/24'},{address:'::1'},{iface:'lo'},{iface:'gpuin0"; flush ruleset'},{iface:'a'.repeat(16)},{tlsPort:'443'},{tlsPort:'65536'},{tlsPort:'018443'},{upstreamPort:'18443'},{upstreamPort:'22'},{upstreamPort:'18080; drop'}])assert.throws(()=>render({...config,...patch}),/invalid_gpu_firewall_policy/);
});

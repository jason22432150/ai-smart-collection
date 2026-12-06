'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {audit}=require('../infra/gpu/source-ai-firewall-audit.cjs');
const cfg={address:'192.168.250.1',workerAddress:'192.168.250.2',iface:'gpuin0',tlsPort:'18443',upstreamPort:'18080'};
const empty={nftables:[]};
function probe(patch={}){
 const calls=[];
 const responses={
  ip:{status:0,stdout:JSON.stringify([{ifname:'gpuin0',flags:['UP','BROADCAST'],addr_info:[{family:'inet',local:'192.168.250.1'}]}])},
  route:{status:0,stdout:JSON.stringify([{dst:'192.168.250.2',dev:'gpuin0',prefsrc:'192.168.250.1'}])},
  nft:{status:0,stdout:JSON.stringify(empty)},
  ufw:{status:0,stdout:'Status: inactive\n'},
  firewalld:{status:127,stdout:''},
  iptables:{status:0,stdout:'iptables v1.8.10 (nf_tables)\n'},
  ss:{status:0,stdout:'LISTEN 0 4096 127.0.0.1:18080 0.0.0.0:*\n'},
  docker:{status:127,stdout:''}
 };
 Object.assign(responses,patch);
 return {platform:'linux',calls,command(name,args){calls.push([name,args]);return name==='ip'&&args[1]==='route'?responses.route:responses[name];}};
}
test('clean host is only ready for operator review and can never self-apply',()=>{
 const p=probe(),r=audit(cfg,p);
 assert.equal(r.status,'READY_FOR_OPERATOR_REVIEW');
 assert.equal(r.readyForOperatorReview,true);
 assert.equal(r.applyAllowed,false);
 assert.equal(r.checks.bind_interface,'pass');
 assert.equal(r.checks.worker_return_route,'pass');
 assert.equal(r.checks.upstream_loopback_only,'pass');
 assert.equal(r.manualReviewRequired,true);
 assert.ok(p.calls.every(([name])=>!['nftApply','nftFile','systemctlStart','iptablesRestore'].includes(name)));
});
test('rejects an existing dedicated nftables table without overwriting it',()=>{
 const p=probe({nft:{status:0,stdout:JSON.stringify({nftables:[{table:{family:'inet',name:'source_ai_gpu'}}]})}});
 const r=audit(cfg,p);
 assert.equal(r.status,'BLOCKED');
 assert.ok(r.findings.some(x=>x.code==='dedicated_table_exists'));
 assert.equal(r.applyAllowed,false);
});
test('flags existing input base chains and rules for manual review',()=>{
 const nft={nftables:[
  {chain:{family:'inet',table:'filter',name:'input',type:'filter',hook:'input',prio:0,policy:'drop'}},
  {rule:{family:'inet',table:'filter',chain:'input',expr:[{match:{left:{payload:{protocol:'tcp',field:'dport'}},op:'==',right:22}},{drop:null}]}}
 ]};
 const r=audit(cfg,probe({nft:{status:0,stdout:JSON.stringify(nft)}}));
 assert.equal(r.status,'REVIEW_REQUIRED');
 assert.ok(r.findings.some(x=>x.code==='existing_input_firewall'));
});
test('flags UFW and firewalld as integration review requirements',()=>{
 const r=audit(cfg,probe({ufw:{status:0,stdout:'Status: active\n\nTo                         Action      From\n--                         ------      ----\n18443/tcp                  ALLOW       192.168.250.2\n'},firewalld:{status:0,stdout:'running\n'}}));
 assert.equal(r.status,'REVIEW_REQUIRED');
 assert.ok(r.findings.some(x=>x.code==='ufw_active'));
 assert.ok(r.findings.some(x=>x.code==='firewalld_active'));
});
test('flags legacy iptables INPUT rules and target port rules',()=>{
 const r=audit(cfg,probe({
  iptables:{status:0,stdout:'iptables v1.8.9 (legacy)\n'},
  iptablesSave:{status:0,stdout:'*filter\n:INPUT DROP [0:0]\n-A INPUT -p tcp --dport 18443 -j DROP\nCOMMIT\n'},
  ip6tablesSave:{status:0,stdout:'*filter\n:INPUT ACCEPT [0:0]\nCOMMIT\n'}
 }));
 assert.equal(r.status,'REVIEW_REQUIRED');
 assert.ok(r.findings.some(x=>x.code==='legacy_input_rules'));
 assert.ok(r.findings.some(x=>x.code==='legacy_target_port_rules'));
});
test('flags a legacy INPUT DROP default policy even without explicit rules',()=>{
 const r=audit(cfg,probe({
  iptables:{status:0,stdout:'iptables v1.8.9 (legacy)\n'},
  iptablesSave:{status:0,stdout:'*filter\n:INPUT DROP [0:0]\nCOMMIT\n'},
  ip6tablesSave:{status:0,stdout:'*filter\n:INPUT ACCEPT [0:0]\nCOMMIT\n'}
 }));
 assert.equal(r.status,'REVIEW_REQUIRED');
 assert.ok(r.findings.some(x=>x.code==='legacy_input_rules'));
});
test('blocks TLS listeners and non-loopback upstream listeners',()=>{
 const r=audit(cfg,probe({ss:{status:0,stdout:'LISTEN 0 128 0.0.0.0:18443 0.0.0.0:*\nLISTEN 0 128 0.0.0.0:18080 0.0.0.0:*\n'}}));
 assert.equal(r.status,'BLOCKED');
 assert.ok(r.findings.some(x=>x.code==='tls_port_in_use'));
 assert.ok(r.findings.some(x=>x.code==='upstream_listener_not_loopback'));
});
test('blocks Docker published GPU ports',()=>{
 const r=audit(cfg,probe({docker:{status:0,stdout:'0.0.0.0:18443->18443/tcp, [::]:18443->18443/tcp\n'}}));
 assert.equal(r.status,'BLOCKED');
 assert.ok(r.findings.some(x=>x.code==='docker_published_port_conflict'));
});
test('blocks IPv6 Docker host bindings and published port ranges',()=>{
 const r=audit(cfg,probe({docker:{status:0,stdout:':::18442-18444->18442-18444/tcp, [::]:18079-18081->18079-18081/tcp\n'}}));
 assert.equal(r.status,'BLOCKED');
 assert.ok(r.findings.some(x=>x.code==='docker_published_port_conflict'));
});
test('fails closed when Docker reports an unparseable published port',()=>{
 const r=audit(cfg,probe({docker:{status:0,stdout:'unexpected-host-binding->18443/tcp\n'}}));
 assert.equal(r.status,'INCOMPLETE');
 assert.equal(r.checks.docker_published_ports,'unknown');
 assert.ok(r.findings.some(x=>x.code==='docker_published_ports_unparsed'));
});
test('blocks mismatched return route and interface address',()=>{
 const r=audit(cfg,probe({
  ip:{status:0,stdout:JSON.stringify([{ifname:'gpuin0',flags:['UP'],addr_info:[{family:'inet',local:'192.168.250.9'}]}])},
  route:{status:0,stdout:JSON.stringify([{dst:'192.168.250.2',dev:'eth0',prefsrc:'192.168.250.9'}])}
 }));
 assert.equal(r.status,'BLOCKED');
 assert.ok(r.findings.some(x=>x.code==='bind_interface_mismatch'));
 assert.ok(r.findings.some(x=>x.code==='worker_return_route_mismatch'));
});
test('fails closed when ruleset or listener inspection is unavailable',()=>{
 const r=audit(cfg,probe({nft:{status:1,stdout:''},ss:{status:1,stdout:''}}));
 assert.equal(r.status,'INCOMPLETE');
 assert.equal(r.readyForOperatorReview,false);
 assert.ok(r.findings.some(x=>x.code==='nftables_unavailable'));
 assert.ok(r.findings.some(x=>x.code==='listener_inspection_unavailable'));
});
test('rejects unsafe or ambiguous arguments',()=>{
 for(const patch of [{address:'8.8.8.8'},{workerAddress:'192.168.250.1'},{iface:'gpuin0;flush'},{iface:'a'.repeat(16)},{tlsPort:'22'},{tlsPort:'018443'},{upstreamPort:'18080;drop'}])assert.throws(()=>audit({...cfg,...patch},probe()),/invalid_gpu_firewall_audit_arguments/);
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {audit,auditV2}=require('../infra/gpu/source-ai-firewall-audit.cjs');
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

const v2={...cfg,version:2,proxyUid:'61001'};
const passwd='source-ai-gpu:x:61001:61002::/nonexistent:/usr/sbin/nologin\n';
const group='source-ai-gpu:x:61002:\n';
function v2Probe(patch={}){
 const base=probe(patch.base);
 const responses={
  'getent passwd source-ai-gpu':{status:0,stdout:passwd},
  'getent passwd 61001':{status:0,stdout:passwd},
  'getent passwd':{status:0,stdout:'root:x:0:0:root:/root:/bin/bash\n'+passwd},
  'getent group source-ai-gpu':{status:0,stdout:group},
  'getent group 61002':{status:0,stdout:group},
  'getent group':{status:0,stdout:'root:x:0:\n'+group},
  'ps -eo ruid=,euid=,suid=,fuid=,pid=':{status:0,stdout:'0 0 0 0 1\n1000 1000 1000 1000 100\n'},
  'ip -j route get 192.168.250.2 from 192.168.250.1 uid 61001':{status:0,stdout:JSON.stringify([{dst:cfg.workerAddress,from:cfg.address,dev:cfg.iface,uid:61001}])},
  ...patch.responses
 };
 return {platform:'linux',calls:base.calls,command(name,args){
  const key=[name,...args].join(' ');
  if(Object.hasOwn(responses,key)){base.calls.push([name,args]);return responses[key];}
  return base.command(name,args);
 }};
}
test('v2 requires exact identity, no live UID processes, direct route and clean ruleset; never applies',()=>{
 const p=v2Probe(),r=auditV2(v2,p);
 assert.equal(r.status,'READY_FOR_OPERATOR_REVIEW');
 assert.equal(r.policyVersion,2);assert.equal(r.proxyUid,'61001');
 assert.equal(r.applyAllowed,false);assert.equal(r.manualReviewRequired,true);
 for(const k of ['proxy_identity','proxy_uid_idle','proxy_uid_return_route','existing_egress_interactions'])assert.equal(r.checks[k],'pass');
 assert.equal(p.calls.filter(([name])=>name==='nft').length,1);
 const old=probe();audit(cfg,old);assert.ok(old.calls.every(([name])=>!['getent','ps'].includes(name)));
});
test('v2 detects duplicate or changed UID and shared group, unsafe shell and explicit group members',()=>{
 const patches=[
  {'getent passwd':{status:0,stdout:passwd+'duplicate:x:61001:61003::/nonexistent:/usr/sbin/nologin\n'}},
  {'getent passwd':{status:0,stdout:passwd+'other:x:61003:61002::/nonexistent:/usr/sbin/nologin\n'}},
  {'getent passwd source-ai-gpu':{status:0,stdout:passwd.replace('61001','61003')}},
  {'getent passwd source-ai-gpu':{status:0,stdout:passwd.replace('/usr/sbin/nologin','/bin/bash')}},
  {'getent group source-ai-gpu':{status:0,stdout:group.trimEnd()+'other\n'}},
  {'getent group':{status:0,stdout:group+'duplicate:x:61002:\n'}}
 ];
 for(const responses of patches){
  const r=auditV2(v2,v2Probe({responses}));
  assert.equal(r.status,'BLOCKED');assert.equal(r.checks.proxy_identity,'blocked');
 }
});
test('v2 fails closed for missing identity, malformed enumeration or inaccessible process list',()=>{
 for(const responses of [
  {'getent passwd 61001':{status:2,stdout:''}},
  {'getent passwd':{status:0,stdout:'unparseable\n'}},
  {'ps -eo ruid=,euid=,suid=,fuid=,pid=':{status:126,stdout:''}}
 ]){
  const r=auditV2(v2,v2Probe({responses}));assert.equal(r.status,'INCOMPLETE');assert.equal(r.readyForOperatorReview,false);
 }
});
test('v2 refuses any visible real, effective, saved or filesystem UID match',()=>{
 for(let i=0;i<4;i++){
  const cols=['1000','1000','1000','1000','123'];cols[i]='61001';
  const r=auditV2(v2,v2Probe({responses:{'ps -eo ruid=,euid=,suid=,fuid=,pid=':{status:0,stdout:cols.join(' ')+'\n'}}}));
  assert.equal(r.status,'BLOCKED');assert.equal(r.checks.proxy_uid_idle,'blocked');
 }
});
test('v2 requires reviewed direct source route for the pinned UID',()=>{
 const key='ip -j route get 192.168.250.2 from 192.168.250.1 uid 61001';
 for(const patch of [{dev:'eth0'},{uid:61003},{from:'192.168.250.4'},{gateway:'192.168.250.254'},{type:'blackhole'}]){
  const route={dst:cfg.workerAddress,from:cfg.address,dev:cfg.iface,uid:61001,...patch};
  const r=auditV2(v2,v2Probe({responses:{[key]:{status:0,stdout:JSON.stringify([route])}}}));
  assert.equal(r.status,'BLOCKED');assert.equal(r.checks.proxy_uid_return_route,'blocked');
 }
});
test('v2 requires manual review of existing output, raw, NAT and indirect rules and legacy backend',()=>{
 for(const object of [
  {chain:{family:'inet',table:'f',name:'out',hook:'output',policy:'drop'}},
  {rule:{family:'ip',table:'raw',chain:'p',expr:[{notrack:null}]}},
  {rule:{family:'ip',table:'nat',chain:'p',expr:[{dnat:{addr:'192.168.250.9'}}]}},
  {rule:{family:'inet',table:'f',chain:'indirect',expr:[{drop:null}]}}
 ]){
  const r=auditV2(v2,v2Probe({base:{nft:{status:0,stdout:JSON.stringify({nftables:[object]})}}}));
  assert.equal(r.status,'REVIEW_REQUIRED');assert.equal(r.checks.existing_egress_interactions,'review');assert.equal(r.applyAllowed,false);
 }
 const legacy=auditV2(v2,v2Probe({base:{iptables:{status:0,stdout:'iptables v1.8.9 (legacy)'},iptablesSave:{status:0,stdout:''},ip6tablesSave:{status:0,stdout:''}}}));
 assert.equal(legacy.status,'REVIEW_REQUIRED');assert.equal(legacy.checks.legacy_egress_review,'review');
});
test('v2 validates arguments before inspecting the host',()=>{
 for(const patch of [{version:1},{proxyUid:'0'},{proxyUid:'61001;drop'},{proxyUid:61001}]){
  const p=v2Probe();assert.throws(()=>auditV2({...v2,...patch},p),/invalid_gpu_firewall_policy/);assert.equal(p.calls.length,0);
 }
});

const {auditV2Identity,auditV2Idle}=require('../infra/gpu/source-ai-firewall-audit.cjs');
test('V2 identity-only audit does not inspect the table or process-idle state',()=>{
 const p=v2Probe(),r=auditV2Identity(v2,p);
 assert.equal(r.checks.proxy_identity,'pass');assert.equal(r.proxyUid,v2.proxyUid);assert.equal(r.applyAllowed,false);
 assert.ok(p.calls.length>0&&p.calls.every(([name])=>name==='getent'));
 const drift=v2Probe({responses:{'getent passwd source-ai-gpu':{status:0,stdout:passwd.replace('61001','61003')}}});
 assert.equal(auditV2Identity(v2,drift).checks.proxy_identity,'blocked');
 const unavailable=v2Probe({responses:{'getent passwd 61001':{status:2,stdout:''}}});
 assert.equal(auditV2Identity(v2,unavailable).checks.proxy_identity,'unknown');
});
test('V2 idle-only audit inspects process UIDs independently of existing table',()=>{
 const p=v2Probe();
 assert.equal(auditV2Idle(v2,p).checks.proxy_uid_idle,'pass');
 assert.deepEqual(p.calls,[['ps',['-eo','ruid=,euid=,suid=,fuid=,pid=']]]);
 const busy=v2Probe({responses:{'ps -eo ruid=,euid=,suid=,fuid=,pid=':{status:0,stdout:'0 0 61001 0 99\n'}}});
 assert.equal(auditV2Idle(v2,busy).checks.proxy_uid_idle,'blocked');
 const unknown=v2Probe({responses:{'ps -eo ruid=,euid=,suid=,fuid=,pid=':{status:1,stdout:''}}});
 assert.equal(auditV2Idle(v2,unknown).checks.proxy_uid_idle,'unknown');
 for(const fn of [auditV2Identity,auditV2Idle]){
  const q=v2Probe();q.platform='darwin';
  assert.equal(fn(v2,q).findings[0].severity,'unknown');assert.equal(q.calls.length,0);
 }
});

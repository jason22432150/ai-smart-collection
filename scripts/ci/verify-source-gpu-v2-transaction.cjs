'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const [root,tmp,hostNet]=process.argv.slice(2);
assert.equal(process.getuid(),0);
assert.equal(process.platform,'linux');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.notEqual(fs.readlinkSync('/proc/self/ns/net'),hostNet);
for(const name of ['passwd','group','nsswitch.conf']){
 const a=fs.statSync(path.join(tmp,name)),b=fs.statSync('/etc/'+name);
 assert.equal(a.dev,b.dev);assert.equal(a.ino,b.ino);
}
const tx=require(path.join(root,'tests/source-ai-gpu-firewall-v2-transaction.support.cjs'));
const {renderV2}=require(path.join(root,'infra/gpu/source-ai-firewall-policy.cjs'));
const {auditV2,auditV2Identity,auditV2Idle}=require(path.join(root,'infra/gpu/source-ai-firewall-audit.cjs'));
const config={version:2,address:'192.168.250.1',workerAddress:'192.168.250.2',iface:'gpuin0',tlsPort:'18443',upstreamPort:'18080',proxyUid:'61001'};
const env={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'};
function run(file,args){
 const r=spawnSync(file,args,{encoding:'utf8',env,timeout:10000,maxBuffer:2*1024*1024});
 return {status:r.error||r.signal? (r.error?.code==='ENOENT'?127:126):r.status,stdout:r.stdout||'',stderr:r.stderr||''};
}
const binaries={ip:'/usr/sbin/ip',nft:'/usr/sbin/nft',ss:'/usr/bin/ss',getent:'/usr/bin/getent',ps:'/usr/bin/ps',iptables:'/usr/sbin/iptables',iptablesSave:'/usr/sbin/iptables-save',ip6tablesSave:'/usr/sbin/ip6tables-save'};
// Host manager/daemon visibility is intentionally substituted: these services
// are not namespace-local. All identity, process, route, listener and kernel
// nft probes are real. This is not a production host audit.
const probe={platform:'linux',command(name,args){
 if(['ufw','firewalld','docker'].includes(name))return {status:127,stdout:''};
 assert.ok(binaries[name],name);return run(binaries[name],args);
}};
const nft=args=>run('/usr/sbin/nft',args);
function ok(args){const r=nft(args);assert.equal(r.status,0,JSON.stringify({args,...r}));return r.stdout;}
const snapshot=()=>ok(['--stateless','list','table','inet','source_ai_gpu']);
const foreign=()=>ok(['--stateless','list','table','inet','ci_unrelated']);
const absent=()=>assert.equal(JSON.parse(ok(['--json','list','ruleset'])).nftables.some(x=>x.table?.family==='inet'&&x.table.name==='source_ai_gpu'),false);
const expected=tx.expectedSnapshotV2(config);
const policyHash=tx.sha(renderV2(config));
const stateDir=path.join(tmp,'state');
const identity=cfg=>auditV2Identity(cfg,probe),idle=cfg=>auditV2Idle(cfg,probe);
const preflight=cfg=>{const report=auditV2(cfg,probe);console.log('V2 fixture audit',JSON.stringify(report));return report;};
const deps={platform:'linux',uid:0,rootRequired:false,tempRoot:tmp,command:nft,auditV2Fn:preflight,identityV2Fn:identity,idleV2Fn:idle};
const apply=(dir=stateDir,d=deps)=>tx.applyV2Candidate({config,stateDir:dir,approvedPolicySha256:policyHash,confirmation:tx.CONFIRM_V2},d);
const status=(dir=stateDir,d=deps)=>tx.statusV2Candidate({stateDir:dir},d);
const restore=(dir=stateDir,d=deps)=>tx.restoreV2Candidate({stateDir:dir},d);
const rollback=(dir=stateDir,d=deps)=>tx.rollbackV2Candidate({stateDir:dir,confirmation:tx.CONFIRM_ROLLBACK_V2},d);
const journal=dir=>tx.validateJournal(JSON.parse(fs.readFileSync(path.join(dir,'transaction.json'),'utf8')),2);
const compare=()=>assert.equal(tx.normalizeSnapshot(snapshot()),expected);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
 const originalForeign=foreign();
 absent();
 assert.equal(identity(config).checks.proxy_identity,'pass');
 assert.equal(idle(config).checks.proxy_uid_idle,'pass');
 assert.equal(preflight(config).status,'READY_FOR_OPERATOR_REVIEW');
 const a=apply();assert.equal(a.status,'active');assert.equal(journal(stateDir).status,'active');compare();
 assert.equal(status().active,true);assert.equal(restore().alreadyActive,true);
 console.log('V2 real apply and named UID snapshot: PASS');
 // Change only the privately mounted passwd fixture to simulate UID drift.
 const passwd=path.join(tmp,'passwd'),original=fs.readFileSync(passwd,'utf8');
 try{
  fs.writeFileSync(passwd,original.replace('source-ai-gpu:x:61001:','source-ai-gpu:x:61003:'));
  assert.notEqual(identity(config).checks.proxy_identity,'pass');
  assert.equal(status().status,'identity_unverified');
  assert.throws(()=>restore(),/gpu_firewall_v2_identity_unverified/);
  assert.throws(()=>rollback(),/gpu_firewall_v2_identity_unverified/);
  compare();assert.equal(journal(stateDir).status,'active');
 }finally{fs.writeFileSync(passwd,original);}
 assert.equal(identity(config).checks.proxy_identity,'pass');
 // A real visible process using the pinned UID prevents rollback.
 const child=spawn('/usr/bin/setpriv',['--reuid=61001','--regid=61001','--clear-groups','--inh-caps=-all','--ambient-caps=-all','--bounding-set=-all','--no-new-privs','/usr/bin/sleep','60'],{env,stdio:'ignore'});
 const exited=once(child,'exit');
 try{
  for(let i=0;i<50&&idle(config).checks.proxy_uid_idle!=='blocked';i++)await sleep(100);
  assert.equal(idle(config).checks.proxy_uid_idle,'blocked');
  assert.throws(()=>rollback(),/gpu_firewall_v2_proxy_not_quiescent/);
  compare();
 }finally{child.kill('SIGTERM');await exited;}
 assert.equal(idle(config).checks.proxy_uid_idle,'pass');
 // Add a foreign rule to the approved table; deletion must be refused.
 ok(['add','rule','inet','source_ai_gpu','gpu_proxy_egress','counter','drop']);
 const drift=snapshot();
 assert.equal(status().status,'drift');
 assert.throws(()=>restore(),/gpu_firewall_restore_refused_existing_table/);
 assert.throws(()=>rollback(),/gpu_firewall_rollback_refused_drift/);
 assert.equal(snapshot(),drift);
 const rows=JSON.parse(ok(['--json','--handle','list','chain','inet','source_ai_gpu','gpu_proxy_egress'])).nftables.filter(x=>x.rule);
 const handle=rows.at(-1).rule.handle;assert.ok(Number.isInteger(handle));
 ok(['delete','rule','inet','source_ai_gpu','gpu_proxy_egress','handle',String(handle)]);compare();
 console.log('V2 real identity drift, busy UID and table drift refusal: PASS');
 // Simulate a lost runtime table, then restore via the candidate transaction.
 ok(['delete','table','inet','source_ai_gpu']);absent();
 assert.equal(status().status,'missing');
 assert.equal(restore().restored,true);compare();assert.equal(status().active,true);
 assert.equal(rollback().status,'rolled_back');absent();
 assert.equal(journal(stateDir).status,'rolled_back');
 assert.equal(status().status,'rolled_back');assert.equal(rollback().alreadyRolledBack,true);
 assert.throws(()=>restore(),/gpu_firewall_restore_requires_active_transaction/);
 assert.equal(foreign(),originalForeign);
 console.log('V2 real restore and rollback: PASS');
 // Introduce a table immediately before the real atomic commit, after the
 // last absence check. Exclusive creation must fail and preserve that table.
 const collisionDir=path.join(tmp,'collision-state');let collisionSnapshot;
 const collisionDeps={...deps,command(args){
  if(args[0]==='--file'){
   assert.equal(journal(collisionDir).status,'prepared');
   ok(['add','table','inet','source_ai_gpu']);
   ok(['add','chain','inet','source_ai_gpu','foreign_fixture']);
   collisionSnapshot=snapshot();
  }
  return nft(args);
 }};
 assert.throws(()=>apply(collisionDir,collisionDeps),/gpu_firewall_atomic_apply_failed/);
 assert.equal(journal(collisionDir).status,'recovery_required');
 assert.equal(snapshot(),collisionSnapshot);
 assert.equal(status(collisionDir).status,'drift');
 assert.throws(()=>rollback(collisionDir),/gpu_firewall_v2_rollback_requires_active_transaction/);
 assert.equal(snapshot(),collisionSnapshot);
 // Explicit fixture cleanup in this disposable namespace only.
 ok(['delete','table','inet','source_ai_gpu']);absent();
 assert.equal(foreign(),originalForeign);
 // Unknown post-commit inspection must retain the journal and not delete.
 const unknownDir=path.join(tmp,'unknown-state');let attempted=false;
 const unknownDeps={...deps,command(args){
  if(args[0]==='--file'){const result=nft(args);assert.equal(result.status,0,result.stderr);attempted=true;return result;}
  if(attempted&&args[0]==='--json')return {status:1,stdout:'',stderr:'fixture inspection failure'};
  return nft(args);
 }};
 assert.throws(()=>apply(unknownDir,unknownDeps),/gpu_firewall_v2_apply_state_unknown/);
 assert.equal(journal(unknownDir).status,'recovery_required');compare();
 assert.equal(status(unknownDir).status,'recovery_required');
 assert.throws(()=>restore(unknownDir),/gpu_firewall_restore_requires_active_transaction/);
 assert.throws(()=>rollback(unknownDir),/gpu_firewall_v2_rollback_requires_active_transaction/);
 compare();ok(['delete','table','inet','source_ai_gpu']);absent();
 assert.equal(foreign(),originalForeign);
 assert.equal(fs.existsSync(path.join(tmp,'source-ai-gpu-firewall.lock')),false);
 console.log('V2 real exclusive collision and uncertain outcome recovery: PASS');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

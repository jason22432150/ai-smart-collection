'use strict';
// Read-only host audit. This module never applies firewall rules or changes host state.
const {spawnSync}=require('node:child_process');
const {isIP}=require('node:net');
const fail=()=>Error('invalid_gpu_firewall_audit_arguments');
const privateIP=v=>typeof v==='string'&&isIP(v)===4&&(/^(10\.|192\.168\.)/.test(v)||/^172\.(1[6-9]|2\d|3[01])\./.test(v));
const ifaceName=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/.test(v)&&v!=='lo';
function validPort(v){return typeof v==='string'&&/^[1-9]\d{0,4}$/.test(v)&&Number(v)<=65535;}
const binaries={
 ip:'/usr/sbin/ip',nft:'/usr/sbin/nft',ss:'/usr/bin/ss',
 ufw:'/usr/sbin/ufw',firewalld:'/usr/bin/firewall-cmd',
 iptables:'/usr/sbin/iptables',iptablesSave:'/usr/sbin/iptables-save',ip6tablesSave:'/usr/sbin/ip6tables-save',
 docker:'/usr/bin/docker',getent:'/usr/bin/getent',ps:'/usr/bin/ps'
};
function command(name,args){
 const file=binaries[name];if(!file)throw Error('unknown_audit_command');
 const r=spawnSync(file,args,{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C',SYSTEMD_PAGER:'cat',DOCKER_CONFIG:'/nonexistent'}});
 if(process.env.SOURCE_AI_GPU_DEBUG_AUDIT==='1'&&['ufw','docker'].includes(name))
  console.error(JSON.stringify({auditCommand:name,file,args,status:r.status,error:r.error?.code||null,signal:r.signal||null,stdout:(r.stdout||'').slice(0,500),stderr:(r.stderr||'').slice(0,500)}));
 if(r.error?.code==='ENOENT')return {status:127,stdout:''};
 if(r.error||r.signal||r.status===null)return {status:126,stdout:''};
 return {status:r.status,stdout:r.stdout||''};
}
function parseJson(result){
 if(result.status!==0)throw Error('audit_command_unavailable');
 try{return JSON.parse(result.stdout);}catch{throw Error('audit_output_invalid');}
}
function includesNumber(value,target){
 if(typeof value==='number')return value===target;
 if(Array.isArray(value)){
  if(value.length===2&&value.every(Number.isInteger)&&target>=value[0]&&target<=value[1])return true;
  return value.some(v=>includesNumber(v,target));
 }
 if(value&&typeof value==='object')return Object.values(value).some(v=>includesNumber(v,target));
 return false;
}
function targetDport(expr,ports){
 if(!Array.isArray(expr))return [];
 const found=[];
 for(const item of expr){
  const m=item?.match;
  if(m?.left?.payload?.field==='dport'){
   for(const p of ports)if(includesNumber(m.right,p))found.push(p);
  }
 }
 return [...new Set(found)];
}
function endpointPort(value){
 if(typeof value!=='string')return null;
 const i=value.lastIndexOf(':');
 if(i<0||!/^(\d+)$/.test(value.slice(i+1)))return null;
 return {host:value.slice(0,i).replace(/^\[|\]$/g,''),port:Number(value.slice(i+1))};
}
function audit(config,probe={command,platform:process.platform}){
 const {address,workerAddress,iface,tlsPort,upstreamPort}=config||{};
 if(!privateIP(address)||!privateIP(workerAddress)||address===workerAddress||!ifaceName(iface)||!validPort(tlsPort)||!validPort(upstreamPort)||Number(tlsPort)<1024||Number(upstreamPort)<1024||tlsPort===upstreamPort)throw fail();
 const tls=Number(tlsPort),upstream=Number(upstreamPort),checks={},findings=[];
 const add=(code,severity,detail)=>findings.push({code,severity,detail});
 const set=(key,state)=>{checks[key]=state;};
 const run=(name,args)=>{try{return probe.command(name,args);}catch{return {status:126,stdout:''};}};
 const json=(name,args)=>parseJson(run(name,args));
 set('platform',probe.platform==='linux'?'pass':'blocked');
 if(checks.platform!=='pass')add('unsupported_platform','blocker','Linux is required');
 let ifaceOk=false;
 try{
  const rows=json('ip',['-j','address','show','dev',iface]);
  const row=rows.find(x=>x.ifname===iface);
  ifaceOk=!!row&&Array.isArray(row.flags)&&row.flags.includes('UP')&&Array.isArray(row.addr_info)&&row.addr_info.some(x=>x.family==='inet'&&x.local===address);
  set('bind_interface',ifaceOk?'pass':'blocked');
 }catch{set('bind_interface','unknown');add('interface_inspection_unavailable','unknown','Could not verify interface state and configured address');}
 if(checks.bind_interface==='blocked')add('bind_interface_mismatch','blocker','Expected private address is not assigned to an UP interface');
 try{
  const rows=json('ip',['-j','route','get',workerAddress]);
  const route=rows[0],src=route?.prefsrc||route?.src;
  const ok=!!route&&route.dev===iface&&src===address;
  set('worker_return_route',ok?'pass':'blocked');
  if(!ok)add('worker_return_route_mismatch','blocker','Return route device or preferred source does not match the reviewed GPU interface');
 }catch{set('worker_return_route','unknown');add('route_inspection_unavailable','unknown','Could not verify the route to the observed worker source');}
 let nftData=null;
 try{
  const r=run('nft',['-j','list','ruleset']);
  if(r.status!==0)throw Error();
  nftData=JSON.parse(r.stdout);
  if(!Array.isArray(nftData.nftables))throw Error();
  set('nftables_visibility','pass');
 }catch{set('nftables_visibility','unknown');add('nftables_unavailable','unknown','Cannot inspect the complete nftables ruleset; run with sufficient read privileges and nft installed');}
 if(nftData){
  const objects=nftData.nftables;
  const tables=objects.filter(x=>x.table).map(x=>x.table);
  const chains=objects.filter(x=>x.chain).map(x=>x.chain);
  const rules=objects.filter(x=>x.rule).map(x=>x.rule);
  const collision=tables.some(t=>t.family==='inet'&&t.name==='source_ai_gpu');
  set('dedicated_table_available',collision?'blocked':'pass');
  if(collision)add('dedicated_table_exists','blocker','The dedicated nftables table already exists; do not overwrite it');
  const input=chains.filter(c=>c.hook==='input');
  const inputRules=rules.filter(r=>input.some(c=>c.family===r.family&&c.table===r.table&&c.name===r.chain));
  const inputRisk=input.some(c=>c.policy==='drop')||inputRules.length>0;
  set('existing_input_chains',inputRisk?'review':'pass');
  if(inputRisk)add('existing_input_firewall','review','Existing input base-chain policy or rules may interact with the new priority -10 chain');
  const portRules=[];
  for(const r of rules){
   const ports=targetDport(r.expr,[tls,upstream]);
   if(ports.length)portRules.push({table:r.table,chain:r.chain,ports});
  }
  set('existing_target_port_rules',portRules.length?'review':'pass');
  if(portRules.length)add('existing_target_port_rules','review','Existing nftables rules reference one or both dedicated GPU ports');
 }
 const manager=(name,args,activePattern,inactivePattern,key)=>{
  const r=run(name,args),out=r.stdout.trim();
  if(r.status===127){set(key,'not_installed');return;}
  if(r.status===0&&activePattern.test(out)){set(key,'review');add(key+'_active','review','An existing firewall manager is active and requires policy integration review');return;}
  if((r.status===0||r.status===1)&&inactivePattern.test(out)){set(key,'pass');return;}
  set(key,'unknown');add(key+'_state_unknown','unknown','Could not determine firewall manager state');
 };
 manager('ufw',['status'],/^Status:\s*active\b/m,/^Status:\s*inactive\s*$/m,'ufw');
 manager('firewalld',['--state'],/^running\s*$/,/^not running\s*$/,'firewalld');
 const ipt=run('iptables',['--version']);
 if(ipt.status===127){set('iptables_backend','not_installed');}
 else if(ipt.status!==0){set('iptables_backend','unknown');add('iptables_backend_unknown','unknown','Could not identify iptables backend');}
 else if(/\(nf_tables\)/.test(ipt.stdout)){set('iptables_backend','nftables');}
 else if(/\(legacy\)/.test(ipt.stdout)){
  let legacyRisk=false,legacyPort=false,available=true;
  for(const name of ['iptablesSave','ip6tablesSave']){
   const r=run(name,[]);
   if(r.status!==0){available=false;continue;}
   const lines=r.stdout.split('\n');
   if(lines.some(line=>/^-A INPUT\b/.test(line)||/^:INPUT\s+DROP\b/.test(line)))legacyRisk=true;
   if(lines.some(line=>/--dport(?:s)?\s+/.test(line)&&[tls,upstream].some(p=>new RegExp('(?:^|[, :])'+p+'(?:$|[, :])').test(line))))legacyPort=true;
  }
  if(!available){set('iptables_backend','unknown');add('iptables_rules_unavailable','unknown','Legacy iptables backend is present but its IPv4/IPv6 rules could not both be read');}
  else{
   set('iptables_backend',legacyRisk||legacyPort?'review':'legacy_clean');
   if(legacyRisk)add('legacy_input_rules','review','Legacy iptables INPUT rules require manual interaction review');
   if(legacyPort)add('legacy_target_port_rules','review','Legacy iptables rules reference a dedicated GPU port');
  }
 }else{set('iptables_backend','unknown');add('iptables_backend_unknown','unknown','Unrecognized iptables backend');}
 const sr=run('ss',['-H','-ltn']);
 let sockets=null;
 if(sr.status===0){
  sockets=[];
  for(const line of sr.stdout.split('\n').filter(Boolean)){
   const cols=line.trim().split(/\s+/),ep=endpointPort(cols[3]);
   if(!ep){sockets=null;break;}
   sockets.push(ep);
  }
 }
 if(!sockets){set('listener_visibility','unknown');add('listener_inspection_unavailable','unknown','Could not reliably parse TCP listeners');}
 else{
  const tlsListeners=sockets.filter(s=>s.port===tls);
  set('tls_port_available',tlsListeners.length?'blocked':'pass');
  if(tlsListeners.length)add('tls_port_in_use','blocker','Another process already listens on the dedicated TLS port');
  const upstreamListeners=sockets.filter(s=>s.port===upstream);
  const upstreamOk=upstreamListeners.length>0&&upstreamListeners.every(s=>s.host==='127.0.0.1');
  set('upstream_loopback_only',upstreamOk?'pass':'blocked');
  if(!upstreamOk)add('upstream_listener_not_loopback','blocker','The upstream must have at least one listener and every listener must bind exactly to 127.0.0.1');
 }
 const dr=run('docker',['ps','--format','{{.Ports}}']);
 if(dr.status===127){set('docker_visibility','not_installed');}
 else if(dr.status!==0){set('docker_visibility','unknown');add('docker_visibility_unknown','unknown','Docker CLI or daemon state could not be inspected');}
 else{
  const published=[];
  let unparsed=false;
  for(const line of dr.stdout.split('\n')){
   for(const segment of line.split(',')){
    const value=segment.trim();
    if(!value.includes('->'))continue;
    const m=/^(?:\[[^\]]+\]|[^,\s]+):(\d+)(?:-(\d+))?->/.exec(value);
    if(!m){unparsed=true;continue;}
    const first=Number(m[1]),last=Number(m[2]||m[1]);
    if(!Number.isInteger(first)||!Number.isInteger(last)||first<1||last>65535||first>last){unparsed=true;continue;}
    published.push({first,last});
   }
  }
  if(unparsed){
   set('docker_visibility','unknown');
   set('docker_published_ports','unknown');
   add('docker_published_ports_unparsed','unknown','At least one Docker-published host port mapping could not be parsed safely');
  }else{
   const conflicts=published.filter(({first,last})=>[tls,upstream].some(p=>p>=first&&p<=last));
   set('docker_published_ports',conflicts.length?'blocked':'pass');
   if(conflicts.length)add('docker_published_port_conflict','blocker','A running container publishes one of the dedicated GPU ports');
  }
 }
 const blockers=findings.some(x=>x.severity==='blocker'),unknown=findings.some(x=>x.severity==='unknown'),review=findings.some(x=>x.severity==='review');
 return {
  status:blockers?'BLOCKED':unknown?'INCOMPLETE':review?'REVIEW_REQUIRED':'READY_FOR_OPERATOR_REVIEW',
  readyForOperatorReview:!blockers&&!unknown,
  manualReviewRequired:true,
  applyAllowed:false,
  checks,
  findings
 };
}

// V2 first-install review only. No identity creation, service start or firewall mutation.
// NSS enumeration and process inspection are point-in-time evidence, not a guarantee
// against later UID reuse, delegated sockets or non-enumerable identity providers.
// Identity-only inspection is valid even when the proxy is running or the
// dedicated table exists. It does not certify routing or live process ownership.
function auditV2Identity(config,probe={command,platform:process.platform}){
 require('./source-ai-firewall-policy.cjs').renderV2(config);
 const account='source-ai-gpu',uid=config.proxyUid,checks={},findings=[];
 const set=(key,state,code,detail)=>{checks[key]=state;if(state!=='pass')findings.push({code,severity:state==='blocked'?'blocker':'unknown',detail});};
 const run=(name,args)=>{try{return probe.command(name,args);}catch{return {status:126,stdout:''};}};
 if(probe.platform!=='linux')set('proxy_identity','unknown','unsupported_platform','Linux is required');
 else{
 const rows=(name,args,fields)=>{
  const r=run(name,args);
  if(r?.status!==0||typeof r.stdout!=='string')throw Error();
  const data=r.stdout.trimEnd().split('\n').map(x=>x.split(':'));
  if(!data.length||data.some(x=>x.length!==fields||!x[0]))throw Error();
  return data;
 };
 const numeric=v=>typeof v==='string'&&/^[1-9]\d{0,9}$/.test(v)&&Number(v)<=4294967294&&v!=='65534';
 let identityOk=false;
 try{
  const byName=rows('getent',['passwd',account],7);
  const byUid=rows('getent',['passwd',uid],7);
  const all=rows('getent',['passwd'],7);
  const groups=rows('getent',['group',account],4);
  const u=byName[0],g=groups[0],gid=u[3];
  const matches=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const byGid=rows('getent',['group',gid],4);
  const allGroups=rows('getent',['group'],4);
  identityOk=byName.length===1&&byUid.length===1&&groups.length===1&&byGid.length===1&&
   u[0]===account&&u[2]===uid&&numeric(gid)&&u[5]==='/nonexistent'&&u[6]==='/usr/sbin/nologin'&&
   g[0]===account&&g[2]===gid&&g[3]===''&&matches(u,byUid[0])&&matches(g,byGid[0])&&
   all.filter(x=>x[0]===account||x[2]===uid||x[3]===gid).length===1&&all.some(x=>matches(x,u))&&
   allGroups.filter(x=>x[0]===account||x[2]===gid).length===1&&allGroups.some(x=>matches(x,g));
  set('proxy_identity',identityOk?'pass':'blocked','proxy_identity_mismatch','Dedicated account, pinned UID, private primary group, non-login shell or enumerated uniqueness does not match');
 }catch{
  set('proxy_identity','unknown','proxy_identity_inspection_unavailable','Could not verify dedicated NSS account and group by name, numeric ID and enumeration');
 }
 }
 return {policyVersion:2,proxyUid:uid,checks,findings,applyAllowed:false};
}
// Quiescence-only inspection is used before deleting an approved table.
function auditV2Idle(config,probe={command,platform:process.platform}){
 require('./source-ai-firewall-policy.cjs').renderV2(config);
 const uid=config.proxyUid,checks={},findings=[];
 const set=(key,state,code,detail)=>{checks[key]=state;if(state!=='pass')findings.push({code,severity:state==='blocked'?'blocker':'unknown',detail});};
 const run=(name,args)=>{try{return probe.command(name,args);}catch{return {status:126,stdout:''};}};
 if(probe.platform!=='linux')set('proxy_uid_idle','unknown','unsupported_platform','Linux is required');
 else{
 try{
  const r=run('ps',['-eo','ruid=,euid=,suid=,fuid=,pid=']);
  if(r?.status!==0||typeof r.stdout!=='string')throw Error();
  const data=r.stdout.trim().split('\n').map(x=>x.trim().split(/\s+/));
  if(!data.length||data.some(x=>x.length!==5||x.some(v=>!/^\d+$/.test(v))))throw Error();
  const busy=data.some(x=>x.slice(0,4).includes(uid));
  set('proxy_uid_idle',busy?'blocked':'pass','proxy_uid_in_use','At least one visible process already uses the dedicated UID; stop and review before first-install');
 }catch{
  set('proxy_uid_idle','unknown','proxy_process_inspection_unavailable','Could not inspect visible process UID identities');
 }
 }
 return {policyVersion:2,proxyUid:uid,checks,findings,applyAllowed:false};
}
function auditV2(config,probe={command,platform:process.platform}){
 require('./source-ai-firewall-policy.cjs').renderV2(config);
 const uid=config.proxyUid;
 let nftResult;
 const report=audit(config,{platform:probe.platform,command(name,args){
  const result=probe.command(name,args);
  if(name==='nft')nftResult=result;
  return result;
 }});
 const {checks,findings}=report;
 const set=(key,state,code,detail)=>{
  checks[key]=state;
  if(state!=='pass')findings.push({code,severity:state==='blocked'?'blocker':state==='review'?'review':'unknown',detail});
 };
 const run=(name,args)=>{try{return probe.command(name,args);}catch{return {status:126,stdout:''};}};
 const identity=auditV2Identity(config,probe);
 Object.assign(checks,identity.checks);
 findings.push(...identity.findings);
 const idle=auditV2Idle(config,probe);
 Object.assign(checks,idle.checks);
 findings.push(...idle.findings);
 try{
  const routes=parseJson(run('ip',['-j','route','get',config.workerAddress,'from',config.address,'uid',uid]));
  const route=routes[0];
  const ok=Array.isArray(routes)&&routes.length===1&&route.dst===config.workerAddress&&route.from===config.address&&
   route.dev===config.iface&&String(route.uid)===uid&&!route.gateway&&!route.via&&(!route.type||route.type==='unicast');
  set('proxy_uid_return_route',ok?'pass':'blocked','proxy_uid_return_route_mismatch','UID-specific return route is not the reviewed direct IPv4 interface and source');
 }catch{
  set('proxy_uid_return_route','unknown','proxy_uid_route_inspection_unavailable','Could not verify the UID-specific direct return route');
 }
 try{
  const data=parseJson(nftResult);
  if(!Array.isArray(data.nftables)||data.nftables.some(x=>!x||typeof x!=='object'))throw Error();
  // Initial profile deliberately requires review of any existing IP-family rules,
  // including forwarding, NAT, output, raw and indirect regular chains.
  const family=x=>['inet','ip','ip6','netdev','bridge'].includes(x?.family);
  const risk=data.nftables.some(x=>(family(x.rule))||(family(x.chain)&&x.chain.policy&&x.chain.policy!=='accept'));
  set('existing_egress_interactions',risk?'review':'pass','existing_egress_firewall','Existing IP/bridge/netdev rules or non-accept policies require manual routing, NAT, conntrack and output review');
 }catch{
  set('existing_egress_interactions','unknown','egress_rules_inspection_unavailable','Could not inspect rules for egress interactions');
 }
 if(checks.iptables_backend==='legacy_clean'||checks.iptables_backend==='review'){
  set('legacy_egress_review','review','legacy_egress_firewall','Legacy iptables must receive separate output, raw and NAT integration review');
 }
 const blockers=findings.some(x=>x.severity==='blocker'),unknown=findings.some(x=>x.severity==='unknown'),review=findings.some(x=>x.severity==='review');
 return {...report,status:blockers?'BLOCKED':unknown?'INCOMPLETE':review?'REVIEW_REQUIRED':'READY_FOR_OPERATOR_REVIEW',
  readyForOperatorReview:!blockers&&!unknown,policyVersion:2,proxyUid:uid,applyAllowed:false};
}
function main(){
 const a=process.argv.slice(2);
 const config={address:a[1],workerAddress:a[2],iface:a[3],tlsPort:a[4],upstreamPort:a[5]};
 let report;
 if(a.length===6&&a[0]==='--audit')report=audit(config);
 else if(a.length===7&&a[0]==='--audit-v2')report=auditV2({...config,version:2,proxyUid:a[6]});
 else throw fail();
 console.log(JSON.stringify(report));
 if(!report.readyForOperatorReview)process.exitCode=2;
}
if(require.main===module){try{main();}catch{console.error('gpu_firewall_audit_failed');process.exitCode=2;}}
module.exports={audit,auditV2,auditV2Identity,auditV2Idle,endpointPort,targetDport};

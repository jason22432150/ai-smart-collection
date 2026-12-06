'use strict';
// Read-only inspection; no network probes, bind, service changes or privilege escalation.
const fs=require('node:fs'),os=require('node:os'),{spawnSync}=require('node:child_process'),{isIP}=require('node:net');
const destinations=['/opt/source-ai-gpu','/etc/source-ai-gpu','/etc/systemd/system/source-ai-gpu-proxy.service','/etc/systemd/system/source-ai-gpu-proxy.service.d','/run/systemd/system/source-ai-gpu-proxy.service','/run/systemd/system/source-ai-gpu-proxy.service.d','/usr/lib/systemd/system/source-ai-gpu-proxy.service','/usr/lib/systemd/system/source-ai-gpu-proxy.service.d','/lib/systemd/system/source-ai-gpu-proxy.service','/lib/systemd/system/source-ai-gpu-proxy.service.d','/etc/systemd/system/source-ai-gpu-firewall-restore.service','/etc/systemd/system/source-ai-gpu-firewall-restore.service.d','/run/systemd/system/source-ai-gpu-firewall-restore.service','/run/systemd/system/source-ai-gpu-firewall-restore.service.d','/usr/lib/systemd/system/source-ai-gpu-firewall-restore.service','/usr/lib/systemd/system/source-ai-gpu-firewall-restore.service.d','/lib/systemd/system/source-ai-gpu-firewall-restore.service','/lib/systemd/system/source-ai-gpu-firewall-restore.service.d'];
const privateIP=v=>isIP(v)===4&&(/^(10\.|192\.168\.)/.test(v)||/^172\.(1[6-9]|2\d|3[01])\./.test(v));
const port=v=>typeof v==='string'&&/^[0-9]{1,5}$/.test(v)&&Number(v)>0&&Number(v)<=65535;
function command(file,args){
 const r=spawnSync(file,args,{encoding:'utf8',timeout:5000,maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',SYSTEMD_PAGER:'cat'}});
 if(r.error||r.signal||r.status===null)throw Error('probe_failed');
 return {status:r.status,stdout:r.stdout};
}
function exists(p){try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function inspect({address,tlsPort,upstreamPort},probe){
 if(!privateIP(address)||!port(tlsPort)||!port(upstreamPort)||Number(tlsPort)<1024||Number(tlsPort)===Number(upstreamPort))throw Error('invalid_host_preflight_arguments');
 const checks={};
 const check=(k,f)=>{try{checks[k]=f()===true?'pass':'blocked';}catch{checks[k]='unknown';}};
 check('linux',()=>probe.platform==='linux');
 check('node_runtime',()=>{const r=probe.command('/usr/bin/node',['--version']);return r.status===0&&/^v(\d+)\.\d+\.\d+\s*$/.test(r.stdout)&&Number(r.stdout.match(/^v(\d+)/)[1])>=22;});
 check('systemd',()=>{const r=probe.command('/usr/bin/systemctl',['show','--property=Version','--value']);return r.status===0&&/^\d+/.test(r.stdout);});
 check('user_available',()=>{const r=probe.command('/usr/bin/getent',['passwd','source-ai-gpu']);if(r.status===2)return true;if(r.status===0)return false;throw Error();});
 check('group_available',()=>{const r=probe.command('/usr/bin/getent',['group','source-ai-gpu']);if(r.status===2)return true;if(r.status===0)return false;throw Error();});
 check('destinations_available',()=>destinations.every(p=>!probe.exists(p)));
 check('unit_available',()=>['source-ai-gpu-proxy.service','source-ai-gpu-firewall-restore.service'].every(unit=>{const r=probe.command('/usr/bin/systemctl',['show','--property=LoadState','--value',unit]);if(r.status!==0&&r.stdout.trim()!=='not-found')throw Error();return r.stdout.trim()==='not-found';}));
 check('bind_address_present',()=>Object.values(probe.interfaces()).flat().some(n=>n?.family==='IPv4'&&!n.internal&&n.address===address));
 let sockets;
 try{
  const r=probe.command('/usr/bin/ss',['-H','-ltn']);if(r.status!==0)throw Error();
  sockets=r.stdout.trim().split('\n').filter(Boolean).map(line=>{
   const cols=line.trim().split(/\s+/);if(cols.length<5||cols[0]!=='LISTEN')throw Error();
   const m=/^(.*):(\d+)$/.exec(cols[3]);if(!m)throw Error();
   return {host:m[1],port:Number(m[2])};
  });
 }catch{}
 check('tls_port_available',()=>{if(!sockets)throw Error();return !sockets.some(s=>s.port===Number(tlsPort));});
 check('upstream_loopback_only',()=>{if(!sockets)throw Error();const list=sockets.filter(s=>s.port===Number(upstreamPort));return list.length>0&&list.every(s=>s.host==='127.0.0.1');});
 return {ready:Object.values(checks).every(v=>v==='pass'),checks,installed:false,activated:false,firewallVerified:false};
}
if(require.main===module){
 try{
  const a=process.argv.slice(2);
  if(a.length!==4||a[0]!=='--check')throw Error();
  const report=inspect({address:a[1],tlsPort:a[2],upstreamPort:a[3]},{platform:process.platform,command,exists,interfaces:os.networkInterfaces});
  console.log(JSON.stringify(report));if(!report.ready)process.exitCode=1;
 }catch{console.error('gpu_host_preflight_failed');process.exitCode=1;}
}
module.exports={inspect,command,exists};

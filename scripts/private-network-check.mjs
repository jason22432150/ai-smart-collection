#!/usr/bin/env node
// Read-only host diagnostics. Explicit invocation; no credentials or redirects.
import {lookup} from 'node:dns/promises';
import {request} from 'node:https';
import {isIP} from 'node:net';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readLaunchEnv,dockerEnvironment} from './private-deploy.mjs';
const INGRESS='172.30.239.0/28',PROJECT='ai-smart-collection-private';
const fail=code=>{throw Error(code);};
function ipv4(s){
 if(isIP(s)!==4)fail('invalid_ipv4');
 return s.split('.').reduce((a,b)=>a*256+Number(b),0);
}
function range(cidr){
 const [host,bits,...extra]=cidr.split('/');
 if(extra.length||bits===undefined||!/^(?:[0-9]|[12][0-9]|3[0-2])$/.test(bits))fail('invalid_cidr');
 const size=2**(32-Number(bits)),start=Math.floor(ipv4(host)/size)*size;
 return [start,start+size-1];
}
export function overlaps(a,b){
 const [lo,hi]=range(a),[left,right]=range(b);
 return lo<=right&&left<=hi;
}
export function inspectOverlap(networks,routes){
 if(!Array.isArray(networks)||!Array.isArray(routes))fail('invalid_network_inventory');
 const conflicts=[],ownBridges=new Set();
 for(const n of networks){
  if(!n||typeof n.Id!=='string'||!/^[0-9a-f]{64}$/.test(n.Id)||typeof n.Name!=='string'||!(Array.isArray(n.IPAM?.Config)||(['host','null'].includes(n.Driver)&&n.IPAM?.Config==null)))fail('invalid_docker_network');
  const subnets=(n.IPAM?.Config??[]).map(v=>v.Subnet).filter(v=>typeof v==='string'&&v.includes('.')&&!v.includes(':'));
  const own=n.Name===PROJECT+'_ingress'&&n.Labels?.['com.docker.compose.project']===PROJECT&&n.Labels?.['com.docker.compose.network']==='ingress'&&n.Internal===true&&n.Driver==='bridge'&&subnets.length===1&&subnets[0]===INGRESS;
  if(own){ownBridges.add('br-'+n.Id.slice(0,12));continue;}
  for(const subnet of subnets)if(overlaps(subnet,INGRESS))conflicts.push({kind:'docker',network:n.Name,subnet});
 }
 for(const route of routes){
  if(!route||typeof route!=='object')fail('invalid_route');
  const dst=route.dst;
  if(dst===undefined||dst==='default'||dst==='0.0.0.0/0')continue;
  if(typeof dst!=='string')fail('invalid_route');
  const cidr=dst.includes('/')?dst:dst+'/32';
  if(!overlaps(cidr,INGRESS))continue;
  if(ownBridges.has(route.dev)){
   const [lo,hi]=range(cidr),[left,right]=range(INGRESS);
   if(lo>=left&&hi<=right)continue;
  }
  conflicts.push({kind:'host-route',subnet:cidr,interface:typeof route.dev==='string'?route.dev:null});
 }
 return {ingress:INGRESS,clear:conflicts.length===0,conflicts};
}
function command(cmd,args){
 const p=spawnSync(cmd,args,{env:dockerEnvironment(process.env),encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024});
 if(p.error||p.status!==0)fail('inventory_unavailable');
 return p.stdout;
}
function inventory(){
 const docker=['--host','unix:///var/run/docker.sock','network'];
 const ids=command('docker',[...docker,'ls','--quiet','--no-trunc']).trim().split(/\s+/).filter(Boolean);
 if(ids.length>256||ids.some(v=>!/^[0-9a-f]{64}$/.test(v)))fail('invalid_network_inventory');
 const networks=ids.length?JSON.parse(command('docker',[...docker,'inspect',...ids])):[];
 const routes=JSON.parse(command('ip',['-j','-4','route','show','table','all']));
 return inspectOverlap(networks,routes);
}
async function boundedLookup(host,resolveHost){
 let timer;
 try{
  const result=await Promise.race([resolveHost(host,{all:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('dns_timeout')),8000);})]);
  if(!Array.isArray(result)||!result.length||result.length>64||result.some(v=>![4,6].includes(v.family)||isIP(v.address)!==v.family))fail('invalid_dns_result');
  return {resolved:true,addresses:[...new Set(result.map(v=>v.address))]};
 }catch{return {resolved:false,addresses:[]};}
 finally{clearTimeout(timer);}
}
// Default system CA trust and hostname validation; no request body, secrets,
// cookies, custom CA, redirects or proxy configuration in the public CLI.
export async function probeHttps(url,headers={},send=request){
 const target=new URL(url);
 if(target.protocol!=='https:'||target.username||target.password||target.search||target.hash)fail('invalid_probe_target');
 return new Promise(resolve=>{
  let req,timer,done=false;
  function finish(value){
   if(done)return;done=true;clearTimeout(timer);resolve(value);
  }
  try{
   req=send(target,{method:'GET',headers,rejectUnauthorized:true,agent:false},res=>{
    const status=res.statusCode,cache=String(res.headers['cache-control']??'');
    // The diagnostic only needs status and headers, not private response data.
    finish({reachable:true,status,noStore:/(?:^|,)\s*no-store(?:\s*,|\s*$)/i.test(cache)});
    res.destroy();
   });
   req.on('error',()=>finish({reachable:false,status:null,noStore:false}));
   timer=setTimeout(()=>{finish({reachable:false,status:null,noStore:false});req.destroy();},8000);
   req.end();
  }catch{finish({reachable:false,status:null,noStore:false});req?.destroy();}
 });
}
export async function diagnose(summary,{live=false,resolveHost=lookup,inspect=inventory,probe=probeHttps}={}){
 const targets=[['api',summary.apiOrigin],['web',summary.webOrigin]];
 const result={mode:live?'live':'preflight',network:null,dns:{},https:null,ready:false,externalReachabilityVerified:false};
 try{result.network=await inspect();}catch{result.network={ingress:INGRESS,clear:false,conflicts:[],unavailable:true};}
 await Promise.all(targets.map(async ([key,origin])=>{result.dns[key]=await boundedLookup(new URL(origin).hostname,resolveHost);}));
 if(live){
  const specs=[
   ['apiUnauthorized','api','/api/v1/me',401,{},false],
   ['apiHealthHidden','api','/health',404,{},false],
   ['webHome','web','/',200,{},false],
   ['webUnauthorized','web','/api/web/session',401,{'X-Smart-Collection-Web':'1'},true]
  ];
  result.https=Object.fromEntries(await Promise.all(specs.map(async ([name,key,path,status,headers,requireNoStore])=>{
   if(!result.dns[key].resolved)return [name,{passed:false,reachable:false,status:null,noStore:false}];
   try{
    const origin=key==='api'?summary.apiOrigin:summary.webOrigin;
    const observed=await probe(origin+path,headers);
    return [name,{...observed,passed:observed.reachable===true&&observed.status===status&&(!requireNoStore||observed.noStore===true)}];
   }catch{return [name,{passed:false,reachable:false,status:null,noStore:false}];}
  })));
 }
 result.ready=result.network.clear===true&&targets.every(([key])=>result.dns[key].resolved)&&(!live||Object.values(result.https).every(v=>v.passed));
 return result;
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length>1||(args.length===1&&args[0]!=='--live'))fail('invalid_command');
 const result=await diagnose(await readLaunchEnv(),{live:args.length===1});
 console.log(JSON.stringify(result,null,2));
 if(!result.ready)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(()=>{console.error('private_network_check_failed');process.exitCode=1;});
}

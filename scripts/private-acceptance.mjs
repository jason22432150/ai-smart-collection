#!/usr/bin/env node
// Read-only acceptance snapshot for the fixed local private Compose project.
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {composeArgs,dockerEnvironment,readLaunchEnv} from './private-deploy.mjs';
import {diagnose} from './private-network-check.mjs';

const PROJECT='ai-smart-collection-private';
const SERVICES=['postgres','redis','migrate','api-runtime-provision','api','web','gateway'];
const fail=()=>{throw Error('acceptance_inventory_invalid');};
export function parseComposeRows(raw){
 if(typeof raw!=='string'||raw.length>2*1024*1024)fail();
 const s=raw.trim();
 if(!s)return [];
 const rows=s.startsWith('[')?JSON.parse(s):s.split(/\r?\n/).map(line=>JSON.parse(line));
 if(!Array.isArray(rows)||rows.length>64)fail();
 return rows;
}
export function inventoryReport(rows,bind){
 if(!Array.isArray(rows)||!['127.0.0.1','0.0.0.0'].includes(bind))fail();
 const valid=rows.every(r=>r&&r.Project===PROJECT&&SERVICES.includes(r.Service)&&typeof r.ID==='string'&&/^[a-f0-9]{64}$/.test(r.ID));
 const groups=Object.fromEntries(SERVICES.map(s=>[s,rows.filter(r=>r?.Service===s)]));
 const complete=valid&&SERVICES.every(s=>groups[s].length===1)&&new Set(rows.map(r=>r?.ID)).size===rows.length;
 const services=Object.fromEntries(SERVICES.map(s=>{
  const group=groups[s],r=group[0];
  const healthy=group.length===1&&(['migrate','api-runtime-provision'].includes(s)?r.State==='exited'&&r.ExitCode===0:s==='gateway'?r.State==='running':r.State==='running'&&r.Health==='healthy');
  return [s,healthy];
 }));
 let ports=complete;
 for(const s of SERVICES){
  if(!complete)break;
  const raw=groups[s][0].Publishers;
  if(raw!==null&&!Array.isArray(raw)){ports=false;break;}
  const all=raw??[];
  if(all.some(p=>!p||!Number.isInteger(p.PublishedPort)||p.PublishedPort<0||p.PublishedPort>65535)){ports=false;break;}
  const published=all.filter(p=>p.PublishedPort>0);
  if(s!=='gateway'){if(published.length)ports=false;continue;}
  if(published.length!==2||![80,443].every(port=>published.some(p=>p.URL===bind&&p.Protocol==='tcp'&&p.PublishedPort===port&&p.TargetPort===port)))ports=false;
 }
 return {complete,services,ports,passed:complete&&ports&&Object.values(services).every(Boolean)};
}
function expectedSettings(summary){
 const google=String(summary.googleConfigured);
 return {
  api:{NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_DB_MODE:'runtime',PRIVATE_GATEWAY_ENABLED:'true',PRIVATE_WEB_ENABLED:'true',PRIVATE_API_ORIGIN:summary.apiOrigin,PRIVATE_WEB_ORIGIN:summary.webOrigin,AUTH_PRIVATE_GOOGLE:google,AUTH_PRIVATE_EMAIL_DELIVERY:summary.emailDelivery},
  web:{WEB_AUTH_MODE:'private',PRIVATE_WEB_ORIGIN:summary.webOrigin,WEB_PRIVATE_GOOGLE:google,WEB_PRIVATE_EMAIL_DELIVERY:summary.emailDelivery},
  gateway:{PRIVATE_API_ORIGIN:summary.apiOrigin,PRIVATE_WEB_ORIGIN:summary.webOrigin}
 };
}
// Only ask Docker to render the explicitly named non-secret environment keys.
export function inspectArgs(id,keys){
 if(!/^[a-f0-9]{64}$/.test(id)||!keys.length||keys.some(k=>!['NODE_ENV','AUTH_MODE','ALLOW_DEMO_AUTH','PRIVATE_DB_MODE','PRIVATE_GATEWAY_ENABLED','PRIVATE_WEB_ENABLED','PRIVATE_API_ORIGIN','PRIVATE_WEB_ORIGIN','AUTH_PRIVATE_GOOGLE','AUTH_PRIVATE_EMAIL_DELIVERY','WEB_PRIVATE_EMAIL_DELIVERY','WEB_AUTH_MODE','WEB_PRIVATE_GOOGLE'].includes(k)))fail();
 const comparisons=keys.map(k=>'(eq (index $pair 0) "'+k+'")');
 const predicate=comparisons.length===1?comparisons[0]:'(or '+comparisons.join(' ')+')';
 const template='{{range .Config.Env}}{{$pair := split . "="}}{{if '+predicate+'}}{{println .}}{{end}}{{end}}';
 return ['--host','unix:///var/run/docker.sock','inspect','--type','container','--format',template,id];
}
export function matchesSettings(raw,expected){
 if(typeof raw!=='string'||raw.length>16384)return false;
 const values=new Map();
 for(const line of raw.trim().split(/\r?\n/)){
  if(!line)continue;
  const i=line.indexOf('='),key=line.slice(0,i);
  if(i<1||!Object.hasOwn(expected,key)||values.has(key))return false;
  values.set(key,line.slice(i+1));
 }
 return Object.entries(expected).every(([k,v])=>values.get(k)===v);
}
function docker(args){
 const p=spawnSync('docker',args,{env:dockerEnvironment(process.env),encoding:'utf8',timeout:30000,maxBuffer:2*1024*1024});
 if(p.error||p.status!==0)fail();
 return p.stdout;
}
export async function acceptance({live=false,read=readLaunchEnv,run=docker,network=diagnose}={}){
 const report={schemaVersion:1,mode:live?'live':'local',configuration:false,compose:false,inventory:null,runtimeSettings:{api:false,web:false,gateway:false},network:false,dns:{api:false,web:false},https:null,localChecksPassed:false,technicalChecksPassed:false,productionAccepted:false,manualChecks:{externalNetwork:false,smtp:false,googleIfEnabled:false,signedAndroid:false,signedIos:false,physicalDevices:false,authenticatedFlows:false,backupRestore:false}};
 let summary;
 try{
  summary=await read();
  if(summary.configurationValid!==true||!['smtp','manual'].includes(summary.emailDelivery))return report;
  report.configuration=true;
  report.emailDelivery=summary.emailDelivery;
  if(summary.emailDelivery==='manual'){
   delete report.manualChecks.smtp;
   report.manualChecks.manualActivation=false;
  }
 }catch{return report;}
 try{run(composeArgs('check'));report.compose=true;}catch{return report;}
 try{
  const rows=parseComposeRows(run([...composeArgs('status'),'--all','--format','json','--no-trunc']));
  report.inventory=inventoryReport(rows,summary.bind);
  if(report.inventory.complete){
   for(const [service,expected] of Object.entries(expectedSettings(summary))){
    try{
     const id=rows.find(r=>r.Service===service).ID;
     report.runtimeSettings[service]=matchesSettings(run(inspectArgs(id,Object.keys(expected))),expected);
    }catch{/* fixed boolean only */}
   }
  }
 }catch{/* fixed null/false only */}
 try{
  const result=await network(summary,{live});
  report.network=result.network?.clear===true;
  for(const s of ['api','web'])report.dns[s]=result.dns?.[s]?.resolved===true;
  if(live)report.https=Object.fromEntries(['apiUnauthorized','apiHealthHidden','webHome','webUnauthorized'].map(k=>[k,result.https?.[k]?.passed===true]));
 }catch{/* never emit upstream diagnostics or secret values */}
 report.localChecksPassed=report.configuration&&report.compose&&report.inventory?.passed===true&&Object.values(report.runtimeSettings).every(Boolean)&&report.network&&Object.values(report.dns).every(Boolean);
 report.technicalChecksPassed=report.localChecksPassed&&live&&report.https!==null&&Object.values(report.https).every(Boolean);
 return report;
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length>1||(args.length===1&&args[0]!=='--live')){console.error('invalid_command');process.exitCode=1;return;}
 const report=await acceptance({live:args.length===1});
 console.log(JSON.stringify(report,null,2));
 if(!(args.length===1?report.technicalChecksPassed:report.localChecksPassed))process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(()=>{console.error('private_acceptance_failed');process.exitCode=1;});

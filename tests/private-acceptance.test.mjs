import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acceptance,parseComposeRows,inventoryReport,inspectArgs,matchesSettings} from '../scripts/private-acceptance.mjs';
const project='ai-smart-collection-private';
const config={configurationValid:true,emailDelivery:'smtp',bind:'127.0.0.1',googleConfigured:false,apiOrigin:'https://api.collection-demo.net',webOrigin:'https://web.collection-demo.net'};
const port=n=>({URL:config.bind,TargetPort:n,PublishedPort:n,Protocol:'tcp'});
const fixture=()=>['postgres','redis','migrate','api-runtime-provision','api','web','gateway'].map((Service,i)=>({Service,ID:String(i+1).repeat(64),Project:project,State:['migrate','api-runtime-provision'].includes(Service)?'exited':'running',ExitCode:0,Health:['gateway','migrate','api-runtime-provision'].includes(Service)?'':'healthy',Publishers:Service==='gateway'?[port(80),port(443)]:null}));
const runtime={
 api:{NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_DB_MODE:'runtime',PRIVATE_GATEWAY_ENABLED:'true',PRIVATE_WEB_ENABLED:'true',PRIVATE_API_ORIGIN:config.apiOrigin,PRIVATE_WEB_ORIGIN:config.webOrigin,AUTH_PRIVATE_GOOGLE:'false',AUTH_PRIVATE_EMAIL_DELIVERY:'smtp'},
 web:{WEB_AUTH_MODE:'private',PRIVATE_WEB_ORIGIN:config.webOrigin,WEB_PRIVATE_GOOGLE:'false',WEB_PRIVATE_EMAIL_DELIVERY:'smtp'},
 gateway:{PRIVATE_API_ORIGIN:config.apiOrigin,PRIVATE_WEB_ORIGIN:config.webOrigin}
};
const encode=o=>Object.entries(o).map(([k,v])=>k+'='+v).join('\n');
const network=async(_,opts)=>({network:{clear:true,conflicts:[{secret:'DO_NOT_PRINT'}]},dns:{api:{resolved:true,addresses:['192.0.2.1']},web:{resolved:true}},https:opts.live?Object.fromEntries(['apiUnauthorized','apiHealthHidden','webHome','webUnauthorized'].map(k=>[k,{passed:true}])):null});
function run(args){
 assert.deepEqual(args.slice(0,2),['--host','unix:///var/run/docker.sock']);
 if(args.includes('config')){assert.equal(args.at(-1),'--quiet');return '';}
 if(args.includes('ps')){assert.deepEqual(args.slice(-5),['ps','--all','--format','json','--no-trunc']);return JSON.stringify(fixture());}
 assert.equal(args[2],'inspect');assert.equal(args[3],'--type');assert.equal(args[4],'container');assert.equal(args[5],'--format');
 assert.ok(!args[6].includes('PASSWORD'));assert.ok(!args[6].includes('SECRET'));
 return encode(runtime[fixture().find(r=>r.ID===args.at(-1)).Service]);
}
test('Compose JSON array and JSON lines, complete inventory and migration exit',()=>{
 const rows=fixture();
 assert.deepEqual(parseComposeRows(JSON.stringify(rows)),rows);
 assert.deepEqual(parseComposeRows(rows.map(r=>JSON.stringify(r)).join('\n')),rows);
 assert.equal(inventoryReport(rows,config.bind).passed,true);
 assert.equal(inventoryReport(rows.slice(1),config.bind).passed,false);
 assert.equal(inventoryReport([...rows,rows[0]],config.bind).passed,false);
 assert.equal(inventoryReport([...rows,{...rows[0],Service:'orphan'}],config.bind).passed,false);
 for(const patch of [{State:'running'},{ExitCode:1},{Project:'other'}])assert.equal(inventoryReport(rows.map(r=>r.Service==='migrate'?{...r,...patch}:r),config.bind).passed,false);
 assert.equal(inventoryReport(rows.map(r=>r.Service==='api'?{...r,Health:'unhealthy'}:r),config.bind).passed,false);
 assert.throws(()=>parseComposeRows('not-json'));
});
test('only expected gateway bindings and ports are allowed',()=>{
 const rows=fixture();
 assert.equal(inventoryReport(rows.map(r=>r.Service==='api'?{...r,Publishers:[port(3000)]}:r),config.bind).passed,false);
 assert.equal(inventoryReport(rows.map(r=>r.Service==='api'?{...r,Publishers:[{URL:'',TargetPort:3000,PublishedPort:0,Protocol:'tcp'}]}:r),config.bind).passed,true);
 assert.equal(inventoryReport(rows.map(r=>r.Service==='gateway'?{...r,Publishers:[{...port(80),URL:'0.0.0.0'},port(443)]}:r),config.bind).passed,false);
 assert.equal(inventoryReport(rows.map(r=>r.Service==='gateway'?{...r,Publishers:[port(80),port(443),port(2019)]}:r),config.bind).passed,false);
});
test('filtered Docker inspection rejects invalid keys and duplicate settings',()=>{
 assert.throws(()=>inspectArgs('a'.repeat(64),['AUTH_PRIVATE_SMTP_PASSWORD']));
 assert.throws(()=>inspectArgs('--help',['AUTH_MODE']));
 assert.equal(matchesSettings('AUTH_MODE=private\n',{AUTH_MODE:'private'}),true);
 assert.equal(matchesSettings('AUTH_MODE=private\nAUTH_MODE=private',{AUTH_MODE:'private'}),false);
 assert.equal(matchesSettings('AUTH_MODE=demo',{AUTH_MODE:'private'}),false);
 assert.equal(matchesSettings('AUTH_MODE=private\nEXTRA=secret',{AUTH_MODE:'private'}),false);
});
test('local and live reports contain fixed sanitized evidence, never production acceptance',async()=>{
 const opts={read:async()=>config,run,network};
 const local=await acceptance(opts);
 assert.equal(local.localChecksPassed,true);assert.equal(local.technicalChecksPassed,false);assert.equal(local.https,null);
 const live=await acceptance({...opts,live:true});
 assert.equal(live.technicalChecksPassed,true);assert.equal(live.productionAccepted,false);
 assert.ok(Object.values(live.manualChecks).every(v=>v===false));
 const json=JSON.stringify(live);
 for(const value of ['collection-demo.net','DO_NOT_PRINT','192.0.2.1','127.0.0.1',fixture()[0].ID])assert.ok(!json.includes(value));
});
test('unavailable config, malformed inventory, mismatched runtime and missing HTTPS fail closed',async()=>{
 const opts={read:async()=>config,run,network,live:true};
 assert.equal((await acceptance({...opts,read:async()=>{throw Error('SECRET_FIXTURE');},run:()=>assert.fail()})).technicalChecksPassed,false);
 assert.equal((await acceptance({...opts,run:a=>a.includes('ps')?'broken':run(a)})).technicalChecksPassed,false);
 assert.equal((await acceptance({...opts,run:a=>a[2]==='inspect'?'AUTH_MODE=demo':run(a)})).technicalChecksPassed,false);
 assert.equal((await acceptance({...opts,network:async()=>({network:{clear:true},dns:{api:{resolved:true},web:{resolved:true}},https:{}})})).technicalChecksPassed,false);
});

test('manual delivery requires matching API and Web settings and a separate human activation check',async()=>{
 const opts={read:async()=>({...config,emailDelivery:'manual'}),network,live:true};
 const mismatched=await acceptance({...opts,run});
 assert.equal(mismatched.technicalChecksPassed,false);
 assert.equal(mismatched.runtimeSettings.api,false);
 assert.equal(mismatched.runtimeSettings.web,false);
 const manual=await acceptance({...opts,run:args=>run(args).replace('EMAIL_DELIVERY=smtp','EMAIL_DELIVERY=manual')});
 assert.equal(manual.technicalChecksPassed,true);
 assert.equal(manual.emailDelivery,'manual');
 assert.equal(manual.manualChecks.manualActivation,false);
 assert.equal('smtp' in manual.manualChecks,false);
 assert.equal(manual.productionAccepted,false);
});

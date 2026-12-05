'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {createLocalAiProvider}=require('../apps/api/src/source-ai-local-provider.cjs');
const origin='http://127.0.0.1:18888',model='test-model';
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
test('only exact configured model on fixed read-only endpoint qualifies',async()=>{
 const p=createLocalAiProvider({origin,model,http:async(url,opts)=>{
  assert.equal(url,origin+'/v1/models');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.equal(opts.body,undefined);
  return json({data:[{id:model}]});
 }});
 assert.equal(await p.ready(),true);
 for(const response of [()=>json({data:[{id:'wrong'}]}),()=>json({data:[]}),()=>json({data:[{id:model}]},503),()=>new Response('invalid',{headers:{'content-type':'application/json'}}),()=>new Response('x'.repeat(65537),{headers:{'content-type':'application/json'}}),()=>new Response('{}',{headers:{'content-type':'text/plain'}})]){
  assert.equal(await createLocalAiProvider({origin,model,http:async()=>response()}).ready(),false);
 }
});
test('aborted and failed probes reject without data leakage',async()=>{
 const stop=new AbortController();stop.abort();
 const p=createLocalAiProvider({origin,model,http:async()=>{throw Error('sensitive');}});
 assert.equal(await p.ready(),false);
 assert.equal(await p.ready({signal:stop.signal}),false);
});
test('real HTTP model inventory, redirect refusal and cancellation',async()=>{
 let mode='ok',calls=0;
 const server=createServer((req,res)=>{
  calls++;
  assert.equal(req.url,'/v1/models');assert.equal(req.method,'GET');
  if(mode==='redirect'){res.writeHead(302,{Location:'/unexpected'});res.end();return;}
  if(mode==='slow')return;
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:model}]}));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{
  const p=createLocalAiProvider({origin:'http://127.0.0.1:'+server.address().port,model});
  assert.equal(await p.ready(),true);
  mode='redirect';assert.equal(await p.ready(),false);
  mode='slow';const stop=new AbortController();const timer=setTimeout(()=>stop.abort(),100);
  try{assert.equal(await p.ready({signal:stop.signal}),false);}finally{clearTimeout(timer);}
  assert.ok(calls>=2);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

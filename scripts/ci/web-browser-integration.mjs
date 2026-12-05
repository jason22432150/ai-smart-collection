// CI only: actual Chromium + built Nuxt, isolated HTTPS proxy and synthetic API.
import assert from 'node:assert/strict';
import {createServer as httpsServer} from 'node:https';
import {request as httpRequest} from 'node:http';
import {randomUUID,randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const modulePath=process.env.WEB_BROWSER_MODULE,chrome=process.env.CHROME_PATH;
assert.ok(modulePath&&chrome,'CI browser dependency and Chromium path required');
const {chromium}=await import(pathToFileURL(modulePath).href);
const dir=await mkdtemp(join(tmpdir(),'collection-browser-'));
const webPort=3199,clientId='ci-browser.apps.googleusercontent.com';
const opaque=()=>randomBytes(32).toString('base64url');
const accounts=['alpha','beta'].map(name=>({userId:randomUUID(),username:name,email:name+'@example.test',providers:['EMAIL','GOOGLE'],rows:[{id:randomUUID(),originalUrl:'https://example.test/'+name,canonicalUrl:'https://example.test/'+name,intent:name+' private collection',status:'UNREAD',createdAt:new Date().toISOString()}]}));
const tokens=new Map(),attempts=new Map(),observed=[];
let browser,child,api,proxy,origin,fixtureError,exchangeCount=0;
function send(res,status,body){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));}
async function body(req){
 const chunks=[];let n=0;for await(const c of req){n+=c.length;assert.ok(n<=8192);chunks.push(c);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
}
function mint(a){
 const now=Date.now(),p={userId:a.userId,sessionId:randomUUID(),refreshFamilyId:randomUUID(),accessToken:'eyJ.fixture.'+opaque(),refreshToken:opaque(),expiresAt:new Date(now+3600000).toISOString(),accessExpiresAt:new Date(now+900000).toISOString(),confirmBy:new Date(now+300000).toISOString()};
 tokens.set(p.accessToken,a);return p;
}
async function listen(s){
 await new Promise((res,rej)=>{s.once('error',rej);s.listen(0,'127.0.0.1',res);});
 return 'https://127.0.0.1:'+s.address().port;
}
async function waitServer(){
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)throw Error('Nuxt fixture exited');
  try{const r=await fetch('http://127.0.0.1:'+webPort);if(r.ok)return;}catch{}
  await delay(200);
 }
 throw Error('Nuxt did not start');
}
try{
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
 const tls={key:await readFile(join(dir,'key.pem')),cert:await readFile(join(dir,'cert.pem'))};
 api=httpsServer(tls,async(req,res)=>{
  try{
   assert.equal(req.headers.cookie,undefined);assert.equal(req.headers.origin,undefined);assert.equal(req.headers['x-csrf-token'],undefined);
   const url=new URL(req.url,'https://127.0.0.1'),path=url.pathname,b=req.method==='POST'?await body(req):undefined;
   if(path==='/api/v1/auth/login'){
    const a=accounts.find(v=>v.email===b.email);
    if(!a||b.password!=='ci-only-fixture-password')return send(res,401,{error:'denied'});
    return send(res,200,mint(a));
   }
   if(path==='/api/v1/auth/web/google/begin'){
    const state=opaque();attempts.set(state,b.clientBinding);
    const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.search=new URLSearchParams({client_id:clientId,redirect_uri:origin+'/api/web/google/callback',response_type:'code',scope:'openid email',state,nonce:opaque(),code_challenge:opaque(),code_challenge_method:'S256',access_type:'online'});
    return send(res,200,{authorizationUrl:u.href,expiresAt:new Date(Date.now()+300000).toISOString()});
   }
   if(path==='/api/v1/auth/web/google/complete'){
    assert.equal(b.code,'ci-provider-code');assert.equal(b.clientBinding,attempts.get(b.state));assert.ok(attempts.delete(b.state));exchangeCount++;
    return send(res,200,mint(accounts[0]));
   }
   const token=req.headers.authorization?.slice(7),a=tokens.get(token);
   if(!a)return send(res,401,{error:'denied'});
   if(path==='/api/v1/me')return send(res,200,{data:{userId:a.userId,username:a.username,email:a.email,providers:a.providers}});
   if(path==='/api/v1/bookmarks'&&req.method==='GET')return send(res,200,{data:a.rows,nextCursor:null});
   if(path==='/api/v1/bookmarks'&&req.method==='POST'){
    assert.match(b.clientRequestId,/^[A-Za-z0-9_-]{43}$/);
    const u=new URL(b.url);u.hash='';const canonicalUrl=u.href;
    let row=a.rows.find(v=>v.canonicalUrl===canonicalUrl),alreadySaved=!!row;
    if(!row){row={id:randomUUID(),originalUrl:b.url,canonicalUrl,intent:b.intent??null,status:'UNREAD',createdAt:new Date().toISOString()};a.rows.unshift(row);}
    return send(res,201,{data:row,alreadySaved});
   }
   if(path==='/api/v1/auth/logout'){tokens.delete(token);return send(res,200,{accepted:true});}
   if(path==='/api/v1/auth/logout-all'){for(const [k,v] of tokens)if(v===a)tokens.delete(k);return send(res,200,{accepted:true});}
   throw Error('Unexpected synthetic API route');
  }catch(e){fixtureError=e;send(res,503,{error:'fixture_failure'});}
 });
 const apiOrigin=await listen(api);
 proxy=httpsServer(tls,(req,res)=>{
  const path=new URL(req.url,'https://127.0.0.1').pathname;
  if(path==='/api/web/google/callback')observed.push({attempt:/\b__Host-smart_collection_google=/.test(req.headers.cookie??''),session:/\b__Host-smart_collection=/.test(req.headers.cookie??''),site:req.headers['sec-fetch-site']});
  const upstream=httpRequest({host:'127.0.0.1',port:webPort,path:req.url,method:req.method,headers:req.headers},reply=>{
   res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
  });
  upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
 });
 origin=await listen(proxy);
 child=spawn(process.execPath,[resolve('apps/web/.output/server/index.mjs')],{env:{...process.env,NITRO_HOST:'127.0.0.1',NITRO_PORT:String(webPort),WEB_AUTH_PREVIEW:'true',WEB_GOOGLE_PREVIEW:'true',WEB_PUBLIC_ORIGIN:origin,WEB_API_ORIGIN:apiOrigin,WEB_GOOGLE_CLIENT_ID:clientId,NODE_EXTRA_CA_CERTS:join(dir,'cert.pem')},stdio:'inherit'});
 await waitServer();
 browser=await chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
 const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'});
 // Only fixture origins and an intercepted provider page; no real Google traffic.
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin===origin)return route.continue();
  if(url.origin==='https://accounts.google.com'&&url.pathname==='/o/oauth2/v2/auth'){
   const target=new URL(url.searchParams.get('redirect_uri'));
   assert.equal(target.origin,origin);assert.equal(target.pathname,'/api/web/google/callback');
   target.search=new URLSearchParams({state:url.searchParams.get('state'),code:'ci-provider-code'});
   return route.fulfill({contentType:'text/html',body:'<!doctype html><a id="authorize" href="'+target.href.replaceAll('&','&amp;')+'">Authorize fixture</a>'});
  }
  return route.abort();
 });
 const a=await context.newPage(),b=await context.newPage();
 const button=(p,name)=>p.getByRole('button',{name,exact:true});
 const heading=(p,name)=>p.getByRole('heading',{name,exact:true});
 const visible=async loc=>loc.waitFor({state:'visible',timeout:15000});
 const hidden=async loc=>loc.waitFor({state:'hidden',timeout:15000});
 const signIn=async(p,name)=>{
  await visible(p.locator('#email'));await p.locator('#email').fill(name+'@example.test');await p.locator('#password').fill('ci-only-fixture-password');
  await button(p,'登入').click();await visible(heading(p,'已登入'));await visible(p.getByText(name+'@example.test',{exact:true}));
 };
 const session=p=>p.evaluate(async()=>{
  const r=await fetch('/api/web/session',{headers:{'X-Smart-Collection-Web':'1'},cache:'no-store'});
  return {status:r.status,data:await r.json(),cache:r.headers.get('cache-control')};
 });
 await Promise.all([a.goto(origin),b.goto(origin)]);
 await visible(a.locator('#email'));await visible(b.locator('#email'));
 assert.equal(await a.evaluate(()=>window.isSecureContext&&typeof navigator.locks?.request==='function'&&typeof BroadcastChannel==='function'),true);
 await signIn(a,'alpha');await visible(b.getByText('alpha@example.test',{exact:true}));
 const cookies=await context.cookies(origin),main=cookies.find(v=>v.name==='__Host-smart_collection');
 assert.ok(main?.secure&&main.httpOnly);assert.equal(main.sameSite,'Strict');assert.equal(main.path,'/');
 assert.ok(!(await a.evaluate(()=>document.cookie)).includes('__Host-smart_collection'));
 const old=await session(a);assert.equal(old.status,200);assert.match(old.cache,/no-store/);
 await button(a,'載入我的收藏').click();await visible(a.getByText('alpha private collection',{exact:true}));

 // SOURCE-04d: browser UI fixture. Production BFF is separately tested
 // through the real private gateway; preview source routes stay disabled.
 await a.bringToFront();
 const sourceBookmarkId=accounts[0].rows[0].id,sourceSnapshotId=randomUUID(),sourceJobId=randomUUID();
 const version={snapshotId:sourceSnapshotId,captureMethod:'PLAIN_TEXT',parserVersion:1,capturedAt:new Date().toISOString(),retentionUntil:new Date(Date.now()+300000).toISOString(),coverage:'PARTIAL',contentTrust:'UNTRUSTED_SOURCE',truncated:false};
 const privacy={accessScope:'PRIVATE',sharingAuthorized:false,aiProcessingAuthorized:false};
 const literal='<img src=x onerror="window.sourceExecuted=true"> <script>window.sourceExecuted=true</script>';
 const analysisOne=randomUUID(),analysisTwo=randomUUID(),aiLiteral='<script>window.aiExecuted=true</script>';
 const aiEntry={analysisId:analysisOne,provider:'local-openai',model:'fixture-one',promptVersion:1,createdAt:version.capturedAt,retentionUntil:version.retentionUntil,analysisTrust:'UNVERIFIED_AI_OUTPUT',coverage:'PARTIAL',result:{summary:aiLiteral,keyPoints:[{text:'AI 重點',evidence:'原文引句'}],category:'TECHNOLOGY',tags:['AI']}};
 const aiJobId=randomUUID();let aiRequests=0,aiDone=false;
 let sourceRequests=0;
 await a.route('**/api/web/source/*',async route=>{
  const req=route.request(),input=req.postDataJSON(),kind=new URL(req.url()).pathname.split('/').at(-1);
  assert.equal(req.method(),'POST');assert.ok(req.headers()['x-csrf-token']);assert.equal(input.bookmarkId,sourceBookmarkId);
  let data;
  if(kind==='snapshots')data={bookmarkId:sourceBookmarkId,data:[version],nextCursor:null,...privacy};
  else if(kind==='snapshot'){assert.equal(input.snapshotId,sourceSnapshotId);data={...version,...privacy,bookmarkId:sourceBookmarkId,metadata:{title:'測試文章',description:null,author:null,publishedAt:null},articleText:literal};}
  else if(kind==='analyses'){assert.equal(input.snapshotId,sourceSnapshotId);data={bookmarkId:sourceBookmarkId,snapshotId:sourceSnapshotId,accessScope:'PRIVATE',sharingAuthorized:false,data:[aiEntry,{...aiEntry,analysisId:analysisTwo,model:'fixture-two',result:{...aiEntry.result,summary:'第二個模型摘要'}}]};}
  else if(kind==='analysis-jobs'||kind==='analysis-job'){
   assert.equal(input.snapshotId,sourceSnapshotId);
   if(kind==='analysis-jobs'){
    assert.equal(input.provider,'local-openai');assert.equal(input.model,'fixture-model');
    assert.equal(input.consent,'EXPLICIT_AI_ANALYSIS_PERMISSION');assert.equal(input.resultConsent,'EXPLICIT_AI_RESULT_STORAGE_PERMISSION');
    assert.match(input.requestId,/^[0-9a-f-]{36}$/);aiRequests++;
   }else{assert.equal(input.jobId,aiJobId);aiDone=true;}
   data={jobId:aiJobId,bookmarkId:sourceBookmarkId,snapshotId:sourceSnapshotId,provider:'local-openai',model:'fixture-model',status:aiDone?'COMPLETED':'AWAITING_APPROVAL',createdAt:version.capturedAt,expiresAt:version.retentionUntil,...(kind==='analysis-jobs'?{created:true}:{})};
  }
  else if(kind==='tasks'){assert.equal(input.operation,'INITIAL_CAPTURE');assert.equal(input.consent,'INITIAL_CAPTURE_PERMISSION');assert.match(input.requestId,/^[0-9a-f-]{36}$/);sourceRequests++;data={jobId:sourceJobId,status:'AWAITING_POLICY',expiresAt:new Date(Date.now()+60000).toISOString(),created:true,networkEnabled:false};}
  else if(kind==='task'){assert.equal(input.jobId,sourceJobId);data={jobId:sourceJobId,bookmarkId:sourceBookmarkId,operation:'INITIAL_CAPTURE',status:'CAPTURED',attemptCount:1,nextAttemptAt:null,resultCode:'SNAPSHOT_STORED',createdAt:version.capturedAt,expiresAt:version.retentionUntil,networkEnabled:false};}
  else throw Error('unexpected UI fixture source route');
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data),headers:{'cache-control':'no-store'}});
 });
 await button(a,'文章與版本').click();
 await visible(button(a,'閱讀此版本'));
 await button(a,'閱讀此版本').click();
 await visible(a.getByText(literal,{exact:true}));
 assert.equal(await a.locator('.source-reader img,.source-reader script').count(),0);
 assert.equal(await a.evaluate(()=>window.sourceExecuted),undefined);
 await button(a,'載入 AI 分析').click();
 await visible(a.getByText(aiLiteral,{exact:true}));
 assert.equal(await a.locator('.source-analysis script').count(),0);
 assert.equal(await a.evaluate(()=>window.aiExecuted),undefined);
 await a.locator('#source-ai-version').selectOption(analysisTwo);
 await visible(a.getByText('第二個模型摘要',{exact:true}));
 await hidden(a.getByText(aiLiteral,{exact:true}));
 await button(a,'關閉 AI 分析').click();
 await hidden(a.getByText('第二個模型摘要',{exact:true}));
 await button(a,'載入 AI 分析').click();
 await visible(a.getByText(aiLiteral,{exact:true}));
 // SOURCE-04j explicit dual consent, no automatic submission, manual status.
 await a.locator('#source-ai-model').fill('fixture-model');
 assert.equal(await button(a,'提交 AI 分析').isDisabled(),true);
 await a.getByLabel('同意將此版本正文提供指定本機模型分析',{exact:true}).check();
 assert.equal(await button(a,'提交 AI 分析').isDisabled(),true);
 await a.getByLabel('同意保存此次 AI 分析結果（受保存權與期限限制）',{exact:true}).check();
 await a.locator('#source-ai-model').fill('other-model');
 assert.equal(await button(a,'提交 AI 分析').isDisabled(),true);
 await a.locator('#source-ai-model').fill('fixture-model');
 await a.getByLabel('同意將此版本正文提供指定本機模型分析',{exact:true}).check();
 await a.getByLabel('同意保存此次 AI 分析結果（受保存權與期限限制）',{exact:true}).check();
 assert.equal(aiRequests,0);
 await button(a,'提交 AI 分析').click();
 await visible(a.getByText('AI 任務：等待授權',{exact:true}));
 assert.equal(aiRequests,1);
 await button(a,'查詢 AI 分析進度').click();
 await visible(a.getByText('AI 任務：分析完成',{exact:true}));
 await visible(a.getByText(aiLiteral,{exact:true}));
 assert.equal(aiRequests,1);
 await button(a,'關閉正文').click();
 await hidden(a.getByText(literal,{exact:true}));
 await hidden(a.getByText(aiLiteral,{exact:true}));
 a.once('dialog',dialog=>dialog.accept());
 await button(a,'擷取文章').click();await visible(a.getByText('任務：等待授權',{exact:true}));
 await button(a,'查詢擷取進度').click();await visible(a.getByText('任務：文章保存完成',{exact:true}));
 assert.equal(sourceRequests,1);
 await button(a,'關閉文章與版本').click();
 await a.unroute('**/api/web/source/*');

 await a.locator('#bookmark-url').fill('https://example.test/new-alpha');await a.locator('#bookmark-intent').fill('saved in browser');
 await button(a,'新增收藏').click();await visible(a.getByText('saved in browser',{exact:true}));
 await button(b,'登出目前裝置').click();await visible(b.locator('#email'));await visible(a.locator('#email'));await hidden(a.getByText('alpha private collection',{exact:true}));
 assert.equal((await context.cookies(origin)).some(v=>v.name==='__Host-smart_collection'),false);
 await signIn(b,'beta');await visible(a.getByText('beta@example.test',{exact:true}));
 const stale=await a.evaluate(async csrf=>{
  const r=await fetch('/api/web/bookmarks/list',{method:'POST',headers:{'X-Smart-Collection-Web':'1','Content-Type':'application/json','X-CSRF-Token':csrf},body:'{}'});return r.status;
 },old.data.csrfToken);
 assert.equal(stale,403);
 await button(a,'載入我的收藏').click();await visible(a.getByText('beta private collection',{exact:true}));await hidden(a.getByText('alpha private collection',{exact:true}));
 await button(b,'登出目前裝置').click();await visible(a.locator('#email'));await visible(b.locator('#email'));
 await button(a,'使用 Google 登入').click();await button(a,'前往 Google').click();await visible(a.locator('#authorize'));
 const attempt=(await context.cookies(origin)).find(v=>v.name==='__Host-smart_collection_google');
 assert.ok(attempt?.secure&&attempt.httpOnly);assert.equal(attempt.sameSite,'Lax');assert.equal(attempt.path,'/');
 await a.locator('#authorize').click();await visible(a.getByText('alpha@example.test',{exact:true}));await visible(b.getByText('alpha@example.test',{exact:true}));
 assert.deepEqual(observed,[{attempt:true,session:false,site:'cross-site'}]);assert.equal(exchangeCount,1);
 assert.equal((await context.cookies(origin)).some(v=>v.name==='__Host-smart_collection_google'),false);
 assert.equal(new URL(a.url()).search,'');
 assert.equal(await a.evaluate(()=>localStorage.length+sessionStorage.length),0);
 a.once('dialog',d=>d.accept());await button(a,'登出所有裝置').click();
 await visible(a.locator('#email'));await visible(b.locator('#email'));
 assert.equal(tokens.size,0);if(fixtureError)throw fixtureError;
 console.log('AUTH-07g2 PASS: real Chromium HTTPS cookies, email and synthetic Google navigation, owner isolation, stale CSRF, cross-tab logout and all-session logout.');
}finally{
 if(browser)await browser.close();
 if(child&&child.exitCode===null){child.kill();await Promise.race([new Promise(r=>child.once('exit',r)),delay(3000)]);if(child.exitCode===null)child.kill('SIGKILL');}
 for(const s of [proxy,api])if(s){s.closeAllConnections();await new Promise(r=>s.close(r));}
 await rm(dir,{recursive:true,force:true});
}

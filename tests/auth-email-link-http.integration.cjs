'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes,createHash}=require('node:crypto');
const {Pool}=require('pg');
const tls=require('node:tls'),{once}=require('node:events');
function decodeBody(message){
  const normalized=message.replace(/\r\n/g,'\n');
  const separator=normalized.indexOf('\n\n');
  assert.ok(separator>0,'missing MIME header/body separator');
  const headers=normalized.slice(0,separator).replace(/\n[ \t]+/g,' ');
  const body=normalized.slice(separator+2);
  assert.match(headers,/^Content-Type:\s*text\/plain\b/im);
  assert.match(headers,/charset\s*=\s*"?utf-8\b/i);
  const encoding=(headers.match(/^Content-Transfer-Encoding:\s*([^\s]+)/im)?.[1]??'7bit').toLowerCase();
  if(encoding==='base64'){
    const compact=body.replace(/\s/g,'');
    assert.match(compact,/^[A-Za-z0-9+/]+={0,2}$/);
    return Buffer.from(compact,'base64').toString('utf8');
  }
  if(encoding==='quoted-printable'){
    const unfolded=body.replace(/=\n/g,'');
    const bytes=[];
    for(let i=0;i<unfolded.length;i++){
      if(unfolded[i]==='='){
        const hex=unfolded.slice(i+1,i+3);
        assert.match(hex,/^[0-9a-f]{2}$/i,'invalid quoted-printable escape');
        bytes.push(parseInt(hex,16));i+=2;
      }else{
        const code=unfolded.charCodeAt(i);
        assert.ok(code<=127,'unexpected raw non-ASCII quoted-printable character');
        bytes.push(code);
      }
    }
    return Buffer.from(bytes).toString('utf8');
  }
  assert.ok(['7bit','8bit'].includes(encoding),'unexpected MIME transfer encoding');
  return body;
}

function fakeSmtp(socket,messages){
  let buffer='',data=false,body='',authed=false;
  socket.setEncoding('utf8');socket.on('error',()=>{});
  socket.write('220 localhost SMTP fixture\r\n');
  socket.on('data',chunk=>{
    buffer+=chunk;
    let index;
    while((index=buffer.indexOf('\r\n'))>=0){
      const line=buffer.slice(0,index);buffer=buffer.slice(index+2);
      if(data){if(line==='.') {messages.push(body);body='';data=false;socket.write('250 accepted\r\n');}else body+=line+'\n';continue;}
      if(/^EHLO /i.test(line))socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
      else if(/^AUTH PLAIN /i.test(line)){authed=Buffer.from(line.split(' ')[2],'base64').toString()==='\0ci-only\0ci-only-password';socket.write(authed?'235 authenticated\r\n':'535 denied\r\n');}
      else if(/^MAIL FROM:/i.test(line)||/^RCPT TO:/i.test(line))socket.write(authed?'250 OK\r\n':'530 auth required\r\n');
      else if(line==='DATA'){if(authed){data=true;socket.write('354 end with dot\r\n');}else socket.write('530 auth required\r\n');}
      else if(line==='QUIT')socket.end('221 bye\r\n');
      else socket.write('500 unsupported\r\n');
    }
  });
}
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;}
async function close(server){await new Promise(resolve=>server.close(resolve));}


const {NestFactory}=require('@nestjs/core');
const {AppModule}=require('./apps/api/dist/app.module.js');
const {readGooglePreview}=require('./apps/api/dist/auth-google-preview.js');
const {issueInvitation,checkInvitation}=require('./apps/api/dist/auth-invitations.cjs');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const prefix='elhttp_'+randomBytes(6).toString('hex'),email=prefix+'@gmail.com',ids=[],invites=[],states=[];
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const clientId='ci-http.apps.googleusercontent.com',clientSecret='ci-only-google-http-secret';
let redirectUri='https://example.test/api/v1/auth/google/callback';
const env={NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PREVIEW_HTTP:'true',AUTH_PREVIEW_REDIS_URL:'redis://redis:6379',AUTH_PREVIEW_RATE_SECRET_B64:randomBytes(32).toString('base64')};
const googleEnv={AUTH_PREVIEW_GOOGLE:'true',AUTH_PREVIEW_GOOGLE_RELAY:'true',AUTH_PREVIEW_GOOGLE_CLIENT_ID:clientId,AUTH_PREVIEW_GOOGLE_CLIENT_SECRET:clientSecret,AUTH_PREVIEW_GOOGLE_REDIRECT_URI:redirectUri,AUTH_PREVIEW_GOOGLE_STATE_KEY_B64:randomBytes(32).toString('base64')};
const webClientId='ci-web-email.apps.googleusercontent.com',webSecret='ci-only-web-email-secret',webUri='https://web.example.test/api/web/google/callback',webLinkUri='https://web.example.test/api/web/security/link-email/callback',webUnlinkUri='https://web.example.test/api/web/security/unlink-email/callback';
const webEnv={AUTH_PREVIEW_WEB_GOOGLE:'true',AUTH_PREVIEW_WEB_GOOGLE_CLIENT_ID:webClientId,AUTH_PREVIEW_WEB_GOOGLE_CLIENT_SECRET:webSecret,AUTH_PREVIEW_WEB_GOOGLE_REDIRECT_URI:webUri,AUTH_PREVIEW_WEB_GOOGLE_STATE_KEY_B64:randomBytes(32).toString('base64')};
const originalFetch=globalThis.fetch,codes=new Map();
let app,origin,calls=0,server;
const messages=[];
const hash=x=>createHash('sha256').update(x,'ascii').digest('hex');
async function start(enabled,webEnabled=false){
 Object.assign(process.env,env);delete process.env.DEMO_BEARER_TOKEN;
 if(enabled)Object.assign(process.env,googleEnv);else for(const k of Object.keys(googleEnv))delete process.env[k];
 if(webEnabled)Object.assign(process.env,webEnv);else for(const k of Object.keys(webEnv))delete process.env[k];
 app=await NestFactory.create(AppModule,{logger:false,abortOnError:false});
 app.setGlobalPrefix('api/v1',{exclude:['health']});
 await app.listen(0,'127.0.0.1');origin=await app.getUrl();
}
async function stop(){if(app){await app.close();app=null;}}
async function req(route,body,token,headers={}){
 return originalFetch(origin+'/api/v1/'+route,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
}
async function status(res,expected){assert.equal(res.status,expected);assert.equal(res.headers.get('cache-control'),'no-store');return res.json();}
async function begin(){
 const clientBinding=randomBytes(32).toString('base64url');
 const result=await status(await req('auth/google/begin',{clientBinding}),200);
 assert.ok(!JSON.stringify(result).includes(clientSecret));
 const url=new URL(result.authorizationUrl);assert.equal(url.origin,'https://accounts.google.com');assert.equal(url.searchParams.get('redirect_uri'),redirectUri);
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 const state=url.searchParams.get('state');states.push(hash(state));
 return {clientBinding,state,nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge')};
}
function callback(attempt,subject,claims={}){
 const code=randomBytes(24).toString('base64url');codes.set(code,{attempt,subject,claims});
 return {code,state:attempt.state,clientBinding:attempt.clientBinding};
}
async function main(){
 const {SignJWT}=await import('jose');
 globalThis.fetch=async(url,options)=>{
  if(url==='https://www.googleapis.com/oauth2/v3/certs')return new Response(JSON.stringify({keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci-http',alg:'RS256',use:'sig'}]}),{headers:{'content-type':'application/json'}});
  if(url!=='https://oauth2.googleapis.com/token')throw Error('unexpected outbound request');
  calls++;assert.equal(options.redirect,'error');const form=new URLSearchParams(options.body);
  const web=[webUri,webLinkUri,webUnlinkUri].includes(form.get('redirect_uri'));assert.equal(form.get('client_secret'),web?webSecret:clientSecret);assert.equal(form.get('client_id'),web?webClientId:clientId);assert.ok([webUri,webLinkUri,webUnlinkUri,redirectUri,new URL('/api/v1/auth/link/email/callback',redirectUri).href,new URL('/api/v1/auth/unlink/email/callback',redirectUri).href].includes(form.get('redirect_uri')));
  const proof=codes.get(form.get('code'));codes.delete(form.get('code'));
  if(!proof)return new Response('{}',{status:400});
  assert.equal(form.get('redirect_uri'),proof.attempt.redirectUri??redirectUri);
  assert.equal(createHash('sha256').update(form.get('code_verifier'),'ascii').digest('base64url'),proof.attempt.challenge);
  const access='ci-http-access',now=Math.floor(Date.now()/1000),at_hash=createHash('sha256').update(access,'ascii').digest().subarray(0,16).toString('base64url');
  const id_token=await new SignJWT({iss:'https://accounts.google.com',aud:web?webClientId:clientId,sub:proof.subject,iat:now,exp:now+3600,nonce:proof.attempt.nonce,at_hash,email,email_verified:true,...proof.claims}).setProtectedHeader({alg:'RS256',kid:'ci-http',typ:'JWT'}).sign(rsa.privateKey);
  return new Response(JSON.stringify({id_token,access_token:access,token_type:'Bearer'}),{headers:{'content-type':'application/json'}});
 };

 const target=prefix+'@example.test',password='amber river meadow 59',subject=prefix+'-existing';
 const u=(await pool.query("INSERT INTO auth_users(username) VALUES($1) RETURNING id",[prefix])).rows[0].id;ids.push(u);
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[u,subject]);await approveAccount(pool,u);
 const capture=async(route,query)=>originalFetch(origin+'/api/v1/'+route+'?'+new URLSearchParams(query),{redirect:'manual',signal:AbortSignal.timeout(10000)});
 async function login(){
  const attempt=await begin(),cb=callback(attempt,subject);
  assert.equal((await capture('auth/google/callback',{state:cb.state,code:cb.code})).status,200);
  const p=await status(await req('auth/google/complete',{state:cb.state,clientBinding:cb.clientBinding}),200);assert.equal(p.userId,u);return p;
 }
 await start(true,true);
 await status(await req('auth/web/link/email/begin',{email:target,clientBinding:randomBytes(32).toString('base64url')}),404);
 await status(await req('auth/link/email/begin',{email:target,clientBinding:randomBytes(32).toString('base64url')}),404);
 await stop();
 server=tls.createServer({key:Buffer.from(process.env.AUTH_TEST_TLS_KEY_B64,'base64'),cert:Buffer.from(process.env.AUTH_TEST_TLS_CERT_B64,'base64')},s=>fakeSmtp(s,messages));
 server.on('tlsClientError',()=>{});
 const port=await listen(server);
 Object.assign(process.env,{AUTH_PREVIEW_MAIL:'true',AUTH_PREVIEW_SMTP_HOST:'localhost',AUTH_PREVIEW_SMTP_PORT:String(port),AUTH_PREVIEW_SMTP_MODE:'implicit',AUTH_PREVIEW_SMTP_USER:'ci-only',AUTH_PREVIEW_SMTP_PASSWORD:'ci-only-password',AUTH_PREVIEW_SMTP_FROM:'sender@example.test'});
 await start(true);
 const pair=await login(),other=await login();
 const input={email:target,clientBinding:randomBytes(32).toString('base64url')};
 await status(await req('auth/link/email/begin',input),401);
 await status(await req('auth/link/email/begin',{...input,userId:u},pair.accessToken),400);
 const result=await status(await req('auth/link/email/begin',input,pair.accessToken),200);
 const url=new URL(result.authorizationUrl);
 assert.equal(url.searchParams.get('redirect_uri'),'https://example.test/api/v1/auth/link/email/callback');
 assert.equal(url.searchParams.get('prompt'),'select_account');
 const attempt={state:url.searchParams.get('state'),nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge'),clientBinding:input.clientBinding,redirectUri:url.searchParams.get('redirect_uri')};states.push(hash(attempt.state));
 const cb=callback(attempt,subject),body={...input,state:attempt.state};
 await status(await req('auth/link/email/request',body,pair.accessToken),409);
 await status(await req('auth/link/email/request',{...body,code:cb.code},pair.accessToken),400);
 assert.equal((await capture('auth/google/callback',{state:cb.state,code:cb.code})).status,401);
 const page=await capture('auth/link/email/callback',{state:cb.state,code:cb.code});assert.equal(page.status,200);
 assert.equal(page.headers.get('referrer-policy'),'no-referrer');
 const html=await page.text();assert.ok(!html.includes(cb.code)&&!html.includes(cb.state));
 await status(await req('auth/link/email/request',{...body,email:prefix+'_wrong@example.test'},pair.accessToken),401);
 await status(await req('auth/link/email/request',body,other.accessToken),401);
 assert.equal(messages.length,0);
 assert.deepEqual(await status(await req('auth/link/email/request',body,pair.accessToken),202),{accepted:true});
 assert.equal(messages.length,1);
 assert.ok(messages[0].split('\n').some(line=>line.trim()==='To: '+target));
 const code=decodeBody(messages[0]).split('\n').map(s=>s.trim()).find(s=>/^[A-Za-z0-9_-]{43}$/.test(s));assert.ok(code);
 // A fresh signed authorization within the real Redis mail cooldown cannot
 // send again or replace the already-issued mailbox challenge.
 const again=await status(await req('auth/link/email/begin',input,pair.accessToken),200);
 const againUrl=new URL(again.authorizationUrl);
 const againAttempt={state:againUrl.searchParams.get('state'),nonce:againUrl.searchParams.get('nonce'),challenge:againUrl.searchParams.get('code_challenge'),clientBinding:input.clientBinding,redirectUri:againUrl.searchParams.get('redirect_uri')};
 states.push(hash(againAttempt.state));
 const againCb=callback(againAttempt,subject);
 assert.equal((await capture('auth/link/email/callback',{state:againCb.state,code:againCb.code})).status,200);
 const beforeCooldown=calls;
 await status(await req('auth/link/email/request',{...input,state:againCb.state},pair.accessToken),401);
 assert.equal(calls,beforeCooldown+1,'second signed proof reached mail cooldown');
 assert.equal(messages.length,1,'cooldown must prevent another SMTP message');
 const activation={email:target,verificationToken:code,password};
 const stored=(await pool.query('SELECT token_hash FROM auth_email_link_challenges WHERE session_id=$1',[pair.sessionId])).rows[0];
 assert.equal(stored.token_hash,hash(code));
 await status(await req('auth/link/email/activate',activation,other.accessToken),401);
 await status(await req('auth/link/email/activate',{...activation,password:'short'},pair.accessToken),401);
 await status(await req('auth/link/email/activate',{...activation,verificationToken:randomBytes(32).toString('base64url')},pair.accessToken),401);
 assert.deepEqual(await status(await req('auth/link/email/activate',activation,pair.accessToken),200),{userId:u,provider:'EMAIL',requiresLogin:true});
 await status(await req('me',undefined,pair.accessToken),401);await status(await req('me',undefined,other.accessToken),401);
 const fresh=await status(await req('auth/login',{email:target,password}),200);assert.equal(fresh.userId,u);
 const google=await login();assert.equal(google.userId,u);
 assert.deepEqual((await status(await req('me',undefined,fresh.accessToken),200)).data.providers,['EMAIL','GOOGLE']);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='EMAIL_LINKED'",[u])).rowCount,1);
 assert.equal((await pool.query('SELECT session_id FROM auth_email_link_challenges WHERE user_id=$1',[u])).rowCount,0);
 // Removing Email requires proof of the exact retained Google subject.
 const saved=await req('bookmarks',{url:'https://example.test/'+prefix},fresh.accessToken);
 assert.equal(saved.status,201);const savedId=(await saved.json()).data.id;
 async function unlinkAttempt(token,proofSubject){
  const clientBinding=randomBytes(32).toString('base64url');
  const result=await status(await req('auth/unlink/email/begin',{clientBinding},token),200);
  const url=new URL(result.authorizationUrl);
  assert.equal(url.searchParams.get('redirect_uri'),'https://example.test/api/v1/auth/unlink/email/callback');
  assert.equal(url.searchParams.get('prompt'),'select_account');
  const attempt={state:url.searchParams.get('state'),nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge'),clientBinding,redirectUri:url.searchParams.get('redirect_uri')};
  states.push(hash(attempt.state));return callback(attempt,proofSubject);
 }
 await status(await req('auth/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')}),401);
 const bad=await unlinkAttempt(fresh.accessToken,prefix+'-wrong-subject');
 assert.equal((await capture('auth/unlink/email/callback',{state:bad.state,code:bad.code})).status,200);
 await status(await req('auth/unlink/email/complete',{state:bad.state,clientBinding:bad.clientBinding},fresh.accessToken),401);
 const good=await unlinkAttempt(fresh.accessToken,subject),unlinkBody={state:good.state,clientBinding:good.clientBinding};
 await status(await req('auth/unlink/email/complete',unlinkBody,fresh.accessToken),409);
 await status(await req('auth/unlink/email/complete',{...unlinkBody,code:good.code},fresh.accessToken),400);
 assert.equal((await capture('auth/link/email/callback',{state:good.state,code:good.code})).status,401);
 const unlinkPage=await capture('auth/unlink/email/callback',{state:good.state,code:good.code});assert.equal(unlinkPage.status,200);
 const unlinkHtml=await unlinkPage.text();assert.ok(!unlinkHtml.includes(good.code)&&!unlinkHtml.includes(good.state));
 await status(await req('auth/unlink/email/complete',unlinkBody,google.accessToken),401);
 assert.deepEqual(await status(await req('auth/unlink/email/complete',unlinkBody,fresh.accessToken),200),{userId:u,provider:'EMAIL',requiresLogin:true});
 await status(await req('me',undefined,fresh.accessToken),401);await status(await req('me',undefined,google.accessToken),401);
 await status(await req('auth/login',{email:target,password}),401);
 const retained=await login();
 const profile=(await status(await req('me',undefined,retained.accessToken),200)).data;
 assert.deepEqual(profile.providers,['GOOGLE']);assert.equal(profile.email,null);
 assert.equal((await (await req('bookmarks',undefined,retained.accessToken)).json()).data[0].id,savedId);
 await status(await req('auth/unlink/email/complete',unlinkBody,retained.accessToken),401);
 await status(await req('auth/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')},retained.accessToken),401);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='EMAIL_UNLINKED'",[u])).rowCount,1);
 // Separate Web-only account fixture avoids the existing account's mail cooldown.
 const wu=(await pool.query("INSERT INTO auth_users(username) VALUES($1) RETURNING id",[prefix+'_web'])).rows[0].id;ids.push(wu);
 const ws=prefix+'-web-existing',wt=prefix+'_web@example.test';
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[wu,ws]);await approveAccount(pool,wu);
 await stop();await start(false,true);
 async function webLogin(){
  const binding=randomBytes(32).toString('base64url');
  const begin=await status(await req('auth/web/google/begin',{clientBinding:binding}),200),url=new URL(begin.authorizationUrl);
  const attempt={state:url.searchParams.get('state'),nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge'),clientBinding:binding,redirectUri:webUri};states.push(hash(attempt.state));
  const p=await status(await req('auth/web/google/complete',callback(attempt,ws)),200);assert.equal(p.userId,wu);
  await status(await req('me',undefined,p.accessToken),200);return p;
 }
 const wp=await webLogin(),wo=await webLogin(),wi={email:wt,clientBinding:randomBytes(32).toString('base64url')};
 await status(await req('auth/link/email/begin',wi,wp.accessToken),404);
 await status(await req('auth/web/link/email/begin',wi),401);
 await status(await req('auth/web/link/email/begin',wi,wp.accessToken,{Origin:'https://web.example.test'}),403);
 await status(await req('auth/web/link/email/begin',{...wi,userId:u},wp.accessToken),400);
 const wb=await status(await req('auth/web/link/email/begin',wi,wp.accessToken),200),wurl=new URL(wb.authorizationUrl);
 assert.equal(wurl.searchParams.get('redirect_uri'),webLinkUri);assert.equal(wurl.searchParams.get('prompt'),'select_account');assert.equal(wurl.searchParams.get('client_id'),webClientId);
 const wa={state:wurl.searchParams.get('state'),nonce:wurl.searchParams.get('nonce'),challenge:wurl.searchParams.get('code_challenge'),clientBinding:wi.clientBinding,redirectUri:webLinkUri};states.push(hash(wa.state));
 const wc=callback(wa,ws),wr={...wi,state:wc.state,code:wc.code},before=calls,mailCount=messages.length;
 await status(await req('auth/web/link/email/request',{...wr,email:target},wp.accessToken),401);
 await status(await req('auth/web/link/email/request',wr,wo.accessToken),401);
 await status(await req('auth/web/google/complete',wc),401);
 assert.equal(calls,before);assert.equal(messages.length,mailCount);
 assert.deepEqual(await status(await req('auth/web/link/email/request',wr,wp.accessToken),202),{accepted:true});
 assert.equal(messages.length,mailCount+1);
 assert.ok(messages.at(-1).split('\n').some(line=>line.trim()==='To: '+wt));
 const wcode=decodeBody(messages.at(-1)).split('\n').map(s=>s.trim()).find(s=>/^[A-Za-z0-9_-]{43}$/.test(s));assert.ok(wcode);
 const wactivation={email:wt,verificationToken:wcode,password};
 await status(await req('auth/web/link/email/activate',wactivation,wo.accessToken),401);
 await status(await req('auth/web/link/email/activate',{...wactivation,verificationToken:randomBytes(32).toString('base64url')},wp.accessToken),401);
 const wsave=await req('bookmarks',{url:'https://example.test/'+prefix+'_web'},wp.accessToken);assert.equal(wsave.status,201);
 const wsaveId=(await wsave.json()).data.id;
 assert.deepEqual(await status(await req('auth/web/link/email/activate',wactivation,wp.accessToken),200),{userId:wu,provider:'EMAIL',requiresLogin:true});
 await status(await req('me',undefined,wp.accessToken),401);await status(await req('me',undefined,wo.accessToken),401);
 const wf=await status(await req('auth/login',{email:wt,password}),200);assert.equal(wf.userId,wu);
 assert.deepEqual((await status(await req('me',undefined,wf.accessToken),200)).data.providers,['EMAIL','GOOGLE']);
 await status(await req('auth/web/link/email/activate',wactivation,wf.accessToken),401);
 assert.equal((await (await req('bookmarks',undefined,wf.accessToken)).json()).data[0].id,wsaveId);
 // Web unlink does not require native relay or SMTP, and retains the exact Google subject.
 const wother=await webLogin();
 await status(await req('auth/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')},wf.accessToken),404);
 await status(await req('auth/web/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')}),401);
 await status(await req('auth/web/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')},wf.accessToken,{Origin:'https://web.example.test'}),403);
 async function webUnlinkAttempt(proofSubject){
  const clientBinding=randomBytes(32).toString('base64url');
  const begun=await status(await req('auth/web/unlink/email/begin',{clientBinding},wf.accessToken),200);
  const url=new URL(begun.authorizationUrl);
  assert.equal(url.searchParams.get('redirect_uri'),webUnlinkUri);
  assert.equal(url.searchParams.get('client_id'),webClientId);
  assert.equal(url.searchParams.get('prompt'),'select_account');
  const attempt={state:url.searchParams.get('state'),nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge'),clientBinding,redirectUri:webUnlinkUri};states.push(hash(attempt.state));
  return callback(attempt,proofSubject);
 }
 const wrong=await webUnlinkAttempt(ws+'-wrong');
 await status(await req('auth/web/unlink/email/complete',wrong,wf.accessToken),401);
 assert.deepEqual((await status(await req('me',undefined,wf.accessToken),200)).data.providers,['EMAIL','GOOGLE']);
 const correct=await webUnlinkAttempt(ws),beforeUnlink=calls;
 await status(await req('auth/web/unlink/email/complete',{...correct,userId:u},wf.accessToken),400);
 await status(await req('auth/web/unlink/email/complete',{...correct,clientBinding:randomBytes(32).toString('base64url')},wf.accessToken),401);
 await status(await req('auth/web/unlink/email/complete',correct,wother.accessToken),401);
 await status(await req('auth/web/google/complete',correct),401);
 assert.equal(calls,beforeUnlink);
 assert.deepEqual(await status(await req('auth/web/unlink/email/complete',correct,wf.accessToken),200),{userId:wu,provider:'EMAIL',requiresLogin:true});
 await status(await req('me',undefined,wf.accessToken),401);
 await status(await req('me',undefined,wother.accessToken),401);
 await status(await req('auth/login',{email:wt,password}),401);
 const wretained=await webLogin();
 const wprofile=(await status(await req('me',undefined,wretained.accessToken),200)).data;
 assert.deepEqual(wprofile.providers,['GOOGLE']);assert.equal(wprofile.email,null);
 assert.equal((await (await req('bookmarks',undefined,wretained.accessToken)).json()).data[0].id,wsaveId);
 await status(await req('auth/web/unlink/email/complete',correct,wretained.accessToken),401);
 await status(await req('auth/web/unlink/email/begin',{clientBinding:randomBytes(32).toString('base64url')},wretained.accessToken),401);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='EMAIL_UNLINKED'",[wu])).rowCount,1);
 console.log('AUTH-07f2d1 PASS: isolated Web Email unlink, exact retained Google proof, session revocation and preserved owner.');
 console.log('AUTH-07f2c1 PASS: Web-only direct Google proof, TLS mailbox verification, exact session and retained owner.');
 console.log('AUTH-06a4b2/b3 PASS: signed Google relay, real TLS mailbox proof, session isolation and retained account.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-06a4b2/b3 FAIL:',e.name,e.message,e.stack?.split('\n').filter(line=>line.includes('[stdin]')).slice(0,3).join('\n'));process.exitCode=1;}finally{
 try{await stop();if(server)await close(server);await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);await pool.query('DELETE FROM bookmarks WHERE owner_id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}
 globalThis.fetch=originalFetch;await pool.end();
}})();

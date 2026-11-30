'use strict';
const assert=require('node:assert/strict'),tls=require('node:tls'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {Pool}=require('pg');
const {issueInvitation}=require('./apps/api/dist/auth-invitations.cjs');
const {readMailPreview}=require('./apps/api/dist/auth-mail-preview.js');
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

const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const prefix='invitehttp_'+randomBytes(5).toString('hex'),email=prefix+'@example.test',password='violet comet orchard 47';
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const env={...process.env,NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PREVIEW_HTTP:'true',AUTH_PREVIEW_REDIS_URL:'redis://redis:6379',AUTH_PREVIEW_RATE_SECRET_B64:randomBytes(32).toString('base64'),PORT:'3103'};
delete env.DEMO_BEARER_TOKEN;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'invite-http-')),messages=[],invites=[],users=[];
const cert=Buffer.from(process.env.AUTH_TEST_TLS_CERT_B64??'','base64'),privateKey=Buffer.from(process.env.AUTH_TEST_TLS_KEY_B64??'','base64');
const certPath=path.join(dir,'cert.pem');fs.writeFileSync(certPath,cert,{mode:0o600});
let server,child,logs='';
const origin='http://127.0.0.1:3103/api/v1/';
async function req(route,body,token,headers={}){
 return fetch(origin+route,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)});
}
async function stop(){
 if(child&&child.exitCode===null&&child.signalCode===null){const ended=once(child,'exit');child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),3000);await ended;clearTimeout(timer);}child=null;
}
async function start(extra={}){
 logs='';child=spawn(process.execPath,['apps/api/dist/main.js'],{env:{...env,...extra},stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk.toString()).slice(-4000);});
 for(let i=0;i<100;i++){if(child.exitCode!==null)break;try{if((await fetch('http://127.0.0.1:3103/health',{signal:AbortSignal.timeout(500)})).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}
 throw Error('preview startup failed: '+logs);
}
async function status(res,expected){assert.equal(res.status,expected);assert.equal(res.headers.get('cache-control'),'no-store');return res.json();}
async function main(){
 assert.equal(readMailPreview({},false),null);
 assert.throws(()=>readMailPreview({AUTH_PREVIEW_MAIL:'true',NODE_ENV:'production'},true));
 assert.throws(()=>readMailPreview({AUTH_PREVIEW_MAIL:'true',NODE_ENV:'test'},true));
 assert.throws(()=>readMailPreview({AUTH_PREVIEW_SMTP_HOST:'localhost'},true));
 await start();
 await status(await req('auth/invite/email/request',{email,invitationToken:randomBytes(32).toString('base64url')}),404);
 await stop();
 server=tls.createServer({key:privateKey,cert},s=>fakeSmtp(s,messages));
 server.on('tlsClientError',()=>{});
 const port=await listen(server);
 const mailEnv={AUTH_PREVIEW_MAIL:'true',AUTH_PREVIEW_SMTP_HOST:'localhost',AUTH_PREVIEW_SMTP_PORT:String(port),AUTH_PREVIEW_SMTP_MODE:'implicit',AUTH_PREVIEW_SMTP_USER:'ci-only',AUTH_PREVIEW_SMTP_PASSWORD:'ci-only-password',AUTH_PREVIEW_SMTP_FROM:'sender@example.test',NODE_EXTRA_CA_CERTS:certPath};
 await start(mailEnv);
 const inv=await issueInvitation(pool,{provider:'EMAIL',email});invites.push(inv.id);
 const body={email,invitationToken:inv.token};
 await status(await req('auth/invite/email/request',{...body,userId:'x'}),400);
 await status(await req('auth/invite/email/request',body,undefined,{Origin:'https://example.test'}),403);
 const wrongEmail=prefix+'_wrong@example.test';
 await status(await req('auth/invite/email/request',{email:wrongEmail,invitationToken:inv.token}),401);
 assert.equal(messages.length,0);
 const response=await status(await req('auth/invite/email/request',body),202);
 assert.deepEqual(response,{accepted:true});assert.equal(messages.length,1);
 const decoded=decodeBody(messages[0]);assert.match(messages[0],new RegExp('^To: '+email.replaceAll('.','\\.')+'$','im'));
 const code=decoded.split('\n').map(s=>s.trim()).find(s=>/^[A-Za-z0-9_-]{43}$/.test(s));assert.ok(code);
 assert.ok(!JSON.stringify(response).includes(code));
 assert.equal((await pool.query('SELECT id FROM auth_users WHERE primary_email=$1',[email])).rowCount,0);
 const activation={...body,verificationToken:code,username:prefix,password};
 await status(await req('auth/invite/email/activate',{...activation,verificationToken:randomBytes(32).toString('base64url')}),401);
 const result=await status(await req('auth/invite/email/activate',activation),200);users.push(result.userId);
 assert.deepEqual(result,{userId:result.userId,email,requiresVerification:false});
 assert.equal((await pool.query('SELECT admission_status FROM auth_users WHERE id=$1',[result.userId])).rows[0].admission_status,'APPROVED');
 assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE user_id=$1',[result.userId])).rowCount,0);
 await status(await req('auth/invite/email/activate',activation),401);
 const pair=await status(await req('auth/login',{email,password}),200);assert.equal(pair.userId,result.userId);
 const profile=await status(await req('me',undefined,pair.accessToken),200);assert.equal(profile.data.email,email);
 const hidden=await fetch('http://127.0.0.1:3000/api/v1/auth/invite/email/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(hidden.status,404);
 console.log('AUTH-06a2a PASS: real TLS SMTP invitation, no public registration, mailbox proof, one-time consumption and native login.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-06a2a FAIL:',e.name,e.message);process.exitCode=1;}finally{
 await stop();if(server)await close(server);
 try{await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[invites]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[users]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}
 await pool.end();fs.rmSync(dir,{recursive:true,force:true});
}})();

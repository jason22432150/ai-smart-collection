'use strict';
// Local TLS SMTP fixture only. No external recipients or real credentials.
const assert=require('node:assert/strict');
const tls=require('node:tls');
const net=require('node:net');
const fs=require('node:fs');
const {once}=require('node:events');
const {createAuthMailer,AuthMailDeliveryError}=require('../apps/api/src/auth-mailer.cjs');
const token='A'.repeat(43);
const envelope={targetEmail:'fixture@example.test',token,expiresAt:new Date(Date.now()+900000).toISOString()};
const config={host:'localhost',mode:'implicit',user:'ci-only',password:'ci-only-password',from:'sender@example.test'};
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
async function main(){
  const messages=[];
  const trusted=tls.createServer({key:fs.readFileSync(process.env.AUTH_TEST_TLS_KEY),cert:fs.readFileSync(process.env.AUTH_TEST_TLS_CERT)},s=>fakeSmtp(s,messages));
  trusted.on('tlsClientError',()=>{});
  const trustedPort=await listen(trusted);
  try{
    const mailer=createAuthMailer({...config,port:trustedPort});
    assert.deepEqual(await mailer.send('EMAIL_VERIFY',envelope),{accepted:true});
    assert.deepEqual(await mailer.send('PASSWORD_RESET',envelope),{accepted:true});
    assert.equal(messages.length,2);
    for(const m of messages){assert.match(m,/To: fixture@example.test/i);assert.match(m,/From:.*sender@example.test/i);assert.ok(m.includes(token));}
    await assert.rejects(mailer.send('UNKNOWN',envelope),TypeError);
    await assert.rejects(mailer.send('EMAIL_VERIFY',{...envelope,targetEmail:'fixture@example.test\r\nBcc:bad@example.test'}),TypeError);
    await assert.rejects(mailer.send('EMAIL_VERIFY',{...envelope,expiresAt:new Date(0).toISOString()}),TypeError);
    assert.throws(()=>createAuthMailer({...config,port:25,mode:undefined}),TypeError);
    assert.throws(()=>createAuthMailer({...config,port:trustedPort,mode:'plaintext'}),TypeError);
    assert.equal(messages.length,2);
  }finally{await close(trusted);}
  const untrusted=tls.createServer({key:fs.readFileSync(process.env.AUTH_TEST_UNTRUSTED_KEY),cert:fs.readFileSync(process.env.AUTH_TEST_UNTRUSTED_CERT)},s=>fakeSmtp(s,messages));
  untrusted.on('tlsClientError',()=>{});
  const untrustedPort=await listen(untrusted);
  try{await assert.rejects(createAuthMailer({...config,port:untrustedPort}).send('EMAIL_VERIFY',envelope),AuthMailDeliveryError);}finally{await close(untrusted);}
  assert.equal(messages.length,2);
  let sentAuth=false;
  const plaintext=net.createServer(s=>{
    s.setEncoding('utf8');s.on('error',()=>{});s.write('220 localhost fixture\r\n');
    s.on('data',chunk=>{if(/AUTH /i.test(chunk))sentAuth=true;if(/EHLO /i.test(chunk))s.write('250 localhost\r\n');else if(/STARTTLS/i.test(chunk))s.write('454 unavailable\r\n');else if(/QUIT/i.test(chunk))s.end('221 bye\r\n');});
  });
  const plaintextPort=await listen(plaintext);
  try{await assert.rejects(createAuthMailer({...config,port:plaintextPort,mode:'starttls'}).send('PASSWORD_RESET',envelope),AuthMailDeliveryError);}finally{await close(plaintext);}
  assert.equal(sentAuth,false);
  console.log('AUTH-02e2 SMTP adapter PASS: TLS trust, purpose-bound templates, input validation, no plaintext fallback.');
}
main().catch(e=>{console.error('SMTP adapter test failed:',e.name,e.message);process.exitCode=1;});

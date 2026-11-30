'use strict';
require('reflect-metadata');
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {NestFactory}=require('@nestjs/core');
const {AppModule}=require('./apps/api/dist/app.module.js');
const {readGooglePreview}=require('./apps/api/dist/auth-google-preview.js');
const {issueInvitation,checkInvitation}=require('./apps/api/dist/auth-invitations.cjs');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const prefix='ghttp_'+randomBytes(6).toString('hex'),email=prefix+'@gmail.com',ids=[],invites=[],states=[];
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const clientId='ci-http.apps.googleusercontent.com',clientSecret='ci-only-google-http-secret';
let redirectUri='https://example.test/google/callback';
const env={NODE_ENV:'test',AUTH_MODE:'jwt-preview',ALLOW_DEMO_AUTH:'false',AUTH_PREVIEW_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PREVIEW_HTTP:'true',AUTH_PREVIEW_REDIS_URL:'redis://redis:6379',AUTH_PREVIEW_RATE_SECRET_B64:randomBytes(32).toString('base64')};
const googleEnv={AUTH_PREVIEW_GOOGLE:'true',AUTH_PREVIEW_GOOGLE_CLIENT_ID:clientId,AUTH_PREVIEW_GOOGLE_CLIENT_SECRET:clientSecret,AUTH_PREVIEW_GOOGLE_REDIRECT_URI:redirectUri,AUTH_PREVIEW_GOOGLE_STATE_KEY_B64:randomBytes(32).toString('base64')};
const originalFetch=globalThis.fetch,codes=new Map();
let app,origin,calls=0;
const hash=x=>createHash('sha256').update(x,'ascii').digest('hex');
async function start(enabled){
 Object.assign(process.env,env);delete process.env.DEMO_BEARER_TOKEN;
 if(enabled)Object.assign(process.env,googleEnv);else for(const k of Object.keys(googleEnv))delete process.env[k];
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
  assert.equal(form.get('client_secret'),clientSecret);assert.equal(form.get('client_id'),clientId);assert.ok([redirectUri,new URL('/api/v1/auth/link/google/callback',redirectUri).href].includes(form.get('redirect_uri')));
  const proof=codes.get(form.get('code'));codes.delete(form.get('code'));
  if(!proof)return new Response('{}',{status:400});
  assert.equal(form.get('redirect_uri'),proof.attempt.redirectUri??redirectUri);
  assert.equal(createHash('sha256').update(form.get('code_verifier'),'ascii').digest('base64url'),proof.attempt.challenge);
  const access='ci-http-access',now=Math.floor(Date.now()/1000),at_hash=createHash('sha256').update(access,'ascii').digest().subarray(0,16).toString('base64url');
  const id_token=await new SignJWT({iss:'https://accounts.google.com',aud:clientId,sub:proof.subject,iat:now,exp:now+3600,nonce:proof.attempt.nonce,at_hash,email,email_verified:true,...proof.claims}).setProtectedHeader({alg:'RS256',kid:'ci-http',typ:'JWT'}).sign(rsa.privateKey);
  return new Response(JSON.stringify({id_token,access_token:access,token_type:'Bearer'}),{headers:{'content-type':'application/json'}});
 };
 assert.equal(readGooglePreview({},false),null);
 assert.throws(()=>readGooglePreview({...env,...googleEnv,NODE_ENV:'production'},true));
 assert.throws(()=>readGooglePreview({...env,...googleEnv,AUTH_PREVIEW_GOOGLE_STATE_KEY_B64:env.AUTH_PREVIEW_RATE_SECRET_B64},true));
 await start(false);
 await status(await req('auth/google/begin',{clientBinding:randomBytes(32).toString('base64url')}),404);
 await stop();await start(true);
 await status(await req('auth/link/google/reauth',{password:'invalid'}),404);
 const a=await registerEmailAccount(pool,{username:prefix,email,password:'violet comet orchard 47'});ids.push(a.userId);
 const verification=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,verification.token,'violet comet orchard 47');await approveAccount(pool,a.userId);
 const subject=prefix+'-subject',invite=await issueInvitation(pool,{provider:'GOOGLE',email});invites.push(invite.id);
 await status(await req('auth/google/begin',{clientBinding:'invalid'}),401);
 await status(await req('auth/google/begin',{clientBinding:randomBytes(32).toString('base64url'),redirectUri:'https://evil.test'}),400);
 await status(await req('auth/google/begin',{clientBinding:randomBytes(32).toString('base64url')},undefined,{Origin:'https://example.test'}),403);
 const first=callback(await begin(),subject);
 await status(await req('auth/google/complete',first),401);
 const wrong=callback(await begin(),subject,{email:'wrong@gmail.com'});
 await status(await req('auth/google/complete',{...wrong,invitationToken:invite.token}),401);
 assert.equal(await checkInvitation(pool,invite.token,{provider:'GOOGLE',email}),true);
 const cb=callback(await begin(),subject),body={...cb,invitationToken:invite.token,deviceLabel:'Google CI'};
 const before=calls;
 await status(await req('auth/google/complete',{...body,clientBinding:randomBytes(32).toString('base64url')}),401);
 await status(await req('auth/google/complete',{...body,userId:a.userId}),400);
 assert.equal(calls,before);
 const pair=await status(await req('auth/google/complete',body),200);ids.push(pair.userId);
 assert.notEqual(pair.userId,a.userId);assert.equal(await checkInvitation(pool,invite.token,{provider:'GOOGLE',email}),false);
 assert.equal((await status(await req('me',undefined,pair.accessToken),200)).data.providers[0],'GOOGLE');
 await status(await req('auth/google/complete',body),401);
 const returning=await status(await req('auth/google/complete',callback(await begin(),subject,{email_verified:false})),200);assert.equal(returning.userId,pair.userId);
 await status(await req('auth/google/complete',{...callback(await begin(),prefix+'-new'),invitationToken:invite.token}),401);
 await status(await req('auth/google/complete',callback(await begin(),subject,{nonce:'wrong'})),401);
 await suspendAccount(pool,pair.userId);
 await status(await req('auth/google/complete',callback(await begin(),subject)),401);
 await status(await req('me',undefined,returning.accessToken),401);
 // Relay mode has a distinct server-side profile and fixed HTTPS callback path.
 await stop();
 redirectUri='https://example.test/api/v1/auth/google/callback';
 googleEnv.AUTH_PREVIEW_GOOGLE_REDIRECT_URI=redirectUri;
 googleEnv.AUTH_PREVIEW_GOOGLE_RELAY='true';
 await start(true);
 const relayInvite=await issueInvitation(pool,{provider:'GOOGLE',email});invites.push(relayInvite.id);
 const attempt=await begin(),cbRelay=callback(attempt,prefix+'-relay'),relayBody={state:attempt.state,clientBinding:attempt.clientBinding,invitationToken:relayInvite.token};
 const requestCallback=async(query)=>originalFetch(origin+'/api/v1/auth/google/callback?'+new URLSearchParams(query),{redirect:'manual',signal:AbortSignal.timeout(10000)});
 const beforeRelay=calls;
 await status(await req('auth/google/complete',relayBody),409);
 await status(await req('auth/google/complete',{...relayBody,code:cbRelay.code}),400);
 await status(await req('auth/google/complete',{...relayBody,clientBinding:randomBytes(32).toString('base64url')}),401);
 assert.equal(calls,beforeRelay);
 const page=await requestCallback({state:attempt.state,code:cbRelay.code,scope:'openid email',authuser:'0'});
 assert.equal(page.status,200);assert.equal(page.headers.get('cache-control'),'no-store');assert.equal(page.headers.get('referrer-policy'),'no-referrer');
 assert.match(page.headers.get('content-security-policy'),/default-src 'none'/);
 const html=await page.text();assert.ok(html.includes('aismartcollection://oauth/return'));assert.ok(!html.includes(cbRelay.code));assert.ok(!html.includes(attempt.state));
 assert.equal(calls,beforeRelay);
 const stored=(await pool.query('SELECT callback_outcome,callback_ciphertext FROM auth_oidc_attempts WHERE state_hash=$1',[hash(attempt.state)])).rows[0];
 assert.equal(stored.callback_outcome,'CODE');assert.ok(Buffer.isBuffer(stored.callback_ciphertext));assert.ok(!stored.callback_ciphertext.includes(Buffer.from(cbRelay.code)));
 assert.equal((await requestCallback({state:attempt.state,code:cbRelay.code})).status,401);
 const relayed=await status(await req('auth/google/complete',relayBody),200);ids.push(relayed.userId);
 assert.notEqual(relayed.userId,a.userId);assert.equal(calls,beforeRelay+1);
 assert.equal((await status(await req('me',undefined,relayed.accessToken),200)).data.userId,relayed.userId);
 await status(await req('auth/google/complete',relayBody),401);
 const cancel=await begin();
 assert.equal((await requestCallback({state:cancel.state,error:'access_denied'})).status,200);
 await status(await req('auth/google/complete',{state:cancel.state,clientBinding:cancel.clientBinding}),401);
 assert.equal((await pool.query('SELECT state_hash FROM auth_oidc_attempts WHERE state_hash=$1',[hash(cancel.state)])).rowCount,0);
 const expired=await begin();
 await pool.query("UPDATE auth_oidc_attempts SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE state_hash=$1",[hash(expired.state)]);
 assert.equal((await requestCallback({state:expired.state,code:'expired-code'})).status,401);
 await status(await req('auth/google/complete',{state:expired.state,clientBinding:expired.clientBinding}),401);
 assert.equal((await requestCallback({state:randomBytes(32).toString('base64url'),code:'unknown-code'})).status,401);
 assert.equal((await requestCallback({state:expired.state,code:'x',error:'access_denied'})).status,400);
 assert.equal(calls,beforeRelay+1);
 // Explicit linking uses the retained Email credential, not another account's invitation.
 const password='violet comet orchard 47';
 const emailPair=await status(await req('auth/login',{email,password}),200);
 const extraPair=await status(await req('auth/login',{email,password}),200);
 await status(await req('auth/link/google/reauth',{password}),401);
 await status(await req('auth/link/google/reauth',{password:'wrong password long enough'},emailPair.accessToken),401);
 await status(await req('auth/link/google/reauth',{password,userId:relayed.userId},emailPair.accessToken),400);
 const grantResult=await status(await req('auth/link/google/reauth',{password},emailPair.accessToken),200);
 const clientBinding=randomBytes(32).toString('base64url'),linkBody={grant:grantResult.grant,clientBinding};
 await status(await req('auth/link/google/begin',linkBody,extraPair.accessToken),401);
 const link=await status(await req('auth/link/google/begin',linkBody,emailPair.accessToken),200);
 const linkUrl=new URL(link.authorizationUrl);
 assert.equal(linkUrl.searchParams.get('redirect_uri'),'https://example.test/api/v1/auth/link/google/callback');
 assert.equal(linkUrl.searchParams.get('prompt'),'select_account');
 assert.ok(!link.authorizationUrl.includes(grantResult.grant));
 const linkAttempt={state:linkUrl.searchParams.get('state'),nonce:linkUrl.searchParams.get('nonce'),challenge:linkUrl.searchParams.get('code_challenge'),clientBinding,redirectUri:linkUrl.searchParams.get('redirect_uri')};
 states.push(hash(linkAttempt.state));
 const linkSubject=prefix+'-linked',linkCode=callback(linkAttempt,linkSubject),completeBody={...linkBody,state:linkAttempt.state};
 await status(await req('auth/link/google/complete',completeBody,emailPair.accessToken),409);
 await status(await req('auth/link/google/complete',{...completeBody,code:linkCode.code},emailPair.accessToken),400);
 assert.equal((await requestCallback({state:linkAttempt.state,code:linkCode.code})).status,401);
 const linkPage=await originalFetch(origin+'/api/v1/auth/link/google/callback?'+new URLSearchParams({state:linkAttempt.state,code:linkCode.code}),{redirect:'manual',signal:AbortSignal.timeout(10000)});
 assert.equal(linkPage.status,200);assert.equal(linkPage.headers.get('referrer-policy'),'no-referrer');
 const linkHtml=await linkPage.text();assert.ok(!linkHtml.includes(linkCode.code));assert.ok(!linkHtml.includes(linkAttempt.state));
 await status(await req('auth/link/google/complete',{...completeBody,clientBinding:randomBytes(32).toString('base64url')},emailPair.accessToken),401);
 const linked=await status(await req('auth/link/google/complete',completeBody,emailPair.accessToken),200);
 assert.deepEqual(linked,{userId:a.userId,provider:'GOOGLE',requiresLogin:true});
 await status(await req('me',undefined,emailPair.accessToken),401);
 await status(await req('me',undefined,extraPair.accessToken),401);
 const freshEmail=await status(await req('auth/login',{email,password}),200);
 const linkedLoginAttempt=await begin(),linkedLoginCode=callback(linkedLoginAttempt,linkSubject);
 assert.equal((await requestCallback({state:linkedLoginAttempt.state,code:linkedLoginCode.code})).status,200);
 const freshGoogle=await status(await req('auth/google/complete',{state:linkedLoginAttempt.state,clientBinding:linkedLoginAttempt.clientBinding}),200);
 assert.equal(freshGoogle.userId,a.userId);assert.equal(freshEmail.userId,a.userId);
 assert.deepEqual((await status(await req('me',undefined,freshGoogle.accessToken),200)).data.providers,['EMAIL','GOOGLE']);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=$1 AND event_type='GOOGLE_LINKED'",[a.userId])).rowCount,1);
 console.log('AUTH-06a3a/b/06a4b1 PASS: Google login, encrypted callback and explicit Google linking with retained Email proof.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-06a3a/b/06a4b1 FAIL:',e.name,e.message);process.exitCode=1;}finally{
 try{await stop();await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[invites]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}
 globalThis.fetch=originalFetch;await pool.end();
}})();

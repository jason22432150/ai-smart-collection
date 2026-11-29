'use strict';
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createOidcAttemptService,OidcAttemptRejectedError}=require('./apps/api/dist/auth-oidc-attempt.cjs');
const {createGoogleOidcService}=require('./apps/api/dist/auth-google-oidc.cjs');
const {createEmailLinkService,EmailLinkRejectedError,EmailLinkUnavailableError}=require('./apps/api/dist/auth-email-link.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='elink_'+randomBytes(5).toString('hex'),ids=[],states=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const clientBinding=randomBytes(32).toString('base64url'),limiter={check:async()=>({allowed:true})};
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const common={provider:'GOOGLE',clientId:'ci-test.apps.googleusercontent.com',redirectUri:'https://example.test/google/callback'};
const profiles=[{...common,id:'login',purpose:'LOGIN'},{...common,id:'link',purpose:'LINK_EMAIL'}];
const attempts=createOidcAttemptService({pool,limiter,secret:randomBytes(32),profiles});
let response;
const fetcher=async url=>new Response(JSON.stringify(url.includes('/token')?response:{keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci',alg:'RS256',use:'sig'}]}),{headers:{'content-type':'application/json'}});
const googleFor=purpose=>createGoogleOidcService({attempts,profileId:purpose==='LOGIN'?'login':'link',clientId:common.clientId,clientSecret:'ci-only',redirectUri:common.redirectUri,purpose,fetcher});
const google=googleFor('LINK_EMAIL'),loginGoogle=googleFor('LOGIN');
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:key.privateKey,publicKeys:{ci:key.publicKey},oidcProviders:{GOOGLE:loginGoogle}};
const tokens=createAccessTokenService(config),mail=[];
const mailer={send:async(purpose,e)=>{assert.equal(purpose,'LINK_EMAIL_VERIFY');mail.push(e);return {accepted:true};}};
const link=createEmailLinkService({pool,limiter,accessTokens:tokens,google,mailer});
async function authorize(result,subject){
 const {SignJWT}=await import('jose'),p=new URL(result.authorizationUrl).searchParams;
 const state=p.get('state');states.push(createHash('sha256').update(state).digest('hex'));
 const access='ci-access',now=Math.floor(Date.now()/1000);
 response={token_type:'Bearer',access_token:access,id_token:await new SignJWT({iss:'https://accounts.google.com',aud:common.clientId,sub:subject,iat:now,exp:now+300,nonce:p.get('nonce'),at_hash:createHash('sha256').update(access).digest().subarray(0,16).toString('base64url')}).setProtectedHeader({alg:'RS256',kid:'ci',typ:'JWT'}).sign(rsa.privateKey)};
 return {state,code:'ci-code'};
}
async function user(label){
 const subject=prefix+'-'+label;
 const u=(await pool.query("INSERT INTO auth_users(username) VALUES($1) RETURNING id",[prefix+'_'+label])).rows[0].id;ids.push(u);
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[u,subject]);await approveAccount(pool,u);
 return {userId:u,subject};
}
async function login(a){return tokens.loginOidc('GOOGLE',{clientBinding,clientIp,...await authorize(await loginGoogle.begin({clientBinding,clientIp}),a.subject)});}
const req=(s,email)=>({accessToken:s.accessToken,email,clientBinding,clientIp});
async function start(s,email,subject){
 const input=req(s,email);const result=await link.begin(input);assert.equal(new URL(result.authorizationUrl).searchParams.get('prompt'),'select_account');
 return {...input,...await authorize(result,subject)};
}
async function challenge(s,email,subject){
 const input=await start(s,email,subject);
 assert.deepEqual(await link.requestVerification(input),{accepted:true});
 assert.equal(mail.at(-1).targetEmail,email);
 return {...req(s,email),verificationToken:mail.at(-1).token,password};
}
async function main(){
 assert.throws(()=>createAccessTokenService({...config,oidcProviders:{GOOGLE:google}}),TypeError);
 assert.throws(()=>createEmailLinkService({pool,limiter,accessTokens:tokens,google:loginGoogle,mailer}),TypeError);
 const a=await user('alice'),b=await user('bob'),x=await login(a),y=await login(b),extra=await login(a);
 const email=prefix+'@example.test',other=prefix+'_other@example.test';
 const bad=await start(x,email,b.subject);await assert.rejects(link.requestVerification(bad),EmailLinkRejectedError);assert.equal(mail.length,0);
 const input=await start(x,email,a.subject);
 await assert.rejects(loginGoogle.complete({state:input.state,code:input.code,clientBinding,clientIp}),OidcAttemptRejectedError);
 await assert.rejects(link.requestVerification({...input,email:other}),EmailLinkRejectedError);
 await assert.rejects(link.requestVerification({...input,accessToken:y.accessToken}),EmailLinkRejectedError);
 assert.deepEqual(await link.requestVerification(input),{accepted:true});
 await assert.rejects(link.requestVerification(input),EmailLinkRejectedError);
 const activation={...req(x,email),verificationToken:mail.at(-1).token,password};
 assert.equal((await pool.query("SELECT primary_email FROM auth_users WHERE id=$1",[a.userId])).rows[0].primary_email,null);
 await assert.rejects(link.activate({...activation,accessToken:y.accessToken}),EmailLinkRejectedError);
 await assert.rejects(link.activate({...activation,email:other}),EmailLinkRejectedError);
 await assert.rejects(link.activate({...activation,password:'weak'}),EmailLinkRejectedError);
 const brokenPool={query:(...args)=>pool.query(...args),connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('INSERT INTO auth_security_events')?c.query('SELECT 1/0'):c.query(sql,args),release:()=>c.release()};}};
 const broken=createEmailLinkService({pool:brokenPool,limiter,accessTokens:tokens,google,mailer});
 await assert.rejects(broken.activate(activation),EmailLinkUnavailableError);
 assert.equal((await pool.query("SELECT id FROM auth_identities WHERE user_id=$1 AND provider='EMAIL'",[a.userId])).rowCount,0);
 assert.equal((await tokens.verify(x.accessToken)).userId,a.userId);
 const pair=await Promise.allSettled([link.activate(activation),link.activate(activation)]);
 assert.equal(pair.filter(v=>v.status==='fulfilled').length,1);
 assert.deepEqual(pair.find(v=>v.status==='fulfilled').value,{userId:a.userId,provider:'EMAIL',requiresLogin:true});
 assert.ok(pair.find(v=>v.status==='rejected').reason instanceof EmailLinkRejectedError);
 await assert.rejects(tokens.verify(x.accessToken),InvalidAccessTokenError);await assert.rejects(tokens.verify(extra.accessToken),InvalidAccessTokenError);
 assert.equal((await tokens.verify(y.accessToken)).userId,b.userId);
 assert.equal((await tokens.login({email,password,clientIp})).userId,a.userId);
 assert.equal((await login(a)).userId,a.userId);
 const collision=await challenge(y,email,b.subject);await assert.rejects(link.activate(collision),EmailLinkRejectedError);
 const expired=await challenge(y,other,b.subject);
 await pool.query("UPDATE auth_email_link_challenges SET created_at=clock_timestamp()-interval '20 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE session_id=$1",[y.sessionId]);
 await assert.rejects(link.activate(expired),EmailLinkRejectedError);
 const rotatedChallenge=await challenge(y,other,b.subject);
 const rotated=await tokens.refresh({refreshToken:y.refreshToken,clientIp});
 await assert.rejects(link.activate(rotatedChallenge),EmailLinkRejectedError);
 await assert.rejects(link.activate({...rotatedChallenge,accessToken:rotated.accessToken}),EmailLinkRejectedError);
 const fresh=await challenge(rotated,other,b.subject);assert.equal((await link.activate(fresh)).userId,b.userId);
 assert.equal((await tokens.login({email:other,password,clientIp})).userId,b.userId);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=ANY($1::uuid[]) AND event_type='EMAIL_LINKED'",[ids])).rowCount,2);
 console.log('AUTH-04e3 PASS: Google subject proof, mailbox binding, collision, expiry, refresh invalidation, atomic audit rollback, same-account dual login.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04e3 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

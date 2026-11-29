'use strict';
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const {createAccessTokenService,InvalidAccessTokenError}=require('./apps/api/dist/auth-access-token.cjs');
const {createEmailReauthService}=require('./apps/api/dist/auth-reauth.cjs');
const {createOidcAttemptService,OidcAttemptRejectedError}=require('./apps/api/dist/auth-oidc-attempt.cjs');
const {createGoogleOidcService}=require('./apps/api/dist/auth-google-oidc.cjs');
const {createGoogleLinkService,GoogleLinkRejectedError,GoogleLinkUnavailableError}=require('./apps/api/dist/auth-google-link.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='link_'+randomBytes(5).toString('hex'),ids=[],states=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const clientBinding=randomBytes(32).toString('base64url'),limiter={check:async()=>({allowed:true})};
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const common={provider:'GOOGLE',clientId:'ci-test.apps.googleusercontent.com',redirectUri:'https://example.test/google/callback'};
const profiles=[{...common,id:'login',purpose:'LOGIN'},{...common,id:'link',purpose:'LINK_GOOGLE'}];
const attempts=createOidcAttemptService({pool,limiter,secret:randomBytes(32),profiles});
let response;
const fetcher=async url=>new Response(JSON.stringify(url.includes('/token')?response:{keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci',alg:'RS256',use:'sig'}]}),{headers:{'content-type':'application/json'}});
const googleFor=purpose=>createGoogleOidcService({attempts,profileId:purpose==='LOGIN'?'login':'link',clientId:common.clientId,clientSecret:'ci-only',redirectUri:common.redirectUri,purpose,fetcher});
const google=googleFor('LINK_GOOGLE'),loginGoogle=googleFor('LOGIN');
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:key.privateKey,publicKeys:{ci:key.publicKey},oidcProviders:{GOOGLE:loginGoogle}};
const tokens=createAccessTokenService(config),reauth=createEmailReauthService({pool,limiter,accessTokens:tokens}),link=createGoogleLinkService({pool,limiter,accessTokens:tokens,google});
async function user(label){
 const username=prefix+'_'+label,email=username+'@example.test';
 const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);return a;
}
const login=a=>tokens.login({email:a.email,password,clientIp});
const req=(s,g)=>({accessToken:s.accessToken,grant:g.grant,clientBinding,clientIp});
async function grant(s){return reauth.issueLinkGoogle({accessToken:s.accessToken,password,clientIp});}
async function authorize(result,subject){
 const {SignJWT}=await import('jose'),p=new URL(result.authorizationUrl).searchParams;
 const state=p.get('state');states.push(createHash('sha256').update(state).digest('hex'));
 const access='ci-access',now=Math.floor(Date.now()/1000);
 response={token_type:'Bearer',access_token:access,id_token:await new SignJWT({iss:'https://accounts.google.com',aud:common.clientId,sub:subject,iat:now,exp:now+300,nonce:p.get('nonce'),at_hash:createHash('sha256').update(access).digest().subarray(0,16).toString('base64url')}).setProtectedHeader({alg:'RS256',kid:'ci',typ:'JWT'}).sign(rsa.privateKey)};
 return {state,code:'ci-code'};
}
async function start(s,g,subject){
 const input=req(s,g),result=await link.begin(input);assert.ok(!result.authorizationUrl.includes(g.grant));assert.equal(new URL(result.authorizationUrl).searchParams.get('prompt'),'select_account');
 return {...input,...await authorize(result,subject)};
}
async function main(){
 assert.throws(()=>createAccessTokenService({...config,oidcProviders:{GOOGLE:google}}),TypeError);
 assert.throws(()=>createGoogleLinkService({pool,limiter,accessTokens:tokens,google:loginGoogle}),TypeError);
 const a=await user('alice'),b=await user('bob'),x=await login(a),y=await login(b),extra=await login(a);
 const gx=await grant(x),gy=await grant(y),subject=prefix+'-shared';
 const input=await start(x,gx,subject);
 await assert.rejects(loginGoogle.complete({state:input.state,code:input.code,clientBinding,clientIp}),OidcAttemptRejectedError);
 await assert.rejects(link.complete({...input,accessToken:y.accessToken,grant:gy.grant}),GoogleLinkRejectedError);
 await assert.rejects(link.complete({...input,clientBinding:randomBytes(32).toString('base64url')}),GoogleLinkRejectedError);
 // Fail audit after inserting identity, rolling back link, grant and revocation.
 const brokenPool={query:(...args)=>pool.query(...args),connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('INSERT INTO auth_security_events')?c.query('SELECT 1/0'):c.query(sql,args),release:()=>c.release()};}};
 const broken=createGoogleLinkService({pool:brokenPool,limiter,accessTokens:tokens,google});
 await assert.rejects(broken.complete(input),GoogleLinkUnavailableError);
 assert.equal((await pool.query("SELECT id FROM auth_identities WHERE user_id=$1 AND provider='GOOGLE'",[a.userId])).rowCount,0);
 assert.equal((await tokens.verify(x.accessToken)).userId,a.userId);
 const retry=await start(x,gx,subject);
 assert.deepEqual(await link.complete(retry),{userId:a.userId,provider:'GOOGLE',requiresLogin:true});
 await assert.rejects(tokens.verify(x.accessToken),InvalidAccessTokenError);await assert.rejects(tokens.verify(extra.accessToken),InvalidAccessTokenError);
 assert.equal((await tokens.verify(y.accessToken)).userId,b.userId);
 await assert.rejects(link.complete(retry),GoogleLinkRejectedError);
 const byGoogle=await tokens.loginOidc('GOOGLE',{clientBinding,clientIp,...await authorize(await loginGoogle.begin({clientBinding,clientIp}),subject)});
 assert.equal(byGoogle.userId,a.userId);
 assert.equal((await login(a)).userId,a.userId);
 const conflict=await start(y,gy,subject);await assert.rejects(link.complete(conflict),GoogleLinkRejectedError);
 assert.equal((await tokens.verify(y.accessToken)).userId,b.userId);
 const other=await start(y,gy,prefix+'-other');assert.equal((await link.complete(other)).userId,b.userId);
 const result=await pool.query("SELECT user_id,provider_subject FROM auth_identities WHERE user_id=ANY($1::uuid[]) AND provider='GOOGLE'",[ids]);
 assert.equal(result.rowCount,2);assert.ok(result.rows.some(v=>v.user_id===a.userId&&v.provider_subject===subject));
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=ANY($1::uuid[]) AND event_type='GOOGLE_LINKED'",[ids])).rowCount,2);
 console.log('AUTH-04e2 PASS: purpose isolation, signed Google proof, grant/actor binding, rollback, conflict rejection, same-account login and revocation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04e2 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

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
const {createUnlinkService,UnlinkRejectedError,UnlinkUnavailableError}=require('./apps/api/dist/auth-unlink.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='unlink_'+randomBytes(5).toString('hex'),ids=[],states=[],password='violet comet orchard 47',clientIp='192.0.2.1';
const clientBinding=randomBytes(32).toString('base64url'),limiter={check:async()=>({allowed:true})};
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const common={provider:'GOOGLE',clientId:'ci-test.apps.googleusercontent.com',redirectUri:'https://example.test/google/callback'};
const profiles=[{...common,id:'login',purpose:'LOGIN'},{...common,id:'link',purpose:'UNLINK_EMAIL'}];
const attempts=createOidcAttemptService({pool,limiter,secret:randomBytes(32),profiles});
let response;
const fetcher=async url=>new Response(JSON.stringify(url.includes('/token')?response:{keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci',alg:'RS256',use:'sig'}]}),{headers:{'content-type':'application/json'}});
const googleFor=purpose=>createGoogleOidcService({attempts,profileId:purpose==='LOGIN'?'login':'link',clientId:common.clientId,clientSecret:'ci-only',redirectUri:common.redirectUri,purpose,fetcher});
const google=googleFor('UNLINK_EMAIL'),loginGoogle=googleFor('LOGIN');
const config={pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:key.privateKey,publicKeys:{ci:key.publicKey},oidcProviders:{GOOGLE:loginGoogle}};
const tokens=createAccessTokenService(config),unlink=createUnlinkService({pool,limiter,accessTokens:tokens,google});
async function authorize(result,subject){
 const {SignJWT}=await import('jose'),p=new URL(result.authorizationUrl).searchParams;
 const state=p.get('state');states.push(createHash('sha256').update(state).digest('hex'));
 const access='ci-access',now=Math.floor(Date.now()/1000);
 response={token_type:'Bearer',access_token:access,id_token:await new SignJWT({iss:'https://accounts.google.com',aud:common.clientId,sub:subject,iat:now,exp:now+300,nonce:p.get('nonce'),at_hash:createHash('sha256').update(access).digest().subarray(0,16).toString('base64url')}).setProtectedHeader({alg:'RS256',kid:'ci',typ:'JWT'}).sign(rsa.privateKey)};
 return {state,code:'ci-code'};
}
async function user(label){
 const email=prefix+'_'+label+'@example.test',subject=prefix+'-'+label;
 const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email,password});ids.push(a.userId);
 const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);
 await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[a.userId,subject]);return {...a,email,subject};
}
const login=a=>tokens.login({email:a.email,password,clientIp});
const googleLogin=async a=>tokens.loginOidc('GOOGLE',{clientBinding,clientIp,...await authorize(await loginGoogle.begin({clientBinding,clientIp}),a.subject)});
const req=s=>({accessToken:s.accessToken,clientBinding,clientIp});
const removeGoogle=s=>unlink.unlinkGoogle({...req(s),password});
async function start(s,subject){return {...req(s),...await authorize(await unlink.beginUnlinkEmail(req(s)),subject)};}
const providers=async a=>(await pool.query("SELECT provider FROM auth_identities WHERE user_id=$1 ORDER BY provider",[a.userId])).rows.map(x=>x.provider);
async function main(){
 const a=await user('alice'),b=await user('bob'),x=await login(a),y=await login(b),extra=await login(a);
 await assert.rejects(unlink.unlinkGoogle({...req(x),password:'wrong password long enough'}),UnlinkRejectedError);
 const bad=await start(y,a.subject);await assert.rejects(unlink.completeUnlinkEmail(bad),UnlinkRejectedError);
 const callback=await start(y,b.subject);
 await assert.rejects(loginGoogle.complete({state:callback.state,code:callback.code,clientBinding,clientIp}),OidcAttemptRejectedError);
 await assert.rejects(unlink.completeUnlinkEmail({...callback,accessToken:x.accessToken}),UnlinkRejectedError);
 const brokenPool={query:(...args)=>pool.query(...args),connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('INSERT INTO auth_security_events')?c.query('SELECT 1/0'):c.query(sql,args),release:()=>c.release()};}};
 const broken=createUnlinkService({pool:brokenPool,limiter,accessTokens:tokens,google});
 await assert.rejects(broken.unlinkGoogle({...req(x),password}),UnlinkUnavailableError);
 assert.deepEqual(await providers(a),['EMAIL','GOOGLE']);assert.equal((await tokens.verify(x.accessToken)).userId,a.userId);
 assert.deepEqual(await removeGoogle(x),{userId:a.userId,provider:'GOOGLE',requiresLogin:true});
 assert.deepEqual(await providers(a),['EMAIL']);await assert.rejects(tokens.verify(extra.accessToken),InvalidAccessTokenError);
 const fresh=await login(a);await assert.rejects(removeGoogle(fresh),UnlinkRejectedError);await assert.rejects(unlink.beginUnlinkEmail(req(fresh)),UnlinkRejectedError);
 assert.deepEqual(await unlink.completeUnlinkEmail(callback),{userId:b.userId,provider:'EMAIL',requiresLogin:true});
 assert.deepEqual(await providers(b),['GOOGLE']);await assert.rejects(tokens.verify(y.accessToken),InvalidAccessTokenError);
 const row=(await pool.query("SELECT primary_email,email_verified_at FROM auth_users WHERE id=$1",[b.userId])).rows[0];assert.equal(row.primary_email,null);assert.equal(row.email_verified_at,null);
 const retained=await googleLogin(b);assert.equal(retained.userId,b.userId);await assert.rejects(unlink.beginUnlinkEmail(req(retained)),UnlinkRejectedError);
 const c=await user('race'),z=await login(c),cb=await start(z,c.subject);
 const pair=await Promise.allSettled([removeGoogle(z),unlink.completeUnlinkEmail(cb)]);
 assert.equal(pair.filter(v=>v.status==='fulfilled').length,1);assert.equal((await providers(c)).length,1);
 assert.equal((await pool.query("SELECT id FROM auth_security_events WHERE user_id=ANY($1::uuid[]) AND event_type IN ('EMAIL_UNLINKED','GOOGLE_UNLINKED')",[ids])).rowCount,3);
 console.log('AUTH-04f PASS: retained credential proof, last identity guard, purpose isolation, rollback, session revocation, concurrent unlink.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04f FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

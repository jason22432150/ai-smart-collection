'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,createHash,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {createOidcAttemptService,OidcAttemptRejectedError}=require('./apps/api/dist/auth-oidc-attempt.cjs');
const {createGoogleOidcService,GoogleOidcRejectedError,GoogleOidcUnavailableError}=require('./apps/api/dist/auth-google-oidc.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const profile={id:'google-ci',provider:'GOOGLE',clientId:'ci-test.apps.googleusercontent.com',redirectUri:'https://example.test/google/callback'};
const binding=randomBytes(32).toString('base64url'),clientIp='192.0.2.1',secret='ci-only-google-secret';
const attempts=createOidcAttemptService({pool,limiter:{check:async()=>({allowed:true})},secret:randomBytes(32),profiles:[profile]});
const config={attempts,profileId:profile.id,clientId:profile.clientId,clientSecret:secret,redirectUri:profile.redirectUri};
const calls=[],states=[];
let tokenResponse,keyResponse,overrideResponse;
const fetcher=async(url,options)=>{
  calls.push({url,options});
  if(overrideResponse)return overrideResponse(url,options);
  assert.ok(['https://oauth2.googleapis.com/token','https://www.googleapis.com/oauth2/v3/certs'].includes(url));
  assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);
  return new Response(JSON.stringify(url.includes('/token')?tokenResponse:keyResponse),{headers:{'content-type':'application/json'}});
};
const service=createGoogleOidcService({...config,fetcher});
async function begin(s=service){
  const a=await s.begin({clientBinding:binding,clientIp});
  const u=new URL(a.authorizationUrl);assert.equal(u.origin,'https://accounts.google.com');
  const p=u.searchParams;assert.equal(p.get('scope'),'openid email');assert.equal(p.get('response_type'),'code');assert.equal(p.get('code_challenge_method'),'S256');
  assert.ok(!a.authorizationUrl.includes(secret));
  const state=p.get('state');states.push(createHash('sha256').update(state).digest('hex'));return {state,nonce:p.get('nonce'),challenge:p.get('code_challenge')};
}
const callback=a=>({state:a.state,clientBinding:binding,clientIp,code:'ci-authorization-code'});
async function main(){
  const {SignJWT}=await import('jose');
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
  keyResponse={keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci-key',alg:'RS256',use:'sig'}]};
  const access='ci-test-access-token',atHash=createHash('sha256').update(access,'ascii').digest().subarray(0,16).toString('base64url');
  async function issue(a,overrides={},header={alg:'RS256',kid:'ci-key',typ:'JWT'},key=rsa.privateKey){
    const now=Math.floor(Date.now()/1000);
    tokenResponse={token_type:'Bearer',access_token:access,id_token:await new SignJWT({iss:'https://accounts.google.com',aud:profile.clientId,sub:'stable-subject',iat:now,exp:now+3600,nonce:a.nonce,at_hash:atHash,email:'private@example.test',...overrides}).setProtectedHeader(header).sign(key)};
  }
  const a=await begin();await issue(a);
  await assert.rejects(service.complete({...callback(a),clientBinding:randomBytes(32).toString('base64url')}),OidcAttemptRejectedError);
  assert.equal(calls.length,0);
  assert.deepEqual(await service.complete(callback(a)),{provider:'GOOGLE',subject:'stable-subject',verifiedEmail:null});
  const form=new URLSearchParams(calls[0].options.body);
  assert.equal(form.get('client_secret'),secret);assert.equal(form.get('redirect_uri'),profile.redirectUri);
  assert.equal(createHash('sha256').update(form.get('code_verifier'),'ascii').digest('base64url'),a.challenge);
  await assert.rejects(service.complete(callback(a)),OidcAttemptRejectedError);
  for(const overrides of [{iss:'https://evil.example'},{aud:'wrong'},{aud:[profile.clientId]},{azp:'wrong'},{nonce:'wrong'},{at_hash:'wrong'},{exp:1},{iat:1},{sub:''}]){
    const b=await begin();await issue(b,overrides);await assert.rejects(service.complete(callback(b)),GoogleOidcRejectedError);
  }
  for(const [claims,expected] of [
    [{email:'Private.Test+tag@gmail.com',email_verified:true},'private.test+tag@gmail.com'],
    [{email:'staff@example.test',email_verified:true,hd:'example.test'},'staff@example.test'],
    [{email:'staff@example.test',email_verified:true},null],
    [{email:'staff@example.test',email_verified:true,hd:'different.test'},null],
    [{email:'private@gmail.com',email_verified:false},null],
    [{email:'private@gmail.com',email_verified:'true'},null],
    [{email:'invalid',email_verified:true},null],
    [{email:undefined,email_verified:true},null]
  ]){
    const attempt=await begin();await issue(attempt,claims);
    assert.deepEqual(await service.complete({...callback(attempt),email:'forged@gmail.com'}),{provider:'GOOGLE',subject:'stable-subject',verifiedEmail:expected});
  }
  const wrong=generateKeyPairSync('rsa',{modulusLength:2048});
  const b=await begin();await issue(b,{},undefined,wrong.privateKey);
  await assert.rejects(service.complete(callback(b)),GoogleOidcRejectedError);
  const c=await begin();await issue(c,{}, {alg:'RS256',kid:'ci-key',jku:'https://evil.example/jwks'});
  await assert.rejects(service.complete(callback(c)),GoogleOidcRejectedError);
  assert.equal(calls.filter(x=>x.url.includes('/certs')).length,1);
  const d=await begin();overrideResponse=()=>new Response('private provider failure',{status:400});
  await assert.rejects(service.complete(callback(d)),{message:'google_oidc_rejected'});
  overrideResponse=()=>new Response('x'.repeat(70000),{headers:{'content-type':'application/json'}});
  const e=await begin();await assert.rejects(service.complete(callback(e)),GoogleOidcUnavailableError);
  overrideResponse=()=>{throw Error('private network error');};
  const f=await begin();await assert.rejects(service.complete(callback(f)),{message:'google_oidc_unavailable'});
  overrideResponse=null;
  const g=await begin();await issue(g);
  const race=await Promise.allSettled([service.complete(callback(g)),service.complete(callback(g))]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.filter(x=>x.status==='rejected').length,1);
  console.log('AUTH-04b PASS: authorization code, PKCE, fixed endpoints, signed claims, nonce and at_hash, replay, bounded response and sanitized errors.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04b FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(states.length)await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

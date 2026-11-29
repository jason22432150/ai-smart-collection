'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,createHash,randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {createOidcAttemptService,OidcAttemptRejectedError}=require('./apps/api/dist/auth-oidc-attempt.cjs');
const {createAppleOidcService,AppleOidcRejectedError,AppleOidcUnavailableError}=require('./apps/api/dist/auth-apple-oidc.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const profile={id:'apple-ci',provider:'APPLE',clientId:'com.example.ci.service',redirectUri:'https://example.test/apple/callback'};
const binding=randomBytes(32).toString('base64url'),clientIp='192.0.2.1',teamId='TEAM123456',keyId='KEY1234567';
const attempts=createOidcAttemptService({pool,limiter:{check:async()=>({allowed:true})},secret:randomBytes(32),profiles:[profile]});
const clientKey=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const config={attempts,profileId:profile.id,clientId:profile.clientId,teamId,keyId,privateKey:clientKey.privateKey,redirectUri:profile.redirectUri};
const calls=[],states=[];
let tokenResponse,keyResponse,overrideResponse;
const fetcher=async(url,options)=>{
  calls.push({url,options});
  if(overrideResponse)return overrideResponse(url,options);
  assert.ok(['https://appleid.apple.com/auth/token','https://appleid.apple.com/auth/keys'].includes(url));
  assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);
  return new Response(JSON.stringify(url.includes('/token')?tokenResponse:keyResponse),{headers:{'content-type':'application/json'}});
};
const service=createAppleOidcService({...config,fetcher});
async function begin(s=service){
  const a=await s.begin({clientBinding:binding,clientIp});
  const u=new URL(a.authorizationUrl);assert.equal(u.origin,'https://appleid.apple.com');
  const p=u.searchParams;assert.equal(p.get('scope'),'email');assert.equal(p.get('response_type'),'code');assert.equal(p.get('response_mode'),'form_post');assert.equal(p.get('code_challenge_method'),null);
  assert.ok(!a.authorizationUrl.includes('client_secret'));
  const state=p.get('state');states.push(createHash('sha256').update(state).digest('hex'));return {state,nonce:p.get('nonce')};
}
const callback=a=>({state:a.state,clientBinding:binding,clientIp,code:'ci-authorization-code'});
async function main(){
  const {SignJWT,jwtVerify,importSPKI}=await import('jose');
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
  keyResponse={keys:[{...rsa.publicKey.export({format:'jwk'}),kid:'ci-key',alg:'RS256',use:'sig'}]};
  const access='ci-test-access-token',atHash=createHash('sha256').update(access,'ascii').digest().subarray(0,16).toString('base64url');
  async function issue(a,overrides={},header={alg:'RS256',kid:'ci-key',typ:'JWT'},key=rsa.privateKey){
    const now=Math.floor(Date.now()/1000);
    tokenResponse={token_type:'Bearer',access_token:access,id_token:await new SignJWT({iss:'https://appleid.apple.com',aud:profile.clientId,sub:'stable-subject',iat:now,exp:now+3600,nonce:a.nonce,at_hash:atHash,email:'opaque@privaterelay.appleid.com',email_verified:'true',is_private_email:'true',...overrides}).setProtectedHeader(header).sign(key)};
  }
  const a=await begin();await issue(a);
  await assert.rejects(service.complete({...callback(a),clientBinding:randomBytes(32).toString('base64url')}),OidcAttemptRejectedError);
  assert.equal(calls.length,0);
  assert.deepEqual(await service.complete(callback(a)),{provider:'APPLE',subject:'stable-subject'});
  const form=new URLSearchParams(calls[0].options.body);
  assert.equal(form.get('redirect_uri'),profile.redirectUri);assert.equal(form.get('code_verifier'),null);
  const signed=await jwtVerify(form.get('client_secret'),await importSPKI(clientKey.publicKey,'ES256'),{algorithms:['ES256'],issuer:teamId,audience:'https://appleid.apple.com',subject:profile.clientId});
  assert.equal(signed.protectedHeader.kid,keyId);assert.equal(signed.payload.exp-signed.payload.iat,300);
  assert.throws(()=>createAppleOidcService({...config,privateKey:rsa.privateKey.export({format:'pem',type:'pkcs8'}),fetcher}),TypeError);
  const noHash=await begin();await issue(noHash,{at_hash:undefined,email:undefined,email_verified:undefined,is_private_email:undefined});
  assert.deepEqual(await service.complete(callback(noHash)),{provider:'APPLE',subject:'stable-subject'});
  await assert.rejects(service.complete(callback(a)),OidcAttemptRejectedError);
  for(const overrides of [{iss:'https://evil.example'},{aud:'wrong'},{aud:[profile.clientId]},{azp:'wrong'},{nonce:'wrong'},{at_hash:'wrong'},{exp:1},{iat:1},{sub:''}]){
    const b=await begin();await issue(b,overrides);await assert.rejects(service.complete(callback(b)),AppleOidcRejectedError);
  }
  const wrong=generateKeyPairSync('rsa',{modulusLength:2048});
  const b=await begin();await issue(b,{},undefined,wrong.privateKey);
  await assert.rejects(service.complete(callback(b)),AppleOidcRejectedError);
  const c=await begin();await issue(c,{}, {alg:'RS256',kid:'ci-key',jku:'https://evil.example/jwks'});
  await assert.rejects(service.complete(callback(c)),AppleOidcRejectedError);
  assert.equal(calls.filter(x=>x.url.includes('/keys')).length,1);
  const d=await begin();overrideResponse=()=>new Response('private provider failure',{status:400});
  await assert.rejects(service.complete(callback(d)),{message:'apple_oidc_rejected'});
  overrideResponse=()=>new Response('x'.repeat(70000),{headers:{'content-type':'application/json'}});
  const e=await begin();await assert.rejects(service.complete(callback(e)),AppleOidcUnavailableError);
  overrideResponse=()=>{throw Error('private network error');};
  const f=await begin();await assert.rejects(service.complete(callback(f)),{message:'apple_oidc_unavailable'});
  overrideResponse=null;
  const g=await begin();await issue(g);
  const race=await Promise.allSettled([service.complete(callback(g)),service.complete(callback(g))]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.filter(x=>x.status==='rejected').length,1);
  console.log('AUTH-04c PASS: Apple ES256 client secret, RS256 identity token, fixed endpoints, nonce, optional at_hash, relay privacy, replay and sanitized transport.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04c FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(states.length)await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[states]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

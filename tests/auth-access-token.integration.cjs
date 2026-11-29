'use strict';
const assert=require('node:assert/strict');
const {generateKeyPairSync,randomBytes,randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issuePasswordResetToken,resetEmailPassword}=require('./apps/api/dist/auth-password-reset.cjs');
const {revokeRefreshFamily,InvalidRefreshSessionError,hashRefreshToken}=require('./apps/api/dist/auth-session.cjs');
const {createAccessTokenService,InvalidAccessTokenError,AccessTokenUnavailableError}=require('./apps/api/dist/auth-access-token.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const makeKey=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
const first=makeKey(),second=makeKey();
const prefix='auth03b_'+randomBytes(5).toString('hex'),ids=[],calls=[];
const password='violet comet orchard 47',replacement='seven silver rivers under moonlight';
const limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const config={pool,limiter,issuer:'urn:smart-collection:test',audience:'smart-collection-api',activeKid:'old',privateKey:first.privateKey,publicKeys:{old:first.publicKey}};
const service=createAccessTokenService(config);
const ip='192.0.2.1';
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,password);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);return a;
}
async function main(){
  const {SignJWT,decodeJwt,decodeProtectedHeader,importPKCS8}=await import('jose');
  const privateKey=await importPKCS8(first.privateKey,'ES256');
  const alice=await create('alice'),bob=await create('bob');
  const a=await service.login({email:alice.email,password,clientIp:ip});
  const b=await service.login({email:bob.email,password,clientIp:ip});
  assert.deepEqual(await service.verify(a.accessToken),{userId:alice.userId,sessionId:a.sessionId});
  assert.equal(decodeProtectedHeader(a.accessToken).alg,'ES256');
  const claims=decodeJwt(a.accessToken);
  assert.equal(claims.exp-claims.iat,900);
  assert.ok(!a.accessToken.includes(a.refreshToken));
  const sign=async(overrides={},header={alg:'ES256',typ:'at+jwt',kid:'old'})=>new SignJWT({...claims,...overrides}).setProtectedHeader(header).sign(privateKey);
  for(const values of [{aud:'different'},{iss:'different'},{sub:bob.userId},{sid:b.sessionId},{sid:randomUUID()},{exp:claims.iat+901},{exp:claims.iat-1},{iat:claims.iat+120},{jti:'bad'}]){
    await assert.rejects(service.verify(await sign(values)),InvalidAccessTokenError);
  }
  for(const header of [{alg:'ES256',typ:'JWT',kid:'old'},{alg:'ES256',typ:'at+jwt',kid:'unknown'},{alg:'ES256',typ:'at+jwt',kid:'old',jku:'https://example.invalid/key'}]){
    await assert.rejects(service.verify(await sign({},header)),InvalidAccessTokenError);
  }
  const parts=a.accessToken.split('.');
  const changed=Buffer.from(parts[2],'base64url');changed[0]^=1;
  await assert.rejects(service.verify(parts.slice(0,2).join('.')+'.'+changed.toString('base64url')),InvalidAccessTokenError);
  await assert.rejects(service.verify(a.refreshToken),InvalidAccessTokenError);
  await assert.rejects(service.verify('x'.repeat(4097)),InvalidAccessTokenError);
  const none=Buffer.from(JSON.stringify({alg:'none',typ:'at+jwt',kid:'old'})).toString('base64url')+'.'+parts[1]+'.';
  await assert.rejects(service.verify(none),InvalidAccessTokenError);
  assert.throws(()=>createAccessTokenService({...config,privateKey:second.privateKey}),TypeError);
  const rolling=createAccessTokenService({...config,activeKid:'new',privateKey:second.privateKey,publicKeys:{old:first.publicKey,new:second.publicKey}});
  assert.deepEqual(await rolling.verify(a.accessToken),{userId:alice.userId,sessionId:a.sessionId});
  const rotated=await rolling.refresh({refreshToken:a.refreshToken,clientIp:ip});
  assert.equal(calls.at(-1).action,'refresh');assert.equal(calls.at(-1).subject,hashRefreshToken(a.refreshToken));
  assert.equal(decodeProtectedHeader(rotated.accessToken).kid,'new');
  assert.equal(rotated.refreshFamilyId,a.refreshFamilyId);
  await assert.rejects(rolling.verify(a.accessToken),InvalidAccessTokenError);
  assert.equal((await rolling.verify(rotated.accessToken)).userId,alice.userId);
  const retired=createAccessTokenService({...config,activeKid:'new',privateKey:second.privateKey,publicKeys:{new:second.publicKey}});
  await assert.rejects(retired.verify(b.accessToken),InvalidAccessTokenError);
  await assert.rejects(rolling.refresh({refreshToken:a.refreshToken,clientIp:ip}),InvalidRefreshSessionError);
  await assert.rejects(rolling.verify(rotated.accessToken),InvalidAccessTokenError);
  const fresh=await rolling.login({email:alice.email,password,clientIp:ip});
  const reset=await issuePasswordResetToken(pool,alice.email);await resetEmailPassword(pool,reset.token,replacement);
  await assert.rejects(rolling.verify(fresh.accessToken),InvalidAccessTokenError);
  assert.equal((await rolling.verify(b.accessToken)).userId,bob.userId);
  await revokeRefreshFamily(pool,b.refreshToken);
  await assert.rejects(rolling.verify(b.accessToken),InvalidAccessTokenError);
  const last=await rolling.login({email:bob.email,password,clientIp:ip});
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[bob.userId]);
  await assert.rejects(rolling.verify(last.accessToken),InvalidAccessTokenError);
  await pool.query("UPDATE auth_users SET status='ACTIVE' WHERE id=$1",[bob.userId]);
  await pool.query("UPDATE auth_sessions SET created_at=NOW()-interval '2 days',expires_at=NOW()-interval '1 day' WHERE id=$1",[last.sessionId]);
  await assert.rejects(rolling.verify(last.accessToken),InvalidAccessTokenError);
  const offline=createAccessTokenService({...config,pool:{query:async()=>{throw Error('private DB error');}}});
  await assert.rejects(offline.verify(b.accessToken),AccessTokenUnavailableError);
  const noRefresh=createAccessTokenService({...config,limiter:{check:async()=>({allowed:false})}});
  await assert.rejects(noRefresh.refresh({refreshToken:b.refreshToken,clientIp:ip}),InvalidRefreshSessionError);
  console.log('AUTH-03b PASS: ES256 claims, key rotation, session liveness, replay/reset/logout revocation, account isolation and fail-closed verification.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03b FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

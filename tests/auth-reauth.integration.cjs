'use strict';
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issuePasswordResetToken,resetEmailPassword}=require('./apps/api/dist/auth-password-reset.cjs');
const {approveAccount,suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
const {createAccessTokenService}=require('./apps/api/dist/auth-access-token.cjs');
const {createEmailReauthService,consumeLinkGoogleGrant,ReauthRejectedError,ReauthUnavailableError}=require('./apps/api/dist/auth-reauth.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='reauth_'+randomBytes(5).toString('hex'),ids=[],password='violet comet orchard 47',replacement='seven silver rivers under moonlight',clientIp='192.0.2.1';
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const calls=[],limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const tokens=createAccessTokenService({pool,limiter,issuer:'urn:smart-collection:ci',audience:'smart-collection-api',activeKid:'ci',privateKey:keys.privateKey,publicKeys:{ci:keys.publicKey}});
const reauth=createEmailReauthService({pool,limiter,accessTokens:tokens});
async function create(label){
  const username=prefix+'_'+label,email=username+'@example.test';
  const a=await registerEmailAccount(pool,{username,email,password});ids.push(a.userId);
  const v=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,v.token,password);await approveAccount(pool,a.userId);return a;
}
const login=(a,p=password)=>tokens.login({email:a.email,password:p,clientIp});
const issue=(s,p=password,extra={})=>reauth.issueLinkGoogle({accessToken:s.accessToken,password:p,clientIp,...extra});
const proof=s=>({userId:s.userId,sessionId:s.sessionId});
async function consume(s,g,fail=false){
  const c=await pool.connect();try{
    await c.query('BEGIN');const result=await consumeLinkGoogleGrant(c,proof(s),g.grant);
    if(fail)throw Error('injected link failure');
    await c.query('COMMIT');return result;
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function main(){
  const a=await create('alice'),b=await create('bob'),x=await login(a),y=await login(a),z=await login(b);
  await assert.rejects(issue(x,'wrong but sufficiently long'),ReauthRejectedError);
  await assert.rejects(reauth.issueLinkGoogle({accessToken:'bad',password,clientIp}),ReauthRejectedError);
  const g=await issue(x,password,{userId:b.userId,email:b.email});
  assert.equal(calls.at(-1).action,'reauthEmail');assert.equal(calls.at(-1).subject,a.userId);
  assert.match(g.grant,/^[A-Za-z0-9_-]{43}$/);
  const row=(await pool.query('SELECT * FROM auth_reauth_grants WHERE session_id=$1',[x.sessionId])).rows[0];
  assert.equal(row.user_id,a.userId);assert.equal(row.token_hash,createHash('sha256').update(g.grant).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(g.grant));assert.ok(row.expires_at-row.created_at<=300000);
  await tokens.verify(y.accessToken);await tokens.verify(z.accessToken);
  await assert.rejects(consume(y,g),ReauthRejectedError);await assert.rejects(consume(z,g),ReauthRejectedError);
  await assert.rejects(consume(x,g,true),/injected link failure/);
  const race=await Promise.allSettled([consume(x,g),consume(x,g)]);
  assert.equal(race.filter(v=>v.status==='fulfilled').length,1);
  assert.ok(race.find(v=>v.status==='rejected').reason instanceof ReauthRejectedError);
  const old=await issue(x),newest=await issue(x);
  await assert.rejects(consume(x,old),ReauthRejectedError);
  await consume(x,newest);
  const expired=await issue(x);
  await pool.query("UPDATE auth_reauth_grants SET created_at=clock_timestamp()-interval '10 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE session_id=$1",[x.sessionId]);
  await assert.rejects(consume(x,expired),ReauthRejectedError);
  const beforeRefresh=await issue(x);
  const rotated=await tokens.refresh({refreshToken:x.refreshToken,clientIp});
  await assert.rejects(consume(x,beforeRefresh),ReauthRejectedError);
  await tokens.verify(rotated.accessToken);await assert.rejects(consume(rotated,beforeRefresh),ReauthRejectedError);
  const beforeReset=await issue(rotated);
  const reset=await issuePasswordResetToken(pool,a.email);await resetEmailPassword(pool,reset.token,replacement);
  await assert.rejects(consume(rotated,beforeReset),ReauthRejectedError);
  const fresh=await login(a,replacement),beforeSuspend=await issue(fresh,replacement);
  await suspendAccount(pool,a.userId);await assert.rejects(consume(fresh,beforeSuspend),ReauthRejectedError);
  await approveAccount(pool,a.userId);await assert.rejects(consume(fresh,beforeSuspend),ReauthRejectedError);
  const deny=createEmailReauthService({pool,accessTokens:tokens,limiter:{check:async()=>({allowed:false})}});
  await assert.rejects(deny.issueLinkGoogle({accessToken:z.accessToken,password,clientIp}),ReauthRejectedError);
  const down=createEmailReauthService({pool,accessTokens:tokens,limiter:{check:async()=>{throw Error('private redis details');}}});
  await assert.rejects(down.issueLinkGoogle({accessToken:z.accessToken,password,clientIp}),ReauthUnavailableError);
  const other=await issue(z);await consume(z,other);
  console.log('AUTH-04e1 PASS: password reauthentication, one-time exact-session grants, rollback, race, replacement, expiry, refresh, reset, suspension, and rate-limit failure.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04e1 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

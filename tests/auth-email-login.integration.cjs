'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount,InvalidEmailCredentialsError}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issuePasswordResetToken,resetEmailPassword}=require('./apps/api/dist/auth-password-reset.cjs');
const {hashRefreshToken,rotateRefreshSession,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {loginEmailSession,EmailLoginUnavailableError}=require('./apps/api/dist/auth-email-login.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='auth03a_'+randomBytes(5).toString('hex');
const old='violet orchard under seven moons',next='silver river beneath orange clouds';
const ids=[],calls=[];
const limiter={check:async(action,input)=>{calls.push({action,...input});return {allowed:true};}};
const invalid=e=>e instanceof InvalidEmailCredentialsError;
const input=(a,password=old)=>({email:a.email,password,clientIp:'192.0.2.1'});
async function create(label,verified=true){
  const a=await registerEmailAccount(pool,{email:prefix+'_'+label+'@example.test',username:prefix+'_'+label,password:old});
  ids.push(a.userId);
  if(verified){const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,old);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);}
  return a;
}
async function active(id){return (await pool.query("SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL",[id])).rows[0].n;}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function main(){
  const a=await create('alice'),b=await create('bob'),pending=await create('pending',false);
  const noDB={query(){throw Error('unexpected DB query');},connect(){throw Error('unexpected DB connection');}};
  await assert.rejects(loginEmailSession(noDB,{check:async()=>({allowed:false})},input(a)),invalid);
  await assert.rejects(loginEmailSession(noDB,{check:async()=>{throw Error('private Redis failure');}},input(a)),EmailLoginUnavailableError);
  await assert.rejects(loginEmailSession(noDB,{check:async()=>({})},input(a)),EmailLoginUnavailableError);
  await assert.rejects(loginEmailSession(noDB,null,input(a)),EmailLoginUnavailableError);
  await assert.rejects(loginEmailSession(noDB,limiter,{...input(a),email:'bad address'}),invalid);
  assert.equal(calls.at(-1).subject,'invalid-email');
  await assert.rejects(loginEmailSession(pool,limiter,input(pending)),invalid);
  await assert.rejects(loginEmailSession(pool,limiter,input(a,'unrelated incorrect password')),invalid);
  await assert.rejects(loginEmailSession(pool,limiter,{...input(a),email:prefix+'_unknown@example.test'}),invalid);
  assert.equal(await active(a.userId),0);assert.equal(await active(pending.userId),0);
  const session=await loginEmailSession(pool,limiter,{...input(a),email:a.email.toUpperCase(),userId:b.userId},{deviceLabel:'CI device'});
  assert.equal(calls.at(-1).subject,a.email);
  assert.equal(session.userId,a.userId);
  assert.match(session.refreshToken,/^[A-Za-z0-9_-]{43}$/);
  const row=(await pool.query("SELECT user_id,refresh_token_hash,device_label FROM auth_sessions WHERE id=$1",[session.sessionId])).rows[0];
  assert.equal(row.user_id,a.userId);assert.equal(row.refresh_token_hash,hashRefreshToken(session.refreshToken));assert.equal(row.device_label,'CI device');
  assert.ok((await pool.query("SELECT last_used_at FROM auth_identities WHERE user_id=$1 AND provider='EMAIL'",[a.userId])).rows[0].last_used_at);
  assert.equal(await active(b.userId),0);
  // Pause exactly after successful Argon2 verification and before account lock.
  // Reset commits while proof is stale; login must fail without inserting a session.
  const reached=deferred(),resume=deferred();
  const delayed={query:(...args)=>pool.query(...args),connect:async()=>{reached.resolve();await resume.promise;return pool.connect();}};
  const stale=loginEmailSession(delayed,limiter,input(a));
  // Attach rejection handler immediately and bound the barrier to avoid hanging CI.
  const staleResult=stale.then(value=>({value}),error=>({error}));
  const timer=setTimeout(()=>reached.resolve(),10000);
  await reached.promise;clearTimeout(timer);
  try{const t=await issuePasswordResetToken(pool,a.email);await resetEmailPassword(pool,t.token,next);}
  finally{resume.resolve();}
  const staleOutcome=await staleResult;
  assert.ok(invalid(staleOutcome.error),'stale verified password must not issue a session');
  assert.equal(await active(a.userId),0);
  await assert.rejects(rotateRefreshSession(pool,session.refreshToken),InvalidRefreshSessionError);
  await assert.rejects(loginEmailSession(pool,limiter,input(a)),invalid);
  const fresh=await loginEmailSession(pool,limiter,input(a,next));
  assert.equal(fresh.userId,a.userId);assert.equal(await active(a.userId),1);
  // Inject a post-insert failure to prove the entire issuance transaction rolls back.
  const broken={query:(...args)=>pool.query(...args),connect:async()=>{
    const c=await pool.connect();return {query:(sql,args)=>sql.startsWith('UPDATE auth_identities SET last_used_at')?Promise.reject(Error('injected audit failure')):c.query(sql,args),release:()=>c.release()};
  }};
  await assert.rejects(loginEmailSession(broken,limiter,input(b)),/injected audit failure/);
  assert.equal(await active(b.userId),0);
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[b.userId]);
  await assert.rejects(loginEmailSession(pool,limiter,input(b)),invalid);
  await pool.query("UPDATE auth_users SET status='ACTIVE',primary_email=$2 WHERE id=$1",[b.userId,prefix+'_changed@example.test']);
  await assert.rejects(loginEmailSession(pool,limiter,input(b)),invalid);
  assert.equal(await active(b.userId),0);
  console.log('AUTH-03a PASS: pre-KDF limits, identity binding, atomic issuance, stale proof after reset, rollback, account status and isolation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03a FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

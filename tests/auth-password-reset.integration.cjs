'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount,authenticateEmailPassword,InvalidEmailCredentialsError}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issueRefreshSession,rotateRefreshSession,revokeRefreshFamily,InvalidRefreshSessionError}=require('./apps/api/dist/auth-session.cjs');
const {hashResetToken,issuePasswordResetToken,resetEmailPassword,InvalidPasswordResetError}=require('./apps/api/dist/auth-password-reset.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='auth02d_'+randomBytes(6).toString('hex');
const original='original account password';
const replacement='new mailbox chosen password';
const otherPassword='another mailbox chosen password';
const ids=[];
const invalid=e=>e instanceof InvalidPasswordResetError;
async function create(label,verified=true){
  const email=prefix+'_'+label+'@example.test';
  const a=await registerEmailAccount(pool,{username:prefix+'_'+label,email,password:original});
  ids.push(a.userId);
  if(verified){const t=await issueEmailVerificationToken(pool,a.userId);await activateEmailAccount(pool,t.token,original);await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[a.userId]);}
  return a;
}
async function active(userId){return Number((await pool.query('SELECT count(*) FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL',[userId])).rows[0].count);}
async function auth(a,password){return authenticateEmailPassword(pool,{email:a.email,password});}
async function main(){
  const a=await create('alice'),b=await create('bob'),pending=await create('pending',false);
  assert.equal(await issuePasswordResetToken(pool,prefix+'@example.test'),null);
  assert.equal(await issuePasswordResetToken(pool,'invalid'),null);
  assert.equal(await issuePasswordResetToken(pool,pending.email),null);
  await assert.rejects(issueRefreshSession(pool,pending.userId),InvalidRefreshSessionError);
  const oidc=await pool.query("INSERT INTO auth_users(username,primary_email,email_verified_at) VALUES($1,$2,NOW()) RETURNING id",[prefix+'_oidc',prefix+'_oidc@example.test']);
  ids.push(oidc.rows[0].id);
  await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[oidc.rows[0].id,prefix]);
  assert.equal(await issuePasswordResetToken(pool,prefix+'_oidc@example.test'),null);
  const session1=await issueRefreshSession(pool,a.userId);
  const session2=await issueRefreshSession(pool,a.userId);
  const bob=await issueRefreshSession(pool,b.userId);
  const t=await issuePasswordResetToken(pool,a.email.toUpperCase());
  const extra=await issuePasswordResetToken(pool,a.email);
  assert.match(t.token,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(t.targetEmail,a.email);
  const stored=(await pool.query('SELECT token_hash,purpose,email_snapshot,consumed_at FROM auth_one_time_tokens WHERE token_hash=$1',[hashResetToken(t.token)])).rows[0];
  assert.equal(stored.purpose,'PASSWORD_RESET');assert.equal(stored.email_snapshot,a.email);assert.equal(stored.consumed_at,null);assert.notEqual(stored.token_hash,t.token);
  await assert.rejects(resetEmailPassword(pool,t.token,'short'),invalid);
  assert.equal(await active(a.userId),2);
  await resetEmailPassword(pool,t.token,replacement);
  await assert.rejects(auth(a,original),InvalidEmailCredentialsError);
  assert.deepEqual(await auth(a,replacement),{userId:a.userId});
  assert.equal(await active(a.userId),0);assert.equal(await active(b.userId),1);
  for(const s of [session1,session2])await assert.rejects(rotateRefreshSession(pool,s.refreshToken),InvalidRefreshSessionError);
  await assert.rejects(resetEmailPassword(pool,t.token,otherPassword),invalid);
  await assert.rejects(resetEmailPassword(pool,extra.token,otherPassword),invalid);
  await rotateRefreshSession(pool,bob.refreshToken);
  assert.equal(await active(b.userId),1);
  const expired=await issuePasswordResetToken(pool,b.email);
  await pool.query("UPDATE auth_one_time_tokens SET created_at=NOW()-interval '2 days',expires_at=NOW()-interval '1 day' WHERE token_hash=$1",[hashResetToken(expired.token)]);
  await assert.rejects(resetEmailPassword(pool,expired.token,replacement),invalid);
  const stale=await issuePasswordResetToken(pool,b.email);
  await pool.query('UPDATE auth_users SET primary_email=$2 WHERE id=$1',[b.userId,prefix+'_changed@example.test']);
  await assert.rejects(resetEmailPassword(pool,stale.token,replacement),invalid);
  await pool.query('UPDATE auth_users SET primary_email=$2 WHERE id=$1',[b.userId,b.email]);
  const locked=await issuePasswordResetToken(pool,b.email);
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[b.userId]);
  assert.equal(await issuePasswordResetToken(pool,b.email),null);
  await assert.rejects(resetEmailPassword(pool,locked.token,replacement),invalid);
  await pool.query("UPDATE auth_users SET status='ACTIVE' WHERE id=$1",[b.userId]);
  assert.deepEqual(await auth(b,original),{userId:b.userId});
  const c=await create('race');
  const csession=await issueRefreshSession(pool,c.userId);
  const [c1,c2]=await Promise.all([issuePasswordResetToken(pool,c.email),issuePasswordResetToken(pool,c.email)]);
  const results=await Promise.allSettled([resetEmailPassword(pool,c1.token,replacement),resetEmailPassword(pool,c2.token,otherPassword),rotateRefreshSession(pool,csession.refreshToken)]);
  assert.equal(results.slice(0,2).filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.slice(0,2).filter(x=>x.status==='rejected'&&invalid(x.reason)).length,1);
  if(results[2].status==='rejected')assert.ok(results[2].reason instanceof InvalidRefreshSessionError);
  assert.equal(await active(c.userId),0);
  const winner=results[0].status==='fulfilled'?replacement:otherPassword;
  assert.deepEqual(await auth(c,winner),{userId:c.userId});
  await assert.rejects(auth(c,original),InvalidEmailCredentialsError);
  // Replay old token concurrent with rotation of its successor: family-wide revocation wins.
  const d=await create('family');
  const s=await issueRefreshSession(pool,d.userId);const next=await rotateRefreshSession(pool,s.refreshToken);
  const family=await Promise.allSettled([revokeRefreshFamily(pool,s.refreshToken),rotateRefreshSession(pool,next.refreshToken)]);
  assert.equal(family[0].status,'fulfilled');if(family[1].status==='rejected')assert.ok(family[1].reason instanceof InvalidRefreshSessionError);
  assert.equal(await active(d.userId),0);
  console.log('AUTH-02d PASS: target-bound hash-only reset, expiry, replay, wrong account, pending and OIDC-only rejection, password replacement, all-session revocation and concurrent rotation.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-02d FAIL:',e);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e);process.exitCode=1;}await pool.end();}})();

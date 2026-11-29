'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const argon2=require('argon2');
const {registerEmailAccount,authenticateEmailPassword,EmailRegistrationRejectedError,InvalidEmailCredentialsError,hashPassword}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount,InvalidEmailVerificationError,hashEmailToken}=require('./apps/api/dist/auth-email-verification.cjs');
const {issuePasswordResetToken,resetEmailPassword,InvalidPasswordResetError,hashResetToken}=require('./apps/api/dist/auth-password-reset.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:4});
const username='policy_'+randomBytes(6).toString('hex');
const email=username+'@example.test';
const weak='correct horse battery staple';
const strong='violet comet orchard 47';
const replacement='seven silver rivers under moonlight';
async function unused(hash){return (await pool.query('SELECT consumed_at FROM auth_one_time_tokens WHERE token_hash=$1',[hash])).rows[0].consumed_at===null;}
async function main(){
  await assert.rejects(hashPassword(weak),InvalidEmailCredentialsError);
  await assert.rejects(registerEmailAccount(pool,{username,email,password:weak}),EmailRegistrationRejectedError);
  await assert.rejects(registerEmailAccount(pool,{username,email,password:username+'2026'}),EmailRegistrationRejectedError);
  assert.equal((await pool.query('SELECT id FROM auth_users WHERE username=$1',[username])).rowCount,0);
  const account=await registerEmailAccount(pool,{username,email,password:strong});
  const verify=await issueEmailVerificationToken(pool,account.userId);
  await assert.rejects(activateEmailAccount(pool,verify.token,weak),InvalidEmailVerificationError);
  await assert.rejects(activateEmailAccount(pool,verify.token,username+'2026'),InvalidEmailVerificationError);
  assert.equal(await unused(hashEmailToken(verify.token)),true);
  await activateEmailAccount(pool,verify.token,strong);
  await pool.query("UPDATE auth_users SET admission_status='APPROVED' WHERE id=$1",[account.userId]);
  // Existing valid PHC for an old password must remain usable; no silent lockout.
  const old=await argon2.hash(weak,{type:argon2.argon2id,version:0x13,memoryCost:65536,timeCost:3,parallelism:1,hashLength:32,salt:randomBytes(16)});
  await pool.query("UPDATE auth_identities SET password_hash=$2 WHERE user_id=$1 AND provider='EMAIL'",[account.userId,old]);
  assert.deepEqual(await authenticateEmailPassword(pool,{email,password:weak}),{userId:account.userId});
  const reset=await issuePasswordResetToken(pool,email);
  await assert.rejects(resetEmailPassword(pool,reset.token,weak),InvalidPasswordResetError);
  await assert.rejects(resetEmailPassword(pool,reset.token,username+'2026'),InvalidPasswordResetError);
  assert.equal(await unused(hashResetToken(reset.token)),true);
  await resetEmailPassword(pool,reset.token,replacement);
  assert.deepEqual(await authenticateEmailPassword(pool,{email,password:replacement}),{userId:account.userId});
  await assert.rejects(authenticateEmailPassword(pool,{email,password:weak}),InvalidEmailCredentialsError);
  console.log('AUTH-02e4 PASS: weak registration, activation and reset denied without consuming tokens; legacy login unchanged.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-02e4 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_users WHERE username=$1',[username]);}catch(e){console.error('cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

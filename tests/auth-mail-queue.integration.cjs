'use strict';
// Disposable PostgreSQL + injected SMTP. No external messages.
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {activateEmailAccount,hashEmailToken}=require('./apps/api/dist/auth-email-verification.cjs');
const {hashResetToken,resetEmailPassword}=require('./apps/api/dist/auth-password-reset.cjs');
const {createAuthMailQueue,AuthMailQueueUnavailableError}=require('./apps/api/dist/auth-mail-queue.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const key=randomBytes(32),prefix='auth02e3_'+randomBytes(5).toString('hex'),ids=[];
const password='original mailbox password';
const next='replacement mailbox password';
const calls=[],sent=[];
let allowed=true,fail=false,offline=false;
const limiter={check:async(action,input)=>{calls.push({action,...input});if(offline)throw Error('private redis error');return {allowed};}};
const mailer={send:async(purpose,envelope)=>{sent.push({purpose,...envelope});if(fail)throw Error('private SMTP error');return {accepted:true};}};
const q=createAuthMailQueue({pool,limiter,mailer,encryptionKey:key});
const q2=createAuthMailQueue({pool,limiter,mailer,encryptionKey:key});
const ip='192.0.2.1';
const request=(purpose,email)=>q.request(purpose,{email,clientIp:ip});
async function count(){return (await pool.query('SELECT count(*)::int AS n FROM auth_mail_requests')).rows[0].n;}
async function tokens(id){return (await pool.query('SELECT count(*)::int AS n FROM auth_one_time_tokens WHERE user_id=$1',[id])).rows[0].n;}
async function main(){
  const email=prefix+'@example.test';
  const user=await registerEmailAccount(pool,{username:prefix,email,password});
  ids.push(user.userId);
  const unknown=prefix+'_unknown@example.test';
  assert.deepEqual(await request('EMAIL_VERIFY',email.toUpperCase()),{accepted:true});
  assert.deepEqual(await request('EMAIL_VERIFY',unknown),{accepted:true});
  assert.equal(await count(),2);assert.equal(await tokens(user.userId),0);assert.equal(sent.length,0);
  assert.equal(calls[0].subject,email);
  const stored=(await pool.query('SELECT encrypted_email FROM auth_mail_requests')).rows;
  for(const row of stored){assert.ok(Buffer.isBuffer(row.encrypted_email));assert.ok(!row.encrypted_email.includes(Buffer.from(email)));assert.ok(!row.encrypted_email.includes(Buffer.from(unknown)));}
  const concurrent=await Promise.all([q.runOnce(),q2.runOnce()]);
  assert.deepEqual(concurrent.map(x=>x.outcome).sort(),['accepted','ineligible']);
  assert.equal(sent.length,1);assert.equal(sent[0].targetEmail,email);assert.equal(sent[0].purpose,'EMAIL_VERIFY');
  assert.equal(await count(),0);
  const storedToken=(await pool.query('SELECT token_hash FROM auth_one_time_tokens WHERE user_id=$1',[user.userId])).rows[0].token_hash;
  assert.equal(storedToken,hashEmailToken(sent[0].token));
  await activateEmailAccount(pool,sent[0].token,password);
  assert.deepEqual(await request('PASSWORD_RESET',email),{accepted:true});
  assert.deepEqual(await request('PASSWORD_RESET',unknown),{accepted:true});
  const reset=await Promise.all([q.runOnce(),q2.runOnce()]);
  assert.deepEqual(reset.map(x=>x.outcome).sort(),['accepted','ineligible']);
  assert.equal(sent.length,2);assert.equal(sent[1].purpose,'PASSWORD_RESET');
  assert.equal((await pool.query('SELECT id FROM auth_one_time_tokens WHERE token_hash=$1',[hashResetToken(sent[1].token)])).rowCount,1);
  await resetEmailPassword(pool,sent[1].token,next);
  // A verified account cannot request activation, and a denied request queues nothing.
  await request('EMAIL_VERIFY',email);assert.equal((await q.runOnce()).outcome,'ineligible');
  allowed=false;assert.deepEqual(await request('PASSWORD_RESET',email),{accepted:true});assert.equal(await count(),0);allowed=true;
  assert.deepEqual(await request('PASSWORD_RESET','bad address'),{accepted:true});assert.equal(await count(),0);
  offline=true;await assert.rejects(request('PASSWORD_RESET',email),AuthMailQueueUnavailableError);offline=false;
  // SMTP failure is ambiguous: keep any issued token valid, never retry the consumed job.
  fail=true;await request('PASSWORD_RESET',email);assert.equal((await q.runOnce()).outcome,'unconfirmed');
  assert.equal(await count(),0);assert.equal((await q.runOnce()).outcome,'empty');assert.equal(sent.length,3);fail=false;
  // Expired jobs and tampered ciphertext never generate a token or send mail.
  await request('PASSWORD_RESET',email);
  await pool.query("UPDATE auth_mail_requests SET created_at=NOW()-interval '10 minutes',expires_at=NOW()-interval '1 minute'");
  assert.equal((await q.runOnce()).outcome,'empty');
  await request('PASSWORD_RESET',email);
  await pool.query("UPDATE auth_mail_requests SET encrypted_email=set_byte(encrypted_email,0,get_byte(encrypted_email,0)#1)");
  assert.equal((await q.runOnce()).outcome,'discarded');assert.equal(sent.length,3);
  // Wrong encryption key cannot recover a recipient.
  await request('PASSWORD_RESET',email);
  const wrong=createAuthMailQueue({pool,limiter,mailer,encryptionKey:randomBytes(32)});
  assert.equal((await wrong.runOnce()).outcome,'discarded');assert.equal(sent.length,3);
  // Identical ACK with no sensitive data for both known and unknown addresses.
  assert.deepEqual(await request('PASSWORD_RESET',unknown),{accepted:true});
  assert.equal((await q.runOnce()).outcome,'ineligible');
  console.log('AUTH-02e3 PASS: uniform async request, encrypted queue, atomic multi-worker claim, purpose binding, unknown-account isolation, limiter fail-closed, expiry, tamper rejection and no ambiguous-send retry.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-02e3 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_mail_requests');if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

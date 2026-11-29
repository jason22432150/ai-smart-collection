'use strict';
/** Runs only in the disposable API Docker CI container against PostgreSQL. */
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {
  InvalidEmailVerificationError,hashEmailToken,
  issueEmailVerificationToken,consumeEmailVerificationToken,
}=require('./apps/api/dist/auth-email-verification.cjs');

const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const createdIds=[];
const invalid=e=>e instanceof InvalidEmailVerificationError;

async function createUser(label,email){
  const username='auth02a-'+label+'-'+randomBytes(6).toString('hex');
  const found=await pool.query(
    'INSERT INTO auth_users(username,primary_email) VALUES($1,$2) RETURNING id',
    [username,email]
  );
  createdIds.push(found.rows[0].id);
  return found.rows[0].id;
}
async function rowFor(token){
  const found=await pool.query(
    'SELECT token_hash,purpose,email_snapshot,consumed_at,expires_at FROM auth_one_time_tokens WHERE token_hash=$1',
    [hashEmailToken(token)]
  );
  return found.rows[0];
}
async function userFor(id){
  const found=await pool.query(
    'SELECT primary_email,email_verified_at,status FROM auth_users WHERE id=$1',[id]
  );
  return found.rows[0];
}
async function main(){
  const alice=await createUser('alice','alice@example.test');
  const first=await issueEmailVerificationToken(pool,alice);
  const second=await issueEmailVerificationToken(pool,alice);
  assert.match(first.token,/^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.token,second.token);
  assert.equal(first.targetEmail,'alice@example.test');
  const stored=await rowFor(first.token);
  assert.equal(stored.purpose,'EMAIL_VERIFY');
  assert.equal(stored.email_snapshot,'alice@example.test');
  assert.equal(stored.token_hash,hashEmailToken(first.token));
  assert.notEqual(stored.token_hash,first.token,'only hash must be in database');
  assert.equal(stored.consumed_at,null);

  const verified=await consumeEmailVerificationToken(pool,first.token);
  assert.equal(verified.userId,alice);
  assert.equal(verified.verifiedEmail,'alice@example.test');
  assert.ok((await userFor(alice)).email_verified_at);
  assert.ok((await rowFor(first.token)).consumed_at);
  assert.ok((await rowFor(second.token)).consumed_at,'all other links invalidated');
  await assert.rejects(consumeEmailVerificationToken(pool,first.token),invalid);
  await assert.rejects(consumeEmailVerificationToken(pool,second.token),invalid);
  await assert.rejects(issueEmailVerificationToken(pool,alice),invalid);

  const changed=await createUser('changed','before@example.test');
  const old=await issueEmailVerificationToken(pool,changed);
  await pool.query(
    'UPDATE auth_users SET primary_email=$2,email_verified_at=NULL WHERE id=$1',
    [changed,'after@example.test']
  );
  await assert.rejects(consumeEmailVerificationToken(pool,old.token),invalid);
  assert.equal((await userFor(changed)).email_verified_at,null);
  const current=await issueEmailVerificationToken(pool,changed);
  assert.equal(current.targetEmail,'after@example.test');
  const updated=await consumeEmailVerificationToken(pool,current.token);
  assert.equal(updated.verifiedEmail,'after@example.test');
  await assert.rejects(consumeEmailVerificationToken(pool,old.token),invalid);

  const locked=await createUser('locked','locked@example.test');
  const lockedToken=await issueEmailVerificationToken(pool,locked);
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[locked]);
  await assert.rejects(consumeEmailVerificationToken(pool,lockedToken.token),invalid);
  await assert.rejects(issueEmailVerificationToken(pool,locked),invalid);

  const expired=await createUser('expired','expired@example.test');
  const short=await issueEmailVerificationToken(pool,expired,{ttlMs:1000});
  await pool.query(
    "UPDATE auth_one_time_tokens SET created_at=NOW()-interval '2 days', expires_at=NOW()-interval '1 second' WHERE token_hash=$1",
    [hashEmailToken(short.token)]
  );
  await assert.rejects(consumeEmailVerificationToken(pool,short.token),invalid);

  const concurrent=await createUser('parallel','parallel@example.test');
  const single=await issueEmailVerificationToken(pool,concurrent);
  const results=await Promise.allSettled([
    consumeEmailVerificationToken(pool,single.token),
    consumeEmailVerificationToken(pool,single.token),
  ]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected'&&invalid(x.reason)).length,1);
  assert.ok((await userFor(concurrent)).email_verified_at);
  assert.ok((await rowFor(single.token)).consumed_at);

  const multi=await createUser('multi','multi@example.test');
  const [one,two]=await Promise.all([issueEmailVerificationToken(pool,multi),issueEmailVerificationToken(pool,multi)]);
  const both=await Promise.allSettled([consumeEmailVerificationToken(pool,one.token),consumeEmailVerificationToken(pool,two.token)]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(both.filter(x=>x.status==='rejected'&&invalid(x.reason)).length,1);
  assert.ok((await rowFor(one.token)).consumed_at);
  assert.ok((await rowFor(two.token)).consumed_at);

  const separate=await createUser('separate','separate@example.test');
  const separateToken=await issueEmailVerificationToken(pool,separate);
  assert.equal((await userFor(separate)).email_verified_at,null);
  await consumeEmailVerificationToken(pool,separateToken.token);
  assert.ok((await userFor(separate)).email_verified_at);
  console.log('AUTH-02a PASS: hashed opaque email token, one-time use, stale address, multi-token invalidation, lock, expiry, concurrency, account isolation.');
}

(async()=>{
  try{await main();}
  catch(err){console.error('AUTH-02a FAIL:',err);process.exitCode=1;}
  finally{
    try{
      if(createdIds.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[createdIds]);
    }catch(err){console.error('AUTH-02a fixture cleanup failed:',err);process.exitCode=1;}
    await pool.end();
  }
})();

'use strict';
/** Executes inside the API Docker container against disposable PostgreSQL. */
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {
  issueRefreshSession,rotateRefreshSession,revokeRefreshFamily,
  hashRefreshToken,InvalidRefreshSessionError,
}=require('./apps/api/dist/auth-session.cjs');

const pool=new Pool({connectionString:process.env.DATABASE_URL,max:6});
const userIds=[];
const invalid=err=>err instanceof InvalidRefreshSessionError;

async function newUser(name){
  const username='auth03-'+name+'-'+randomBytes(5).toString('hex');
  const result=await pool.query('INSERT INTO auth_users(username,admission_status) VALUES($1,\'APPROVED\') RETURNING id',[username]);
  const id=result.rows[0].id;
  userIds.push(id);
  await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[id,username]);
  return id;
}
async function persisted(token){
  const result=await pool.query(
    'SELECT user_id,refresh_token_hash,refresh_family_id,expires_at,revoked_at FROM auth_sessions WHERE refresh_token_hash=$1',
    [hashRefreshToken(token)]
  );
  return result.rows[0];
}
async function main(){
  const alice=await newUser('alice');
  const bob=await newUser('bob');
  const first=await issueRefreshSession(pool,alice,{ttlMs:24*60*60*1000,deviceLabel:'CI device'});
  assert.match(first.refreshToken,/^[A-Za-z0-9_-]{43}$/);
  const initialRow=await persisted(first.refreshToken);
  assert.equal(initialRow.user_id,alice);
  assert.equal(initialRow.refresh_token_hash,hashRefreshToken(first.refreshToken));
  assert.notEqual(initialRow.refresh_token_hash,first.refreshToken);
  assert.equal(initialRow.revoked_at,null);

  const rotated=await rotateRefreshSession(pool,first.refreshToken);
  assert.notEqual(rotated.refreshToken,first.refreshToken);
  assert.equal(rotated.refreshFamilyId,first.refreshFamilyId);
  assert.equal(rotated.expiresAt,first.expiresAt);
  assert.ok((await persisted(first.refreshToken)).revoked_at);
  assert.equal((await persisted(rotated.refreshToken)).revoked_at,null);

  await assert.rejects(rotateRefreshSession(pool,first.refreshToken),invalid);
  assert.ok((await persisted(rotated.refreshToken)).revoked_at,
    'old token replay must revoke the successor');
  await assert.rejects(rotateRefreshSession(pool,rotated.refreshToken),invalid);

  const other=await issueRefreshSession(pool,bob);
  const explicitlyRevoked=await issueRefreshSession(pool,alice);
  await revokeRefreshFamily(pool,explicitlyRevoked.refreshToken);
  await assert.rejects(rotateRefreshSession(pool,explicitlyRevoked.refreshToken),invalid);
  const otherNext=await rotateRefreshSession(pool,other.refreshToken);
  assert.equal((await persisted(otherNext.refreshToken)).user_id,bob);
  assert.equal((await persisted(otherNext.refreshToken)).revoked_at,null);

  const contested=await issueRefreshSession(pool,alice);
  const parallel=await Promise.allSettled([
    rotateRefreshSession(pool,contested.refreshToken),
    rotateRefreshSession(pool,contested.refreshToken),
  ]);
  assert.equal(parallel.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(parallel.filter(r=>r.status==='rejected').length,1);
  const successor=parallel.find(r=>r.status==='fulfilled').value;
  assert.ok((await persisted(successor.refreshToken)).revoked_at,
    'the second parallel attempt is a replay and must revoke the entire family');
  await assert.rejects(rotateRefreshSession(pool,successor.refreshToken),invalid);

  const locked=await issueRefreshSession(pool,alice);
  await pool.query("UPDATE auth_users SET status='LOCKED' WHERE id=$1",[alice]);
  await assert.rejects(issueRefreshSession(pool,alice),invalid);
  await assert.rejects(rotateRefreshSession(pool,locked.refreshToken),invalid);
  assert.ok((await persisted(locked.refreshToken)).revoked_at);

  const expired=await issueRefreshSession(pool,bob,{ttlMs:1200});
  await pool.query(
    "UPDATE auth_sessions SET created_at=NOW()-interval '2 days', expires_at=NOW()-interval '1 day' WHERE id=$1",
    [expired.sessionId]
  );
  await assert.rejects(rotateRefreshSession(pool,expired.refreshToken),invalid);
  assert.ok((await persisted(expired.refreshToken)).revoked_at);
  console.log('AUTH-03 PASS: hashing, rotation, replay revocation, concurrency, user isolation, account lock, expiration.');
}
(async()=>{
  try{
    await main();
  }catch(error){
    console.error('AUTH-03 FAIL:',error);
    process.exitCode=1;
  }finally{
    try {
      if(userIds.length) await pool.query('DELETE FROM auth_users WHERE id = ANY($1::uuid[])',[userIds]);
    }catch(error){
      console.error('AUTH-03 fixture cleanup failed:',error);
      process.exitCode=1;
    }
    await pool.end();
  }
})();

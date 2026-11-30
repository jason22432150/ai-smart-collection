'use strict';
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const {issueRefreshSession,rotateRefreshSession,InvalidRefreshSessionError,hashRefreshToken}=require('./apps/api/dist/auth-session.cjs');
const {pruneAuthRetention,AuthRetentionUnavailableError,AUTH_RETENTION_POLICY}=require('./apps/api/dist/auth-retention.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const ids=[];
const prefix='retention_'+randomBytes(5).toString('hex');
async function user(label){
  const result=await pool.query('INSERT INTO auth_users(username,admission_status) VALUES($1,\'APPROVED\') RETURNING id',[prefix+'_'+label]);ids.push(result.rows[0].id);await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2)",[result.rows[0].id,prefix+'_'+label]);return result.rows[0].id;
}
async function fixture(owner,family,ageDays,revoked=false){
  const token=randomBytes(32).toString('base64url');
  const row=await pool.query(
    "INSERT INTO auth_sessions(user_id,refresh_family_id,refresh_token_hash,created_at,expires_at,revoked_at) "+
    "VALUES($1,$2,$3,clock_timestamp()-interval '200 days',clock_timestamp()+($4::int*interval '1 day'),CASE WHEN $5 THEN clock_timestamp()-interval '100 days' ELSE NULL END) RETURNING id",
    [owner,family,hashRefreshToken(token),-ageDays,revoked]);
  return {id:row.rows[0].id,token,family};
}
async function audit(owner,ageDays,family=null){
  const row=await pool.query("INSERT INTO auth_security_events(user_id,event_type,actor_family_id,occurred_at) VALUES($1,$2,$3,clock_timestamp()-($4::int*interval '1 day')) RETURNING id",
    [owner,family?'REFRESH_REVOKED':'PASSWORD_RESET',family,ageDays]);return row.rows[0].id;
}
async function exists(table,id){
  // table is a fixed test-only enum.
  assert.ok(['auth_sessions','auth_security_events'].includes(table));
  return (await pool.query('SELECT id FROM '+table+' WHERE id=$1',[id])).rowCount===1;
}
async function main(){
  const a=await user('alice'),b=await user('bob');
  assert.deepEqual(AUTH_RETENTION_POLICY,{sessionGraceDays:7,auditRetentionDays:90,defaultBatch:250,maxBatch:1000});
  await assert.rejects(pruneAuthRetention({connect(){throw Error('unexpected DB');}},{batchSize:1001}),TypeError);
  await assert.rejects(pruneAuthRetention(pool,{batchSize:0}),TypeError);
  const oldFamily=randomUUID();
  const old1=await fixture(a,oldFamily,10,true),old2=await fixture(a,oldFamily,10,false);
  const grace=await fixture(a,randomUUID(),3,true);
  const mixed=randomUUID(),mixedOld=await fixture(a,mixed,12,true),mixedLive=await fixture(a,mixed,-1,false);
  const otherOld=await fixture(b,randomUUID(),9);
  const oldAudit=await audit(a,100),oldAudit2=await audit(b,95);
  const recentAudit=await audit(a,10,oldFamily);
  const live=await issueRefreshSession(pool,a),successor=await rotateRefreshSession(pool,live.refreshToken);
  // Advisory lock held by a different connection makes concurrent cleanup a no-op.
  const lock=await pool.connect();
  try{
    await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(245819,304)');
    assert.deepEqual(await pruneAuthRetention(pool),{outcome:'busy',sessionsDeleted:0,auditDeleted:0});
  }finally{await lock.query('ROLLBACK');lock.release();}
  // Inject an audit deletion failure after session deletion and prove rollback.
  const broken={connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.includes('DELETE FROM auth_security_events')?Promise.reject(Error('private DB error')):c.query(sql,args),release:()=>c.release()};}};
  await assert.rejects(pruneAuthRetention(broken,{batchSize:100}),AuthRetentionUnavailableError);
  assert.ok(await exists('auth_sessions',old1.id));assert.ok(await exists('auth_security_events',oldAudit));
  // Oldest eligible rows limited per table; locked row is skipped.
  const held=await pool.connect();
  try{
    await held.query('BEGIN');await held.query('SELECT id FROM auth_sessions WHERE id=$1 FOR UPDATE',[old1.id]);
    const batch=await pruneAuthRetention(pool,{batchSize:1});
    assert.equal(batch.outcome,'completed');assert.equal(batch.sessionsDeleted,1);assert.equal(batch.auditDeleted,1);
    assert.ok(await exists('auth_sessions',old1.id));
  }finally{await held.query('ROLLBACK');held.release();}
  // A locked account is skipped, even if its session rows are not locked.
  const ownerLock=await pool.connect();
  const heldOld=await fixture(a,randomUUID(),11,true);
  try{
    await ownerLock.query('BEGIN');await ownerLock.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE',[a]);
    await pruneAuthRetention(pool,{batchSize:1000});assert.ok(await exists('auth_sessions',heldOld.id));
  }finally{await ownerLock.query('ROLLBACK');ownerLock.release();}
  const pending=await user('pending');
  await pool.query("UPDATE auth_users SET admission_status='PENDING',primary_email=$2 WHERE id=$1",[pending,prefix+'@example.test']);
  await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject,password_hash) VALUES($1,'EMAIL',$2,'$argon2id$fixture')",[pending,prefix+'@example.test']);
  const historical=await fixture(pending,randomUUID(),30,true);
  const result=await pruneAuthRetention(pool,{batchSize:1000});
  assert.ok(await exists('auth_sessions',historical.id));assert.equal(await exists('auth_sessions',heldOld.id),false);
  assert.equal(result.outcome,'completed');
  for(const s of [old1,old2,otherOld])assert.equal(await exists('auth_sessions',s.id),false);
  for(const s of [grace,mixedOld,mixedLive])assert.equal(await exists('auth_sessions',s.id),true);
  for(const id of [oldAudit,oldAudit2])assert.equal(await exists('auth_security_events',id),false);
  assert.ok(await exists('auth_security_events',recentAudit));
  // Consumed refresh token of a live family must still be present and revoke successor.
  assert.ok(await exists('auth_sessions',live.sessionId));assert.ok(await exists('auth_sessions',successor.sessionId));
  await assert.rejects(rotateRefreshSession(pool,live.refreshToken),InvalidRefreshSessionError);
  const row=(await pool.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[successor.sessionId])).rows[0];
  assert.ok(row.revoked_at);
  await assert.rejects(rotateRefreshSession(pool,old1.token),InvalidRefreshSessionError);
  assert.ok(await exists('auth_sessions',mixedLive.id));
  // Re-run is safe; no additional eligible rows remain in this disposable database.
  assert.deepEqual(await pruneAuthRetention(pool,{batchSize:1000}),{outcome:'completed',sessionsDeleted:0,auditDeleted:0});
  console.log('AUTH-03c4 PASS: bounded retention, advisory exclusion, row-lock skip, rollback, family grace, audit retention and live replay detection.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-03c4 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{if(ids.length)await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

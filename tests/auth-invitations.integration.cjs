'use strict';
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {issueInvitation,revokeInvitation,checkInvitation,redeemInvitation,InvitationRejectedError,InvitationUnavailableError}=require('./apps/api/dist/auth-invitations.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='invite_'+randomBytes(8).toString('hex'),email=prefix+'@example.test',ids=[],users=[];
async function issue(provider='EMAIL',address=email){
  const i=await issueInvitation(pool,{provider,email:address});ids.push(i.id);return i;
}
async function redeem(i,provider=i.provider,verifiedEmail=email,fail=false){
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    const u=(await c.query('INSERT INTO auth_users(username) VALUES($1) RETURNING id',['invite_'+randomBytes(12).toString('hex')])).rows[0].id;
    const result=await redeemInvitation(c,i.token,{provider,verifiedEmail,userId:u});
    assert.equal(result.invitationId,i.id);
    if(fail)throw Error('injected later registration failure');
    await c.query('COMMIT');users.push(u);return u;
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function row(i){return (await pool.query('SELECT * FROM auth_invitations WHERE id=$1',[i.id])).rows[0];}
async function main(){
  const i=await issue('EMAIL',email.toUpperCase());
  assert.equal(i.email,email);assert.match(i.token,/^[A-Za-z0-9_-]{43}$/);
  const stored=await row(i);
  assert.equal(stored.target_email,email);assert.equal(stored.consumed_at,null);
  assert.ok(!JSON.stringify(stored).includes(i.token));
  assert.ok(stored.expires_at-stored.created_at<=86401000);
  assert.equal(await checkInvitation(pool,i.token,{email,provider:'EMAIL'}),true);
  assert.equal(await checkInvitation(pool,i.token,{email,provider:'GOOGLE'}),false);
  assert.equal(await checkInvitation(pool,i.token,{email:'other@example.test',provider:'EMAIL'}),false);
  await assert.rejects(redeem(i,'GOOGLE'),InvitationRejectedError);
  await assert.rejects(redeem(i,'EMAIL','other@example.test'),InvitationRejectedError);
  assert.equal((await row(i)).consumed_at,null);
  await assert.rejects(redeem(i,'EMAIL',email,true),/injected later registration failure/);
  assert.equal((await row(i)).consumed_at,null);
  const u=await redeem(i);
  assert.equal((await row(i)).redeemed_user_id,u);
  assert.equal(await checkInvitation(pool,i.token,{email,provider:'EMAIL'}),false);
  await assert.rejects(redeem(i),InvitationRejectedError);
  await revokeInvitation(pool,i.id);assert.equal((await row(i)).revoked_at,null);
  // Account removal must not make consumed invitation reusable.
  await pool.query('DELETE FROM auth_users WHERE id=$1',[u]);
  assert.equal((await row(i)).redeemed_user_id,null);assert.ok((await row(i)).consumed_at);
  await assert.rejects(redeem(i),InvitationRejectedError);
  const race=await issue('GOOGLE');
  const both=await Promise.allSettled([redeem(race),redeem(race)]);
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(both.find(x=>x.status==='rejected').reason instanceof InvitationRejectedError);
  const revoked=await issue();await revokeInvitation(pool,revoked.id);await revokeInvitation(pool,revoked.id);
  assert.ok((await row(revoked)).revoked_at);await assert.rejects(redeem(revoked),InvitationRejectedError);
  const expired=await issue();await pool.query("UPDATE auth_invitations SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 day' WHERE id=$1",[expired.id]);
  await assert.rejects(redeem(expired),InvitationRejectedError);
  await assert.rejects(issueInvitation(pool,{provider:'APPLE',email}),InvitationRejectedError);
  await assert.rejects(issueInvitation(pool,{provider:'EMAIL',email},{ttlSeconds:604801}),InvitationRejectedError);
  await assert.rejects(checkInvitation(pool,'bad',{provider:'EMAIL',email}),InvitationRejectedError);
  await assert.rejects(issueInvitation({query:async()=>{throw Error('private failure');}},{provider:'EMAIL',email}),{message:'invitation_unavailable'});
  await assert.rejects(pool.query("UPDATE auth_invitations SET revoked_at=clock_timestamp() WHERE id=$1",[i.id]),{code:'23514'});
  console.log('PRIVATE-01a PASS: target binding, hash-only token, expiry, revocation, rollback, concurrent redemption and permanent consumption.');
}
(async()=>{try{await main();}catch(e){console.error('PRIVATE-01a FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[users]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

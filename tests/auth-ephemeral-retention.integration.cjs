'use strict';
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {Pool}=require('pg');
const {pruneExpiredAuth,EphemeralRetentionUnavailableError}=require('./apps/api/dist/auth-ephemeral-retention.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='prune_'+randomBytes(5).toString('hex'),ids=[],invites=[],oidc=[],mail=[];
const hash=()=>randomBytes(32).toString('hex');
const tables=['auth_one_time_tokens','auth_mail_requests','auth_oidc_attempts','auth_invitation_email_challenges','auth_reauth_grants','auth_email_link_challenges'];
const keys=['oneTimeTokens','mailRequests','oidcAttempts','invitationChallenges','reauthGrants','emailLinkChallenges'];
async function user(){
 const u=(await pool.query("INSERT INTO auth_users(username,admission_status) VALUES($1,'APPROVED') RETURNING id",[prefix])).rows[0].id;ids.push(u);
 const identity=(await pool.query("INSERT INTO auth_identities(user_id,provider,provider_subject) VALUES($1,'GOOGLE',$2) RETURNING id",[u,prefix])).rows[0].id;
 return {u,identity};
}
async function fixture(a,expired){
 const offset=expired?-1:20;
 const i=(await pool.query("INSERT INTO auth_invitations(token_hash,target_email,provider,created_at,expires_at) VALUES($1,$2,'EMAIL',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 day') RETURNING id",[hash(),prefix+'@example.test'])).rows[0].id;invites.push(i);
 const s=(await pool.query("INSERT INTO auth_sessions(user_id,refresh_token_hash,refresh_family_id,expires_at) VALUES($1,$2,$3,clock_timestamp()+interval '1 day') RETURNING id",[a.u,hash(),randomUUID()])).rows[0].id;
 const rowIds=[randomUUID(),randomUUID(),hash(),randomUUID(),hash(),s];mail.push(rowIds[1]);oidc.push(rowIds[2]);
 await pool.query("INSERT INTO auth_one_time_tokens(id,user_id,purpose,token_hash,email_snapshot,created_at,expires_at) VALUES($1,$2,'PASSWORD_RESET',$3,$4,clock_timestamp()-interval '1 hour',clock_timestamp()+($5::int*interval '1 minute'))",[rowIds[0],a.u,hash(),prefix+'@example.test',offset]);
 await pool.query("INSERT INTO auth_mail_requests(id,purpose,encrypted_email,created_at,expires_at) VALUES($1,'PASSWORD_RESET',$2,clock_timestamp()-interval '1 hour',clock_timestamp()+($3::int*interval '1 minute'))",[rowIds[1],randomBytes(40),offset]);
 await pool.query("INSERT INTO auth_oidc_attempts(state_hash,binding_hash,provider,profile_id,config_hash,created_at,expires_at) VALUES($1,$2,'GOOGLE','ci',$3,clock_timestamp()-interval '1 hour',clock_timestamp()+($4::int*interval '1 minute'))",[rowIds[2],hash(),hash(),offset]);
 await pool.query("INSERT INTO auth_invitation_email_challenges(id,invitation_id,token_hash,created_at,expires_at) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour',clock_timestamp()+($4::int*interval '1 minute'))",[rowIds[3],i,hash(),offset]);
 await pool.query("INSERT INTO auth_reauth_grants(session_id,purpose,user_id,identity_id,token_hash,created_at,expires_at) VALUES($1,'LINK_GOOGLE',$2,$3,$4,clock_timestamp()-interval '1 hour',clock_timestamp()+($5::int*interval '1 minute'))",[s,a.u,a.identity,rowIds[4],offset]);
 await pool.query("INSERT INTO auth_email_link_challenges(session_id,user_id,identity_id,target_email,token_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 hour',clock_timestamp()+($6::int*interval '1 minute'))",[s,a.u,a.identity,prefix+'@example.test',hash(),offset]);
 return {rowIds,i,s};
}
const cols=['id','id','state_hash','id','token_hash','session_id'];
async function present(f,j){return (await pool.query('SELECT 1 FROM '+tables[j]+' WHERE '+cols[j]+'=$1',[f.rowIds[j]])).rowCount===1;}
async function all(f,wanted){for(let j=0;j<tables.length;j++)assert.equal(await present(f,j),wanted,tables[j]);}
async function main(){
 const a=await user(),expired=await fixture(a,true),live=await fixture(a,false),locked=await fixture(a,true);
 await assert.rejects(pruneExpiredAuth(pool,{batchSize:0}),TypeError);
 await assert.rejects(pruneExpiredAuth(pool,{batchSize:1001}),TypeError);
 const c=await pool.connect();
 try{
  await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(245819,305)');
  const busy=await pruneExpiredAuth(pool);assert.equal(busy.outcome,'busy');assert.ok(Object.values(busy.deleted).every(n=>n===0));
 }finally{await c.query('ROLLBACK');c.release();}
 const broken={connect:async()=>{const c=await pool.connect();return {query:(sql,args)=>sql.includes('DELETE FROM auth_email_link_challenges')?c.query('SELECT 1/0'):c.query(sql,args),release:()=>c.release()};}};
 await assert.rejects(pruneExpiredAuth(broken,{batchSize:1000}),EphemeralRetentionUnavailableError);await all(expired,true);
 const held=await pool.connect();
 try{
  await held.query('BEGIN');await held.query('SELECT id FROM auth_one_time_tokens WHERE id=$1 FOR UPDATE',[locked.rowIds[0]]);
  const result=await pruneExpiredAuth(pool,{batchSize:1});assert.equal(result.outcome,'completed');assert.deepEqual(Object.keys(result.deleted),keys);
  assert.ok(Object.values(result.deleted).every(n=>n<=1));assert.ok(await present(locked,0));await all(live,true);
 }finally{await held.query('ROLLBACK');held.release();}
 const result=await pruneExpiredAuth(pool,{batchSize:1000});assert.equal(result.outcome,'completed');
 await all(expired,false);await all(locked,false);await all(live,true);
 for(const f of [expired,locked,live]){
  assert.equal((await pool.query('SELECT id FROM auth_invitations WHERE id=$1',[f.i])).rowCount,1);
  assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE id=$1',[f.s])).rowCount,1);
 }
 const env={...process.env,AUTH_OPERATOR_LOCAL:'1'};
 const run=args=>spawnSync(process.execPath,['apps/api/dist/auth-operator.cjs',...args],{env,encoding:'utf8',timeout:15000});
 assert.equal(run(['prune-expired','1001']).status,2);
 for(const command of ['prune-expired','prune-sessions']){
  const x=run([command,'10']);assert.equal(x.status,0,x.stderr);assert.equal(JSON.parse(x.stdout).outcome,'completed');
 }
 await all(live,true);
 console.log('AUTH-04g1 PASS: six expired-only tables, bounded deletion, busy lock, SQL rollback, live records and operator subprocess.');
}
(async()=>{try{await main();}catch(e){console.error('AUTH-04g1 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_oidc_attempts WHERE state_hash=ANY($1::text[])',[oidc]);await pool.query('DELETE FROM auth_mail_requests WHERE id=ANY($1::uuid[])',[mail]);await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[invites]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[ids]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

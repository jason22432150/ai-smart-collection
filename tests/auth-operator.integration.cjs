'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const {Pool}=require('pg');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {issueRefreshSession,InvalidRefreshSessionError,rotateRefreshSession}=require('./apps/api/dist/auth-session.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:4});
const prefix='operator_'+randomBytes(5).toString('hex'),email=prefix+'@example.test',password='violet comet orchard 47';
let userId;
function run(args,enabled=true){
 const env={...process.env};if(enabled)env.AUTH_OPERATOR_LOCAL='1';else delete env.AUTH_OPERATOR_LOCAL;
 return spawnSync(process.execPath,['apps/api/dist/auth-operator.cjs',...args],{env,encoding:'utf8',timeout:15000});
}
function ok(args){const x=run(args);assert.equal(x.status,0,x.stderr);assert.equal(x.stderr,'');return JSON.parse(x.stdout);}
async function main(){
 assert.equal(run(['help'],false).status,0);
 assert.equal(run(['users'],false).status,2);
 assert.equal(run(['invite','APPLE',email]).status,2);
 assert.equal(run(['users','101']).status,2);
 const i=ok(['invite','EMAIL',email,'3600']);
 assert.match(i.token,/^[A-Za-z0-9_-]{43}$/);
 const stored=(await pool.query('SELECT token_hash FROM auth_invitations WHERE id=$1',[i.id])).rows[0];
 assert.notEqual(stored.token_hash,i.token);
 const list=ok(['invitations','100']);
 assert.ok(list.items.some(x=>x.id===i.id&&x.status==='PENDING'));
 assert.ok(!JSON.stringify(list).includes(i.token));assert.ok(!JSON.stringify(list).includes(stored.token_hash));
 ok(['revoke-invite',i.id]);
 assert.ok(ok(['invitations','100']).items.some(x=>x.id===i.id&&x.status==='REVOKED'));
 const a=await registerEmailAccount(pool,{username:prefix,email,password});userId=a.userId;
 const v=await issueEmailVerificationToken(pool,userId);await activateEmailAccount(pool,v.token,password);
 assert.equal(ok(['approve',userId]).admissionStatus,'APPROVED');
 const s=await issueRefreshSession(pool,userId);
 assert.equal(ok(['suspend',userId]).admissionStatus,'SUSPENDED');
 await assert.rejects(rotateRefreshSession(pool,s.refreshToken),InvalidRefreshSessionError);
 assert.equal(ok(['approve',userId]).admissionStatus,'APPROVED');
 await assert.rejects(rotateRefreshSession(pool,s.refreshToken),InvalidRefreshSessionError);
 const second=await issueRefreshSession(pool,userId),third=await issueRefreshSession(pool,userId);
 const detail=ok(['user',userId]);
 assert.equal(detail.email,email);assert.equal(detail.active_device_count,2);assert.equal(detail.admission_status,'APPROVED');
 assert.ok(!JSON.stringify(detail).includes(second.refreshToken));
 assert.equal(ok(['revoke-sessions',userId]).revokedSessions,2);
 assert.equal(ok(['revoke-sessions',userId]).revokedSessions,0);
 await assert.rejects(rotateRefreshSession(pool,second.refreshToken),InvalidRefreshSessionError);
 await assert.rejects(rotateRefreshSession(pool,third.refreshToken),InvalidRefreshSessionError);
 assert.equal(ok(['user',userId]).active_device_count,0);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM auth_security_events WHERE user_id=$1 AND event_type='OPERATOR_SESSIONS_REVOKED' AND actor_family_id IS NULL AND target_family_id IS NULL",[userId])).rows[0].n,1);
 const users=ok(['users','100']);
 assert.ok(users.items.some(x=>x.id===userId&&x.admission_status==='APPROVED'));
 assert.ok(!JSON.stringify(users).includes(password));
 const page=ok(['users','1']);assert.ok(page.items.length<=1);
 if(page.nextCursor)assert.ok(ok(['users','100',page.nextCursor]).items.every(x=>x.id>page.nextCursor));
 assert.equal(run(['user','00000000-0000-4000-8000-000000000000']).status,2);
 assert.equal(run(['revoke-sessions','00000000-0000-4000-8000-000000000000']).status,2);
 const invalid=run(['approve','00000000-0000-4000-8000-000000000000']);assert.equal(invalid.status,2);assert.equal(invalid.stdout,'');
 console.log('PRIVATE-02 PASS: real CLI subprocess, local opt-in, invite lifecycle, bounded lists, approval, suspension and no token resurrection.');
}
(async()=>{try{await main();}catch(e){console.error('PRIVATE-02 FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_invitations WHERE target_email=$1',[email]);if(userId)await pool.query('DELETE FROM auth_users WHERE id=$1',[userId]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

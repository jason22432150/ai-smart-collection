'use strict';
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {Pool}=require('pg');
const {issueInvitation,revokeInvitation,checkInvitation}=require('./apps/api/dist/auth-invitations.cjs');
const {createInvitedEmailService,InvitedEmailRejectedError,InvitedEmailUnavailableError}=require('./apps/api/dist/auth-invited-email.cjs');
const {authenticateEmailPassword}=require('./apps/api/dist/auth-email-password.cjs');
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:8});
const prefix='enroll_'+randomBytes(5).toString('hex'),ids=[],users=[],mail=[];
const limiter={check:async()=>({allowed:true})};
const mailer={send:async(purpose,envelope)=>{assert.equal(purpose,'INVITE_VERIFY');mail.push(envelope);return {accepted:true};}};
const service=createInvitedEmailService({pool,limiter,mailer});
const password='violet comet orchard 47';
const ip='192.0.2.1';
async function invite(label,provider='EMAIL'){
 const i=await issueInvitation(pool,{email:prefix+'_'+label+'@example.test',provider});ids.push(i.id);return i;
}
const req=i=>({email:i.email,invitationToken:i.token,clientIp:ip});
async function send(i){assert.deepEqual(await service.requestVerification(req(i)),{accepted:true});const m=mail.at(-1);assert.equal(m.targetEmail,i.email);return m.token;}
const activate=(i,code,label='alice',extra={})=>service.activate({...req(i),verificationToken:code,username:prefix+'_'+label,password,...extra});
async function main(){
 const i=await invite('alice'),wrong=await invite('wrong'),google=await invite('google','GOOGLE');
 await assert.rejects(service.requestVerification(req(google)),InvitedEmailRejectedError);
 await assert.rejects(service.requestVerification({...req(i),email:wrong.email}),InvitedEmailRejectedError);
 assert.equal(mail.length,0);
 const code=await send(i);
 assert.equal((await pool.query('SELECT id FROM auth_users WHERE primary_email=$1',[i.email])).rowCount,0);
 const stored=(await pool.query('SELECT token_hash,expires_at FROM auth_invitation_email_challenges WHERE invitation_id=$1',[i.id])).rows[0];
 assert.equal(stored.token_hash,createHash('sha256').update(code,'ascii').digest('hex'));
 assert.notEqual(stored.token_hash,code);
 assert.ok(stored.expires_at.getTime()<=Date.now()+901000);
 await assert.rejects(activate(wrong,code,'wrong'),InvitedEmailRejectedError);
 await assert.rejects(activate(i,randomBytes(32).toString('base64url')),InvitedEmailRejectedError);
 await assert.rejects(activate(i,code,'alice',{password:'weak'}),InvitedEmailRejectedError);
 assert.equal(await checkInvitation(pool,i.token,{email:i.email,provider:'EMAIL'}),true);
 // Username collision rolls back the invitation and challenge.
 const dummy=(await pool.query('INSERT INTO auth_users(username) VALUES($1) RETURNING id',[prefix+'_alice'])).rows[0].id;users.push(dummy);
 await assert.rejects(activate(i,code),InvitedEmailRejectedError);
 assert.equal(await checkInvitation(pool,i.token,{email:i.email,provider:'EMAIL'}),true);
 await pool.query('DELETE FROM auth_users WHERE id=$1',[dummy]);
 const pair=await Promise.allSettled([activate(i,code),activate(i,code,'other')]);
 const wins=pair.filter(x=>x.status==='fulfilled');assert.equal(wins.length,1);
 assert.ok(pair.find(x=>x.status==='rejected').reason instanceof InvitedEmailRejectedError);
 const account=wins[0].value;users.push(account.userId);assert.equal(account.requiresVerification,false);
 assert.equal((await authenticateEmailPassword(pool,{email:i.email,password})).userId,account.userId);
 assert.equal((await pool.query('SELECT id FROM auth_invitation_email_challenges WHERE invitation_id=$1',[i.id])).rowCount,0);
 assert.equal(await checkInvitation(pool,i.token,{email:i.email,provider:'EMAIL'}),false);
 await assert.rejects(activate(i,code),InvitedEmailRejectedError);
 const expired=await invite('expired'),expiredCode=await send(expired);
 await pool.query("UPDATE auth_invitation_email_challenges SET created_at=clock_timestamp()-interval '20 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE invitation_id=$1",[expired.id]);
 await assert.rejects(activate(expired,expiredCode,'expired'),InvitedEmailRejectedError);
 const revoked=await invite('revoked'),revokedCode=await send(revoked);await revokeInvitation(pool,revoked.id);
 await assert.rejects(activate(revoked,revokedCode,'revoked'),InvitedEmailRejectedError);
 const resend=await invite('resend');
 const failed=createInvitedEmailService({pool,limiter,mailer:{send:async()=>{throw Error('private SMTP error');}}});
 await assert.rejects(failed.requestVerification(req(resend)),{message:'invited_email_unavailable'});
 assert.equal(await checkInvitation(pool,resend.token,{email:resend.email,provider:'EMAIL'}),true);
 const retry=await send(resend);const second=await activate(resend,retry,'resend');users.push(second.userId);
 const denied=createInvitedEmailService({pool,limiter:{check:async()=>({allowed:false})},mailer});
 await assert.rejects(denied.requestVerification(req(wrong)),InvitedEmailRejectedError);
 const off=createInvitedEmailService({pool,limiter:{check:async()=>{throw Error('private Redis');}},mailer});
 await assert.rejects(off.requestVerification(req(wrong)),InvitedEmailUnavailableError);
 console.log('PRIVATE-01b PASS: no pre-account, mailbox proof, invitation binding, concurrent redemption, rollback, expiry, resend and rate-limit failure.');
}
(async()=>{try{await main();}catch(e){console.error('PRIVATE-01b FAIL:',e.name,e.message);process.exitCode=1;}finally{try{await pool.query('DELETE FROM auth_invitations WHERE id=ANY($1::uuid[])',[ids]);await pool.query('DELETE FROM auth_users WHERE id=ANY($1::uuid[])',[users]);}catch(e){console.error('fixture cleanup failed:',e.name);process.exitCode=1;}await pool.end();}})();

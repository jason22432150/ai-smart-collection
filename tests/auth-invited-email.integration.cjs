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
async function manualEnrollment(){
 const {parse,execute}=require('./apps/api/dist/auth-operator.cjs');
 const {loginEmailSession}=require('./apps/api/dist/auth-email-login.cjs');
 const {issuePasswordResetToken}=require('./apps/api/dist/auth-password-reset.cjs');
 const {issueEmailVerificationToken,InvalidEmailVerificationError}=require('./apps/api/dist/auth-email-verification.cjs');
 const {suspendAccount}=require('./apps/api/dist/auth-admission.cjs');
 const {InvalidEmailCredentialsError}=require('./apps/api/dist/auth-email-password.cjs');
 const options={delivery:'manual',webOrigin:'https://web.example.com'};
 const email=prefix+'_manual@example.test',cmd=parse(['invite','MANUAL',email]);
 assert.equal(cmd.ttl,900);
 for(const invalid of ['0','59','3601','86400'])assert.throws(()=>parse(['invite','MANUAL',email,invalid]));
 await assert.rejects(execute(pool,cmd),/invalid_command/);
 await assert.rejects(execute(pool,cmd,{...options,webOrigin:'http://web.example.com'}),/invalid_command/);
 await assert.rejects(execute(pool,parse(['invite','EMAIL',email]),options),/invalid_command/);
 async function issue(ttl=900){
  const issued=await execute(pool,{...cmd,ttl},options);ids.push(issued.id);
  const url=new URL(issued.activationUrl);
  assert.equal(url.origin,options.webOrigin);assert.equal(url.search,'');assert.equal(url.pathname,'/');
  assert.match(url.hash,/^#activate=[A-Za-z0-9_-]{43}$/);assert.equal(issued.token,undefined);
  const token=url.hash.slice('#activate='.length);
  const stored=(await pool.query("SELECT token_hash,provider,extract(epoch from (expires_at-created_at))::int AS ttl FROM auth_invitations WHERE id=$1",[issued.id])).rows[0];
  assert.equal(stored.provider,'MANUAL');assert.equal(stored.ttl,ttl);
  assert.equal(stored.token_hash,createHash('sha256').update(token).digest('hex'));
  return {...issued,token};
 }
 const enroll=createInvitedEmailService({pool,limiter,manual:true});
 const active=await issue(3600),expired=await issue(60),revoked=await issue(),smtp=await invite('mailonly');
 const input={...req(active),username:prefix+'_manual',password};
 await revokeInvitation(pool,revoked.id);
 await pool.query("UPDATE auth_invitations SET created_at=clock_timestamp()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id]);
 const before=mail.length;
 await assert.rejects(service.requestVerification(req(active)),InvitedEmailRejectedError);
 await assert.rejects(enroll.requestVerification(req(active)),InvitedEmailRejectedError);
 for(const patch of [req(smtp),req(expired),req(revoked),{email:smtp.email},{password:'weak'},{invitationToken:''},{verificationToken:active.token}]){
  await assert.rejects(enroll.activate({...input,...patch}),InvitedEmailRejectedError);
 }
 const denied=createInvitedEmailService({pool,limiter:{check:async()=>({allowed:false})},manual:true});
 await assert.rejects(denied.activate(input),InvitedEmailRejectedError);
 const pair=await Promise.allSettled([enroll.activate(input),enroll.activate(input)]);
 const wins=pair.filter(x=>x.status==='fulfilled');assert.equal(wins.length,1);
 const userId=wins[0].value.userId;users.push(userId);
 assert.ok(pair.find(x=>x.status==='rejected').reason instanceof InvitedEmailRejectedError);
 const record=(await pool.query('SELECT admission_status,email_verified_at FROM auth_users WHERE id=$1',[userId])).rows[0];
 assert.deepEqual(record,{admission_status:'APPROVED',email_verified_at:null});
 assert.equal((await pool.query('SELECT id FROM auth_sessions WHERE user_id=$1',[userId])).rowCount,0);
 assert.equal((await pool.query('SELECT id FROM auth_invitation_email_challenges WHERE invitation_id=$1',[active.id])).rowCount,0);
 assert.equal(await issuePasswordResetToken(pool,email),null);
 await assert.rejects(issueEmailVerificationToken(pool,userId),InvalidEmailVerificationError);
 await assert.rejects(enroll.activate(input),InvitedEmailRejectedError);
 const duplicate=await issue();
 await assert.rejects(enroll.activate({...input,...req(duplicate),username:prefix+'_second',password:'fixture different secret 19'}),InvitedEmailRejectedError);
 assert.equal((await pool.query('SELECT consumed_at FROM auth_invitations WHERE id=$1',[duplicate.id])).rows[0].consumed_at,null);
 const creds={email,password,clientIp:ip};
 assert.equal((await loginEmailSession(pool,limiter,creds)).userId,userId);
 await suspendAccount(pool,userId);
 await assert.rejects(loginEmailSession(pool,limiter,creds),InvalidEmailCredentialsError);
 assert.equal(mail.length,before);
 console.log('MANUAL PASS: isolated invite type, bound single-use link, expiry, revocation, no mail/reset/verification, password login and suspension.');
}
async function main(){
 await manualEnrollment();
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

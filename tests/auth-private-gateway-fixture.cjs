'use strict';
const assert=require('node:assert/strict');
const {randomBytes,createHmac}=require('node:crypto');
const {Pool}=require('pg');
const {createClient}=require('@redis/client');
const {registerEmailAccount}=require('./apps/api/dist/auth-email-password.cjs');
const {issueEmailVerificationToken,activateEmailAccount}=require('./apps/api/dist/auth-email-verification.cjs');
const {approveAccount}=require('./apps/api/dist/auth-admission.cjs');
const {readAuthMode}=require('./apps/api/dist/auth-mode.js');
const mode=readAuthMode(process.env),pool=new Pool({connectionString:process.env.DATABASE_URL,max:2});
const prefix='gateway_'+randomBytes(5).toString('hex'),password='violet comet orchard 47';
const idFile='/tmp/collection-gateway-ci-account';
(async()=>{let id,redis;
 try{
  assert.equal(mode.config.gatewayEnabled,true);
  const denied=await fetch('http://172.30.239.3:3000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Collection-Client-IP':'203.0.113.42'},body:'{}'});
  assert.equal(denied.status,403);
  const a=await registerEmailAccount(pool,{username:prefix,email:prefix+'@example.test',password});id=a.userId;
  const proof=await issueEmailVerificationToken(pool,id);await activateEmailAccount(pool,proof.token,password);await approveAccount(pool,id);
  require('node:fs').writeFileSync(idFile,JSON.stringify({email:a.email,password,id}),{mode:0o600});
 }catch(e){console.error('gateway fixture creation failed:',e.name,e.message);process.exitCode=1;}
 finally{await pool.end();}
})();

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {readPrivateDeployment,preflightCompose}=require('../scripts/private-deployment-preflight.cjs');
const random=()=>randomBytes(32).toString('base64');
function fixture(){
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
 return {NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_API_ORIGIN:'https://api.example.com',PRIVATE_WEB_ORIGIN:'https://collection.example.com',PRIVATE_POSTGRES_PASSWORD:randomBytes(32).toString('hex'),PRIVATE_REDIS_PASSWORD:randomBytes(32).toString('hex'),AUTH_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PRIVATE_RATE_SECRET_B64:random(),AUTH_PRIVATE_MAIL_KEY_B64:random(),AUTH_PRIVATE_SMTP_HOST:'smtp.example.com',AUTH_PRIVATE_SMTP_PORT:'587',AUTH_PRIVATE_SMTP_MODE:'starttls',AUTH_PRIVATE_SMTP_USER:'fixture',AUTH_PRIVATE_SMTP_PASSWORD:'fixture-only-mail-password',AUTH_PRIVATE_SMTP_FROM:'fixture@example.com',AUTH_PRIVATE_GOOGLE:'false'};
}
test('private deployment preflight accepts independent production settings and no Google secrets when disabled',()=>{
 const env=fixture(),c=readPrivateDeployment(env);
 assert.equal(c.apiOrigin,env.PRIVATE_API_ORIGIN);assert.equal(c.nativeGoogle,null);assert.equal(c.webGoogle,null);
 assert.equal(c.emailDelivery,'smtp');assert.equal(c.rateSecret.length,32);assert.equal(c.smtp.mode,'starttls');assert.match(c.publicKey,/BEGIN PUBLIC KEY/);
});
test('private preflight rejects mixed demo/preview, missing or malformed secrets, insecure transport, nonpublic origins and cross-service key reuse',()=>{
 const env=fixture();
 const variants=[{NODE_ENV:'test'},{AUTH_MODE:'jwt-preview'},{ALLOW_DEMO_AUTH:'true'},{DEMO_BEARER_TOKEN:''},{AUTH_PREVIEW_HTTP:'false'},{WEB_AUTH_PREVIEW:'false'},{PRIVATE_API_ORIGIN:'http://api.example.com'},{PRIVATE_API_ORIGIN:'https://127.0.0.1'},{PRIVATE_API_ORIGIN:'https://api.example.com/path'},{PRIVATE_API_ORIGIN:env.PRIVATE_WEB_ORIGIN},{PRIVATE_REDIS_PASSWORD:env.PRIVATE_POSTGRES_PASSWORD},{AUTH_PRIVATE_RATE_SECRET_B64:env.AUTH_PRIVATE_MAIL_KEY_B64},{AUTH_PRIVATE_RATE_SECRET_B64:Buffer.alloc(32).toString('base64')},{AUTH_PRIVATE_KEY_B64:'not-a-key'},{AUTH_PRIVATE_SMTP_PORT:'25'},{AUTH_PRIVATE_SMTP_MODE:'implicit'},{AUTH_PRIVATE_SMTP_PASSWORD:'REPLACE_PASSWORD'},{AUTH_PRIVATE_SMTP_FROM:'bad@example.com\nBcc: x@example.com'},{AUTH_PRIVATE_WEB_GOOGLE_CLIENT_ID:'unexpected'}];
 for(const v of variants)assert.throws(()=>readPrivateDeployment({...env,...v}),/invalid_private_configuration:/);
});
test('Google profiles require independent credentials and derive fixed HTTPS callbacks',()=>{
 const e={...fixture(),AUTH_PRIVATE_GOOGLE:'true'};
 for(const p of ['AUTH_PRIVATE_NATIVE_GOOGLE','AUTH_PRIVATE_WEB_GOOGLE']){
  e[p+'_CLIENT_ID']=p.toLowerCase()+'.apps.googleusercontent.com';e[p+'_CLIENT_SECRET']=random();e[p+'_STATE_KEY_B64']=random();
 }
 const c=readPrivateDeployment(e);
 assert.equal(c.nativeGoogle.redirectUri,e.PRIVATE_API_ORIGIN+'/api/v1/auth/google/callback');
 assert.equal(c.webGoogle.redirectUri,e.PRIVATE_WEB_ORIGIN+'/api/web/google/callback');
 assert.throws(()=>readPrivateDeployment({...e,AUTH_PRIVATE_WEB_GOOGLE_CLIENT_ID:e.AUTH_PRIVATE_NATIVE_GOOGLE_CLIENT_ID}),/isolation/);
 assert.throws(()=>readPrivateDeployment({...e,AUTH_PRIVATE_WEB_GOOGLE_STATE_KEY_B64:e.AUTH_PRIVATE_NATIVE_GOOGLE_STATE_KEY_B64}),/reused_secret/);
 assert.throws(()=>readPrivateDeployment({...e,AUTH_PRIVATE_WEB_GOOGLE_CLIENT_SECRET:''}),/invalid_private_configuration/);
});

test('private gateway requires an explicit valid flag and defaults to disabled',()=>{
 const env=fixture();assert.equal(readPrivateDeployment(env).gatewayEnabled,false);
 assert.equal(readPrivateDeployment({...env,PRIVATE_GATEWAY_ENABLED:'true'}).gatewayEnabled,true);
 assert.throws(()=>readPrivateDeployment({...env,PRIVATE_GATEWAY_ENABLED:'1'}),/invalid_private_configuration:PRIVATE_GATEWAY_ENABLED/);
});

test('private Web requires the explicit gateway and defaults off',()=>{
 const env=fixture();assert.equal(readPrivateDeployment(env).webEnabled,false);
 assert.throws(()=>readPrivateDeployment({...env,PRIVATE_WEB_ENABLED:'true'}),/PRIVATE_WEB_ENABLED/);
 assert.equal(readPrivateDeployment({...env,PRIVATE_GATEWAY_ENABLED:'true',PRIVATE_WEB_ENABLED:'true'}).webEnabled,true);
 assert.throws(()=>readPrivateDeployment({...env,PRIVATE_WEB_ENABLED:'1'}),/PRIVATE_WEB_ENABLED/);
});

test('host Compose preflight validates separate database credentials and disabled OAuth slots',()=>{
 const env={...fixture(),PRIVATE_API_DB_PASSWORD:randomBytes(32).toString('hex')};
 const c=preflightCompose(env);assert.equal(c.databaseMode,'runtime');assert.equal(c.databaseRole,'collection_api_runtime');
 assert.equal(c.postgresPassword,env.PRIVATE_API_DB_PASSWORD);
 assert.throws(()=>preflightCompose({...env,PRIVATE_API_DB_PASSWORD:env.PRIVATE_POSTGRES_PASSWORD}),/database_separation/);
 assert.throws(()=>preflightCompose({...env,SNAPSHOT_MAINTENANCE_DB_PASSWORD:env.PRIVATE_API_DB_PASSWORD}),/database_separation/);
 assert.throws(()=>preflightCompose({...env,PRIVATE_API_DB_PASSWORD:''}),/database_separation/);
 assert.throws(()=>preflightCompose({...env,AUTH_PRIVATE_WEB_GOOGLE_CLIENT_ID:'unexpected'}),/disabled_google_configuration/);
 assert.throws(()=>preflightCompose({...env,PRIVATE_API_DB_PASSWORD:env.PRIVATE_REDIS_PASSWORD}),/reused_secret/);
});

test('optional offline review credentials must be separate and deny-only',()=>{
 const env={...fixture(),PRIVATE_API_DB_PASSWORD:randomBytes(32).toString('hex')};
 const review={...env,SOURCE_REVIEW_MODE:'deny-only',SOURCE_REVIEW_DB_PASSWORD:randomBytes(32).toString('hex'),SOURCE_REVIEW_INTERVAL_SECONDS:'5'};
 assert.equal(preflightCompose(review).databaseRole,'collection_api_runtime');
 for(const p of [{SOURCE_REVIEW_MODE:'capture'},{SOURCE_REVIEW_DB_PASSWORD:env.PRIVATE_API_DB_PASSWORD},{SOURCE_REVIEW_DB_PASSWORD:env.PRIVATE_POSTGRES_PASSWORD},{SOURCE_REVIEW_DB_PASSWORD:env.PRIVATE_REDIS_PASSWORD}])assert.throws(()=>preflightCompose({...review,...p}),/database_separation/);
 assert.throws(()=>preflightCompose({...review,SOURCE_REVIEW_INTERVAL_SECONDS:'1'}),/invalid_source_review_interval/);
});

test('optional AI worker requires distinct credential, explicit loopback configuration and bounded intervals',()=>{
 const env={...fixture(),PRIVATE_API_DB_PASSWORD:randomBytes(32).toString('hex')};
 const ai={...env,SOURCE_AI_WORKER_MODE:'loopback-only',SOURCE_AI_WORKER_DB_PASSWORD:randomBytes(32).toString('hex'),SOURCE_AI_WORKER_ORIGIN:'http://127.0.0.1:18888',SOURCE_AI_WORKER_MODEL:'ci-model'};
 assert.equal(preflightCompose(ai).databaseRole,'collection_api_runtime');
 for(const v of [{SOURCE_AI_WORKER_MODE:''},{SOURCE_AI_WORKER_DB_PASSWORD:env.PRIVATE_POSTGRES_PASSWORD},{SOURCE_AI_WORKER_DB_PASSWORD:env.PRIVATE_API_DB_PASSWORD},{SOURCE_AI_WORKER_DB_PASSWORD:env.PRIVATE_REDIS_PASSWORD},{SOURCE_AI_WORKER_ORIGIN:'http://192.168.1.1:8080'},{SOURCE_AI_WORKER_INTERVAL_SECONDS:'0'}])assert.throws(()=>preflightCompose({...ai,...v}));
});

test('manual email delivery is explicit and rejects mixed transports in both preflights',()=>{
 const legacy=fixture();
 const env={...legacy,AUTH_PRIVATE_EMAIL_DELIVERY:'manual'};
 const smtpFields=Object.keys(env).filter(k=>k.startsWith('AUTH_PRIVATE_SMTP_'));
 for(const key of smtpFields)delete env[key];
 for(const read of [readPrivateDeployment,e=>preflightCompose({...e,PRIVATE_API_DB_PASSWORD:randomBytes(32).toString('hex')})]){
  const result=read(env);
  assert.equal(result.emailDelivery,'manual');
  assert.equal(result.smtp,null);
  assert.equal(result.nativeGoogle,null);
  assert.equal(read({...env,...Object.fromEntries(smtpFields.map(k=>[k,'']))}).smtp,null);
  for(const key of smtpFields){
   assert.throws(()=>read({...env,[key]:legacy[key]}),/disabled_smtp_configuration/);
   assert.throws(()=>read({...legacy,[key]:''}),/invalid_private_configuration/);
  }
  for(const patch of [
   {AUTH_PRIVATE_EMAIL_DELIVERY:undefined},{AUTH_PRIVATE_EMAIL_DELIVERY:'smtp'},
   {AUTH_PRIVATE_EMAIL_DELIVERY:''},{AUTH_PRIVATE_EMAIL_DELIVERY:'MANUAL'},
   {AUTH_PRIVATE_GOOGLE:'true'},{AUTH_PRIVATE_RATE_SECRET_B64:env.AUTH_PRIVATE_MAIL_KEY_B64},
   {AUTH_PRIVATE_MAIL_KEY_B64:''},{AUTH_PRIVATE_RATE_SECRET_B64:''},
   {PRIVATE_WEB_ORIGIN:'http://web.example.com'},{PRIVATE_API_ORIGIN:'https://192.168.1.8'},
   {PRIVATE_WEB_ORIGIN:env.PRIVATE_API_ORIGIN},{ALLOW_DEMO_AUTH:'true'}
  ])assert.throws(()=>read({...env,...patch}));
 }
});

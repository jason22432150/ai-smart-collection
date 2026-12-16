'use strict';
// Pure production configuration preflight; does NOT enable a listener.
const {createPrivateKey,createPublicKey}=require('node:crypto');
const {isIP}=require('node:net');
const fail=field=>{throw Error('invalid_private_configuration:'+field);};
function dns(host){
 return typeof host==='string'&&host.length<=253&&!isIP(host)&&host.includes('.')&&!host.endsWith('.')&&host.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))&&!/(?:^|\.)(localhost|local|test|invalid|example|onion)$/.test(host);
}
function origin(env,name){
 const raw=env[name];let u;try{u=new URL(raw);}catch{fail(name);}
 if(u.protocol!=='https:'||u.origin!==raw||u.username||u.password||u.port||!dns(u.hostname))fail(name);
 return u.origin;
}
function required(env,name,max=4096){
 const v=env[name];if(typeof v!=='string'||!v||v.length>max||/[\x00-\x1f\x7f]/.test(v)||v!==v.trim()||/^REPLACE_/i.test(v))fail(name);return v;
}
function b64(env,name){
 const v=required(env,name,44),b=Buffer.from(v,'base64');if(b.length!==32||b.toString('base64')!==v)fail(name);return b;
}
function hex(env,name){
 const v=required(env,name,64);if(!/^[0-9a-f]{64}$/.test(v)||new Set(v).size<8)fail(name);return v;
}
function signing(env){
 const v=required(env,'AUTH_PRIVATE_KEY_B64',8192),raw=Buffer.from(v,'base64');
 if(raw.toString('base64')!==v)fail('AUTH_PRIVATE_KEY_B64');
 try{
  const key=createPrivateKey(raw.toString('utf8'));
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')fail('AUTH_PRIVATE_KEY_B64');
  return {privateKey:key.export({type:'pkcs8',format:'pem'}).toString(),publicKey:createPublicKey(key).export({type:'spki',format:'pem'}).toString()};
 }catch{fail('AUTH_PRIVATE_KEY_B64');}
}
function google(env,prefix,base,callback){
 const clientId=required(env,prefix+'_CLIENT_ID',253);
 if(!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId))fail(prefix+'_CLIENT_ID');
 const clientSecret=required(env,prefix+'_CLIENT_SECRET',512);
 const secret=b64(env,prefix+'_STATE_KEY_B64');
 return {clientId,clientSecret,secret,redirectUri:base+callback};
}
function readSmtp(env){
 const smtpHost=required(env,'AUTH_PRIVATE_SMTP_HOST',253),smtpPort=required(env,'AUTH_PRIVATE_SMTP_PORT',5),smtpMode=required(env,'AUTH_PRIVATE_SMTP_MODE',8);
 const smtpUser=required(env,'AUTH_PRIVATE_SMTP_USER',512),smtpPassword=required(env,'AUTH_PRIVATE_SMTP_PASSWORD'),smtpFrom=required(env,'AUTH_PRIVATE_SMTP_FROM',254);
 if(!dns(smtpHost)||!['465','587'].includes(smtpPort)||smtpMode!==(smtpPort==='465'?'implicit':'starttls'))fail('smtp_transport');
 if(!/^[^\s@<>]+@[a-z0-9.-]+$/.test(smtpFrom)||!dns(smtpFrom.split('@')[1]))fail('AUTH_PRIVATE_SMTP_FROM');
 return {host:smtpHost,port:Number(smtpPort),mode:smtpMode,user:smtpUser,password:smtpPassword,from:smtpFrom};
}
function readPrivateDeployment(env){
 if(env.NODE_ENV!=='production'||env.AUTH_MODE!=='private'||env.ALLOW_DEMO_AUTH!=='false')fail('mode');
 // Do not let preview variables or demo credentials coexist with private mode.
 if(Object.keys(env).some(k=>k.startsWith('AUTH_PREVIEW_')||k==='DEMO_BEARER_TOKEN'||k==='WEB_AUTH_PREVIEW'||k==='WEB_GOOGLE_PREVIEW'))fail('preview_or_demo');
 const gateway=env.PRIVATE_GATEWAY_ENABLED??'false';
 if(!['true','false'].includes(gateway))fail('PRIVATE_GATEWAY_ENABLED');
 const web=env.PRIVATE_WEB_ENABLED??'false';
 if(!['true','false'].includes(web)||(web==='true'&&gateway!=='true'))fail('PRIVATE_WEB_ENABLED');
 const apiOrigin=origin(env,'PRIVATE_API_ORIGIN'),webOrigin=origin(env,'PRIVATE_WEB_ORIGIN');
 if(apiOrigin===webOrigin)fail('distinct_origins');
 // Legacy deployment is retained only until the explicit Compose cutover.
 const databaseMode=env.PRIVATE_DB_MODE??'legacy';
 if(!['legacy','runtime'].includes(databaseMode))fail('PRIVATE_DB_MODE');
 if(databaseMode==='runtime'&&('PRIVATE_POSTGRES_PASSWORD' in env||'PRIVATE_OPERATOR_DB_PASSWORD' in env||'POSTGRES_PASSWORD' in env||'PGPASSWORD' in env||'SNAPSHOT_MAINTENANCE_DB_PASSWORD' in env))fail('privileged_database_secret');
 if(databaseMode==='legacy'&&'PRIVATE_API_DB_PASSWORD' in env)fail('ambiguous_database_credentials');
 const postgresPassword=hex(env,databaseMode==='runtime'?'PRIVATE_API_DB_PASSWORD':'PRIVATE_POSTGRES_PASSWORD'),redisPassword=hex(env,'PRIVATE_REDIS_PASSWORD');
 const databaseRole=databaseMode==='runtime'?'collection_api_runtime':'smart_collection';
 const rateSecret=b64(env,'AUTH_PRIVATE_RATE_SECRET_B64'),mailKey=b64(env,'AUTH_PRIVATE_MAIL_KEY_B64');
 const emailDelivery=env.AUTH_PRIVATE_EMAIL_DELIVERY===undefined?'smtp':env.AUTH_PRIVATE_EMAIL_DELIVERY;
 if(!['smtp','manual'].includes(emailDelivery))fail('AUTH_PRIVATE_EMAIL_DELIVERY');
 // Compose emits empty slots when SMTP is not provisioned. Never auto-fallback.
 if(emailDelivery==='manual'){
  if(env.AUTH_PRIVATE_GOOGLE!=='false')fail('AUTH_PRIVATE_GOOGLE');
  if(Object.keys(env).some(k=>k.startsWith('AUTH_PRIVATE_SMTP_')&&env[k]!==undefined&&env[k]!==''))fail('disabled_smtp_configuration');
 }
 const smtp=emailDelivery==='smtp'?readSmtp(env):null;
 const flag=env.AUTH_PRIVATE_GOOGLE;
 if(!['true','false'].includes(flag))fail('AUTH_PRIVATE_GOOGLE');
 let nativeGoogle=null,webGoogle=null;
 if(flag==='true'){
  nativeGoogle=google(env,'AUTH_PRIVATE_NATIVE_GOOGLE',apiOrigin,'/api/v1/auth/google/callback');
  webGoogle=google(env,'AUTH_PRIVATE_WEB_GOOGLE',webOrigin,'/api/web/google/callback');
  if(nativeGoogle.clientId===webGoogle.clientId||nativeGoogle.clientSecret===webGoogle.clientSecret)fail('google_profile_isolation');
 }else if(Object.keys(env).some(k=>(k.startsWith('AUTH_PRIVATE_NATIVE_GOOGLE_')||k.startsWith('AUTH_PRIVATE_WEB_GOOGLE_'))&&!(databaseMode==='runtime'&&env[k]===''&&/^(AUTH_PRIVATE_(NATIVE|WEB)_GOOGLE_(CLIENT_ID|CLIENT_SECRET|STATE_KEY_B64))$/.test(k))))fail('disabled_google_configuration');
 const keys=[Buffer.from(postgresPassword,'hex'),Buffer.from(redisPassword,'hex'),rateSecret,mailKey,...(nativeGoogle?[nativeGoogle.secret,webGoogle.secret]:[])];
 for(let i=0;i<keys.length;i++){
  if(new Set(keys[i]).size<8)fail('weak_secret');
  for(let j=0;j<i;j++)if(keys[i].equals(keys[j]))fail('reused_secret');
 }
 return {gatewayEnabled:gateway==='true',webEnabled:web==='true',apiOrigin,webOrigin,databaseMode,databaseRole,postgresPassword,redisPassword,...signing(env),rateSecret,mailKey,emailDelivery,smtp,nativeGoogle,webGoogle};
}
module.exports={readPrivateDeployment,origin};

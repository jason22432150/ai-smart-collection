'use strict';
const {readPrivateDeployment}=require('../apps/api/src/auth-private-config.cjs');
const {timingSafeEqual}=require('node:crypto');
// Host configuration contains both privileged and API credentials; only project
// explicitly allowed fields into the same contract used by the API.
function preflightCompose(env){
 if(env.NODE_ENV!=='production'||env.AUTH_MODE!=='private'||env.ALLOW_DEMO_AUTH!=='false')throw Error('invalid_private_mode');
 if(Object.keys(env).some(k=>k.startsWith('AUTH_PREVIEW_')||['DEMO_BEARER_TOKEN','WEB_AUTH_PREVIEW','WEB_GOOGLE_PREVIEW'].includes(k)))throw Error('invalid_private_mode');
 const admin=env.PRIVATE_POSTGRES_PASSWORD,api=env.PRIVATE_API_DB_PASSWORD,maintenance=env.SNAPSHOT_MAINTENANCE_DB_PASSWORD;
 const valid=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&new Set(v).size>=8;
 if(!valid(admin)||!valid(api)||timingSafeEqual(Buffer.from(admin),Buffer.from(api)))throw Error('invalid_private_database_separation');
 if(maintenance!==undefined&&maintenance!==''&&(!valid(maintenance)||maintenance===admin||maintenance===api))throw Error('invalid_private_database_separation');
 const review=env.SOURCE_REVIEW_DB_PASSWORD,reviewMode=env.SOURCE_REVIEW_MODE;
 if((review!==undefined&&review!=='')||(reviewMode!==undefined&&reviewMode!=='')){
  if(reviewMode!=='deny-only'||!valid(review)||[admin,api,maintenance].includes(review))throw Error('invalid_private_database_separation');
 }
 if(env.SOURCE_REVIEW_INTERVAL_SECONDS!==undefined&&(!/^[0-9]+$/.test(env.SOURCE_REVIEW_INTERVAL_SECONDS)||Number(env.SOURCE_REVIEW_INTERVAL_SECONDS)<5||Number(env.SOURCE_REVIEW_INTERVAL_SECONDS)>300))throw Error('invalid_source_review_interval');
 const ai=env.SOURCE_AI_WORKER_DB_PASSWORD;
 const aiKeys=['SOURCE_AI_WORKER_MODE','SOURCE_AI_WORKER_DB_PASSWORD','SOURCE_AI_WORKER_ORIGIN','SOURCE_AI_WORKER_MODEL',...Object.keys(env).filter(k=>k.startsWith('SOURCE_AI_WORKER_TLS_'))];
 if(aiKeys.some(k=>env[k]!==undefined&&env[k]!=='')){
  if(!valid(ai)||[admin,api,maintenance,review].includes(ai))throw Error('invalid_private_database_separation');
  const {readConfig}=require('../apps/api/src/source-ai-job-runner.cjs');
  readConfig(Object.fromEntries(Object.entries(env).filter(([k])=>k.startsWith('SOURCE_AI_WORKER_'))));
 }
 const keys=['PRIVATE_API_ORIGIN','PRIVATE_WEB_ORIGIN','PRIVATE_REDIS_PASSWORD','AUTH_PRIVATE_KEY_B64','AUTH_PRIVATE_RATE_SECRET_B64','AUTH_PRIVATE_MAIL_KEY_B64','AUTH_PRIVATE_EMAIL_DELIVERY','AUTH_PRIVATE_SMTP_HOST','AUTH_PRIVATE_SMTP_PORT','AUTH_PRIVATE_SMTP_MODE','AUTH_PRIVATE_SMTP_USER','AUTH_PRIVATE_SMTP_PASSWORD','AUTH_PRIVATE_SMTP_FROM','AUTH_PRIVATE_GOOGLE'];
 const projected=Object.fromEntries(keys.map(k=>[k,env[k]]));
 for(const scope of ['NATIVE','WEB'])for(const field of ['CLIENT_ID','CLIENT_SECRET','STATE_KEY_B64']){
  const key='AUTH_PRIVATE_'+scope+'_GOOGLE_'+field;
  projected[key]=env[key]??'';
 }
 const config=readPrivateDeployment({...projected,NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_DB_MODE:'runtime',PRIVATE_API_DB_PASSWORD:api});
 const secretKeys=[config.redisPassword,config.rateSecret.toString('hex'),config.mailKey.toString('hex'),...(config.nativeGoogle?[config.nativeGoogle.secret.toString('hex'),config.webGoogle.secret.toString('hex')]:[])];
 if(secretKeys.includes(admin)||(maintenance&&secretKeys.includes(maintenance))||(review&&secretKeys.includes(review))||(ai&&secretKeys.includes(ai)))throw Error('invalid_private_database_separation');
 return config;
}
module.exports={readPrivateDeployment,preflightCompose};
if(require.main===module){
 try{
  const args=process.argv.slice(2);
  if(args.length>1||(args.length===1&&args[0]!=='--runtime-compose'))throw Error('invalid_preflight_arguments');
  const config=args.length?preflightCompose(process.env):readPrivateDeployment(process.env);
  console.log(JSON.stringify({configurationValid:true,emailDelivery:config.emailDelivery,googleConfigured:config.nativeGoogle!==null,listenerEnabled:false}));
 }catch(e){console.error(e.message);process.exitCode=1;}
}

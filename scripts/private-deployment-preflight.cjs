'use strict';
const {readPrivateDeployment}=require('../apps/api/src/auth-private-config.cjs');
const {timingSafeEqual}=require('node:crypto');
// Host configuration contains both privileged and API credentials; only project
// explicitly allowed fields into the same contract used by the API.
function preflightCompose(env){
 const admin=env.PRIVATE_POSTGRES_PASSWORD,api=env.PRIVATE_API_DB_PASSWORD,maintenance=env.SNAPSHOT_MAINTENANCE_DB_PASSWORD;
 const valid=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&new Set(v).size>=8;
 if(!valid(admin)||!valid(api)||timingSafeEqual(Buffer.from(admin),Buffer.from(api)))throw Error('invalid_private_database_separation');
 if(maintenance!==undefined&&maintenance!==''&&(!valid(maintenance)||maintenance===admin||maintenance===api))throw Error('invalid_private_database_separation');
 const keys=['PRIVATE_API_ORIGIN','PRIVATE_WEB_ORIGIN','PRIVATE_REDIS_PASSWORD','AUTH_PRIVATE_KEY_B64','AUTH_PRIVATE_RATE_SECRET_B64','AUTH_PRIVATE_MAIL_KEY_B64','AUTH_PRIVATE_SMTP_HOST','AUTH_PRIVATE_SMTP_PORT','AUTH_PRIVATE_SMTP_MODE','AUTH_PRIVATE_SMTP_USER','AUTH_PRIVATE_SMTP_PASSWORD','AUTH_PRIVATE_SMTP_FROM','AUTH_PRIVATE_GOOGLE'];
 const projected=Object.fromEntries(keys.map(k=>[k,env[k]]));
 for(const scope of ['NATIVE','WEB'])for(const field of ['CLIENT_ID','CLIENT_SECRET','STATE_KEY_B64']){
  const key='AUTH_PRIVATE_'+scope+'_GOOGLE_'+field;
  projected[key]=env[key]??'';
 }
 return readPrivateDeployment({...projected,NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_DB_MODE:'runtime',PRIVATE_API_DB_PASSWORD:api});
}
module.exports={readPrivateDeployment,preflightCompose};
if(require.main===module){
 try{
  const args=process.argv.slice(2);
  if(args.length>1||(args.length===1&&args[0]!=='--runtime-compose'))throw Error('invalid_preflight_arguments');
  const config=args.length?preflightCompose(process.env):readPrivateDeployment(process.env);
  console.log(JSON.stringify({configurationValid:true,googleConfigured:config.nativeGoogle!==null,listenerEnabled:false}));
 }catch(e){console.error(e.message);process.exitCode=1;}
}

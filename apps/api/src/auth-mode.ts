import {createPrivateKey,createPublicKey} from 'node:crypto';
const {assertDemoMode}=require('./demo-policy.cjs') as {assertDemoMode:(env:NodeJS.ProcessEnv)=>void};
export const DEMO_OWNER='00000000-0000-4000-8000-000000000001';
export const PREVIEW_ISSUER='urn:smart-collection:acl-preview';
export const PREVIEW_AUDIENCE='smart-collection-api';
export const PREVIEW_KID='preview';
export const PRIVATE_ISSUER='urn:smart-collection:private';
export const PRIVATE_AUDIENCE='smart-collection-private-api';
export const PRIVATE_KID='private-v1';
type PrivateGoogle={clientId:string;clientSecret:string;secret:Buffer;redirectUri:string};
type PrivateConfig={gatewayEnabled:boolean;webEnabled:boolean;apiOrigin:string;webOrigin:string;databaseMode:'legacy'|'runtime';databaseRole:'smart_collection'|'collection_api_runtime';postgresPassword:string;redisPassword:string;privateKey:string;publicKey:string;rateSecret:Buffer;mailKey:Buffer;emailDelivery:'smtp'|'manual';smtp:null|{host:string;port:number;mode:'implicit'|'starttls';user:string;password:string;from:string};nativeGoogle:PrivateGoogle|null;webGoogle:PrivateGoogle|null};
const {readPrivateDeployment}=require('./auth-private-config.cjs') as {readPrivateDeployment:(env:NodeJS.ProcessEnv)=>PrivateConfig};
export type PrivateAuthMode={kind:'private';http:true;redisUrl:string;rateSecret:Buffer;privateKey:string;publicKey:string;config:PrivateConfig};
export type AuthMode=PrivateAuthMode|{kind:'demo';token:string}|({kind:'jwt-preview';privateKey:string;publicKey:string}&({http:false}|{http:true;redisUrl:string;rateSecret:Buffer}));
export function readAuthMode(env:NodeJS.ProcessEnv):AuthMode {
 const mode=env.AUTH_MODE??'demo';
 if(mode==='private'){
  const config=readPrivateDeployment(env);
  const expectedDatabase='postgres://'+config.databaseRole+':'+config.postgresPassword+'@postgres:5432/smart_collection';
  if(env.DATABASE_URL!==expectedDatabase)throw Error('invalid_private_database_configuration');
  return {kind:'private',http:true,redisUrl:'redis://collection:'+config.redisPassword+'@redis:6379',rateSecret:config.rateSecret,privateKey:config.privateKey,publicKey:config.publicKey,config};
 }
 if(Object.keys(env).some(k=>k.startsWith('AUTH_PRIVATE_')||k.startsWith('PRIVATE_')))throw Error('ambiguous_private_configuration');
 if(mode==='demo'){
  assertDemoMode(env);
  const token=env.DEMO_BEARER_TOKEN;
  if(!token||token.length<20||token.startsWith('REPLACE_'))throw Error('invalid_demo_secret');
  if(env.AUTH_PREVIEW_PRIVATE_KEY_B64||env.AUTH_PREVIEW_HTTP||env.AUTH_PREVIEW_REDIS_URL||env.AUTH_PREVIEW_RATE_SECRET_B64)throw Error('ambiguous_auth_configuration');
  return {kind:'demo',token};
 }
 // Integration-only, loopback listener. Production and development cannot
 // enable this partial authenticated API before deployment gates are complete.
 if(mode!=='jwt-preview'||env.NODE_ENV!=='test'||env.ALLOW_DEMO_AUTH!=='false'||env.DEMO_BEARER_TOKEN)throw Error('invalid_auth_mode');
 const http=env.AUTH_PREVIEW_HTTP==='true';
 if(env.AUTH_PREVIEW_HTTP!==undefined&&!['true','false'].includes(env.AUTH_PREVIEW_HTTP))throw Error('invalid_preview_http_flag');
 let transport:{http:false}|{http:true;redisUrl:string;rateSecret:Buffer}={http:false};
 if(http){
  const secret=env.AUTH_PREVIEW_RATE_SECRET_B64??'';
  const rateSecret=Buffer.from(secret,'base64');
  if(rateSecret.length!==32||rateSecret.toString('base64')!==secret||!env.AUTH_PREVIEW_REDIS_URL)throw Error('invalid_preview_redis_configuration');
  transport={http:true,redisUrl:env.AUTH_PREVIEW_REDIS_URL,rateSecret};
 }else if(env.AUTH_PREVIEW_REDIS_URL||env.AUTH_PREVIEW_RATE_SECRET_B64)throw Error('ambiguous_preview_configuration');
 const encoded=env.AUTH_PREVIEW_PRIVATE_KEY_B64;
 if(!encoded||encoded.length>8192||!(/^[A-Za-z0-9+/]+={0,2}$/).test(encoded))throw Error('invalid_preview_key');
 try{
  const key=createPrivateKey(Buffer.from(encoded,'base64').toString('utf8'));
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error();
  return {kind:'jwt-preview',...transport,privateKey:key.export({format:'pem',type:'pkcs8'}).toString(),publicKey:createPublicKey(key).export({format:'pem',type:'spki'}).toString()};
 }catch{throw Error('invalid_preview_key');}
}

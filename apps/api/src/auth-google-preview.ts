import type {Pool} from 'pg';
const {createOidcAttemptService}=require('./auth-oidc-attempt.cjs');
const {createGoogleOidcService}=require('./auth-google-oidc.cjs');
type Limiter={check:(action:string,input:{clientIp:string;subject:string})=>Promise<{allowed:boolean}>};
type Config={clientId:string;clientSecret:string;redirectUri:string;secret:Buffer;relay:boolean;web?:true;privateMode?:true};
const names=['CLIENT_ID','CLIENT_SECRET','REDIRECT_URI','STATE_KEY_B64','RELAY'];
export function readGooglePreview(env:NodeJS.ProcessEnv,httpEnabled:boolean):Config|null{
 const flag=env.AUTH_PREVIEW_GOOGLE;
 if(flag!==undefined&&!['true','false'].includes(flag))throw Error('invalid_preview_google_flag');
 if(flag!=='true'){
  if(names.some(k=>env['AUTH_PREVIEW_GOOGLE_'+k]!==undefined))throw Error('ambiguous_preview_google_configuration');
  return null;
 }
 if(!httpEnabled||env.NODE_ENV!=='test')throw Error('invalid_preview_google_mode');
 const clientId=env.AUTH_PREVIEW_GOOGLE_CLIENT_ID,clientSecret=env.AUTH_PREVIEW_GOOGLE_CLIENT_SECRET,redirectUri=env.AUTH_PREVIEW_GOOGLE_REDIRECT_URI,encoded=env.AUTH_PREVIEW_GOOGLE_STATE_KEY_B64;
 if(!clientId||!clientSecret||!redirectUri||!encoded)throw Error('invalid_preview_google_configuration');
 const secret=Buffer.from(encoded,'base64');
 if(secret.length!==32||secret.toString('base64')!==encoded||encoded===env.AUTH_PREVIEW_RATE_SECRET_B64||encoded===env.AUTH_PREVIEW_MAIL_KEY_B64)throw Error('invalid_preview_google_key');
 const relayFlag=env.AUTH_PREVIEW_GOOGLE_RELAY;
 if(relayFlag!==undefined&&!['true','false'].includes(relayFlag))throw Error('invalid_google_relay_flag');
 const relay=relayFlag==='true';
 if(relay&&new URL(redirectUri).pathname!=='/api/v1/auth/google/callback')throw Error('invalid_google_callback_path');
 return {clientId,clientSecret,redirectUri,secret,relay};
}
export function readWebGooglePreview(env:NodeJS.ProcessEnv,httpEnabled:boolean,native:Config|null):Config|null{
 const flag=env.AUTH_PREVIEW_WEB_GOOGLE,prefix='AUTH_PREVIEW_WEB_GOOGLE_';
 const names=['CLIENT_ID','CLIENT_SECRET','REDIRECT_URI','STATE_KEY_B64'];
 if(flag!==undefined&&!['true','false'].includes(flag))throw Error('invalid_preview_web_google_flag');
 if(flag!=='true'){
  if(names.some(k=>env[prefix+k]!==undefined))throw Error('ambiguous_preview_web_google_configuration');
  return null;
 }
 if(!httpEnabled||env.NODE_ENV!=='test')throw Error('invalid_preview_web_google_mode');
 const clientId=env[prefix+'CLIENT_ID'],clientSecret=env[prefix+'CLIENT_SECRET'],redirectUri=env[prefix+'REDIRECT_URI'],encoded=env[prefix+'STATE_KEY_B64'];
 if(!clientId||!clientSecret||!redirectUri||!encoded)throw Error('invalid_preview_web_google_configuration');
 const uri=new URL(redirectUri),secret=Buffer.from(encoded,'base64');
 if(uri.protocol!=='https:'||uri.username||uri.password||uri.search||uri.hash||uri.href!==redirectUri||uri.pathname!=='/api/web/google/callback')throw Error('invalid_web_google_callback');
 if(secret.length!==32||secret.toString('base64')!==encoded||encoded===env.AUTH_PREVIEW_RATE_SECRET_B64||encoded===env.AUTH_PREVIEW_MAIL_KEY_B64||(native&&(secret.equals(native.secret)||clientId===native.clientId||clientSecret===native.clientSecret)))throw Error('invalid_preview_web_google_isolation');
 return {clientId,clientSecret,redirectUri,secret,relay:false,web:true};
}
export function createGooglePreview(pool:Pool,limiter:Limiter,config:Config,purpose:'LOGIN'|'LINK_GOOGLE'|'LINK_EMAIL'|'UNLINK_EMAIL'='LOGIN'){
 const {clientId,clientSecret,secret,relay}=config;
 if(config.web?(relay||!['LOGIN','LINK_GOOGLE','LINK_EMAIL','UNLINK_EMAIL'].includes(purpose)):(purpose!=='LOGIN'&&!relay))throw Error('link_requires_relay');
 const redirectUri=purpose==='LOGIN'?config.redirectUri:config.web?new URL(purpose==='UNLINK_EMAIL'?'/api/web/security/unlink-email/callback':purpose==='LINK_EMAIL'?'/api/web/security/link-email/callback':'/api/web/security/link-google/callback',config.redirectUri).href:new URL(purpose==='UNLINK_EMAIL'?'/api/v1/auth/unlink/email/callback':purpose==='LINK_GOOGLE'?'/api/v1/auth/link/google/callback':'/api/v1/auth/link/email/callback',config.redirectUri).href;
 const previewProfileId=config.web?(purpose==='LOGIN'?'web-preview-login':purpose==='UNLINK_EMAIL'?'web-preview-unlink-email':purpose==='LINK_EMAIL'?'web-preview-link-email':'web-preview-link-google'):purpose==='UNLINK_EMAIL'?'native-preview-unlink-email':purpose==='LINK_EMAIL'?'native-preview-link-email':purpose==='LINK_GOOGLE'?'native-preview-link-google':relay?'native-preview-relay':'native-preview-login';
 const profileId=config.privateMode?previewProfileId.replace('-preview-','-private-'):previewProfileId;
 const attempts=createOidcAttemptService({pool,limiter,secret,profiles:[{id:profileId,provider:'GOOGLE',purpose,clientId,redirectUri,relay}]});
 const service=createGoogleOidcService({attempts,profileId,clientId,clientSecret,redirectUri,purpose,relay}) as {
  purpose:'LOGIN'|'LINK_GOOGLE'|'LINK_EMAIL'|'UNLINK_EMAIL';
  begin:(input:{clientBinding:string;clientIp:string})=>Promise<{authorizationUrl:string;expiresAt:string}>;
  complete:(input:unknown)=>Promise<unknown>;
 };
 return Object.freeze({...service,relay,capture:(input:{state:string;code?:string;cancelled:boolean;clientIp:string})=>attempts.capture({...input,profileId,purpose}) as Promise<{accepted:boolean}>});
}

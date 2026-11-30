import type {Pool} from 'pg';
const {createOidcAttemptService}=require('./auth-oidc-attempt.cjs');
const {createGoogleOidcService}=require('./auth-google-oidc.cjs');
type Limiter={check:(action:string,input:{clientIp:string;subject:string})=>Promise<{allowed:boolean}>};
type Config={clientId:string;clientSecret:string;redirectUri:string;secret:Buffer;relay:boolean};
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
export function createGooglePreview(pool:Pool,limiter:Limiter,config:Config){
 const {clientId,clientSecret,redirectUri,secret,relay}=config;
 const profileId=relay?'native-preview-relay':'native-preview-login';
 const attempts=createOidcAttemptService({pool,limiter,secret,profiles:[{id:profileId,provider:'GOOGLE',purpose:'LOGIN',clientId,redirectUri,relay}]});
 const service=createGoogleOidcService({attempts,profileId,clientId,clientSecret,redirectUri,purpose:'LOGIN',relay}) as {
  purpose:'LOGIN';
  begin:(input:{clientBinding:string;clientIp:string})=>Promise<{authorizationUrl:string;expiresAt:string}>;
  complete:(input:unknown)=>Promise<unknown>;
 };
 return Object.freeze({...service,relay,capture:(input:{state:string;code?:string;cancelled:boolean;clientIp:string})=>attempts.capture({...input,profileId,purpose:'LOGIN'}) as Promise<{accepted:boolean}>});
}

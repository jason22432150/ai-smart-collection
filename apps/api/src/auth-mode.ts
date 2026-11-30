import {createPrivateKey,createPublicKey} from 'node:crypto';
const {assertDemoMode}=require('./demo-policy.cjs') as {assertDemoMode:(env:NodeJS.ProcessEnv)=>void};
export const DEMO_OWNER='00000000-0000-4000-8000-000000000001';
export const PREVIEW_ISSUER='urn:smart-collection:acl-preview';
export const PREVIEW_AUDIENCE='smart-collection-api';
export const PREVIEW_KID='preview';
export type AuthMode={kind:'demo';token:string}|{kind:'jwt-preview';privateKey:string;publicKey:string};
export function readAuthMode(env:NodeJS.ProcessEnv):AuthMode {
 const mode=env.AUTH_MODE??'demo';
 if(mode==='demo'){
  assertDemoMode(env);
  const token=env.DEMO_BEARER_TOKEN;
  if(!token||token.length<20||token.startsWith('REPLACE_'))throw Error('invalid_demo_secret');
  if(env.AUTH_PREVIEW_PRIVATE_KEY_B64)throw Error('ambiguous_auth_configuration');
  return {kind:'demo',token};
 }
 // Integration-only, loopback listener. Production and development cannot
 // enable this partial authenticated API before deployment gates are complete.
 if(mode!=='jwt-preview'||env.NODE_ENV!=='test'||env.ALLOW_DEMO_AUTH!=='false'||env.DEMO_BEARER_TOKEN)throw Error('invalid_auth_mode');
 const encoded=env.AUTH_PREVIEW_PRIVATE_KEY_B64;
 if(!encoded||encoded.length>8192||!(/^[A-Za-z0-9+/]+={0,2}$/).test(encoded))throw Error('invalid_preview_key');
 try{
  const key=createPrivateKey(Buffer.from(encoded,'base64').toString('utf8'));
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error();
  return {kind:'jwt-preview',privateKey:key.export({format:'pem',type:'pkcs8'}).toString(),publicKey:createPublicKey(key).export({format:'pem',type:'spki'}).toString()};
 }catch{throw Error('invalid_preview_key');}
}

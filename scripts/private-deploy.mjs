#!/usr/bin/env node
// Fixed local private deployment. No upgrade, volume deletion or remote context.
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import preflightModule from './private-deployment-preflight.cjs';
const {preflightCompose}=preflightModule;
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const ENV=join(ROOT,'.env.private');
const PROJECT='ai-smart-collection-private';
const FILES=['compose.private.yaml','compose.private.gateway.yaml','compose.private.web.yaml'];
const fail=code=>{throw Error(code);};
const required=['NODE_ENV','AUTH_MODE','ALLOW_DEMO_AUTH','PRIVATE_API_ORIGIN','PRIVATE_WEB_ORIGIN','PRIVATE_POSTGRES_PASSWORD','PRIVATE_API_DB_PASSWORD','PRIVATE_REDIS_PASSWORD','AUTH_PRIVATE_KEY_B64','AUTH_PRIVATE_RATE_SECRET_B64','AUTH_PRIVATE_MAIL_KEY_B64','AUTH_PRIVATE_GOOGLE'];
const googleNames=['NATIVE','WEB'].flatMap(p=>['CLIENT_ID','CLIENT_SECRET','STATE_KEY_B64'].map(s=>'AUTH_PRIVATE_'+p+'_GOOGLE_'+s));
const allowed=new Set([...required,...googleNames,'AUTH_PRIVATE_EMAIL_DELIVERY','AUTH_PRIVATE_SMTP_HOST','AUTH_PRIVATE_SMTP_PORT','AUTH_PRIVATE_SMTP_MODE','AUTH_PRIVATE_SMTP_USER','AUTH_PRIVATE_SMTP_PASSWORD','AUTH_PRIVATE_SMTP_FROM','PRIVATE_GATEWAY_BIND','SNAPSHOT_MAINTENANCE_DB_PASSWORD','SOURCE_REVIEW_DB_PASSWORD','SOURCE_REVIEW_MODE','SOURCE_REVIEW_INTERVAL_SECONDS']);
// Only literal, unquoted values shared unambiguously by dotenv and Compose.
// No interpolation, escapes, duplicate keys, unknown variables or multiline.
export function parsePrivateEnv(source){
 if(typeof source!=='string'||source.length>65536)fail('invalid_env_file');
 const env=Object.create(null);
 for(const line of source.split(/\r?\n/)){
  if(/^\s*(?:#.*)?$/.test(line))continue;
  const m=/^([A-Z][A-Z0-9_]*)=([A-Za-z0-9_@.+:/=,!%~^-]*)$/.exec(line);
  if(!m||!allowed.has(m[1])||Object.hasOwn(env,m[1]))fail('invalid_env_line');
  env[m[1]]=m[2];
 }
 return env;
}
export function validateLaunchEnv(env){
 if(Object.keys(env).some(k=>!allowed.has(k)))fail('unexpected_private_variable');
 for(const k of required)if(!Object.hasOwn(env,k))fail('missing_private_variable');
 const bind=env.PRIVATE_GATEWAY_BIND??'127.0.0.1';
 if(!['127.0.0.1','0.0.0.0'].includes(bind))fail('invalid_gateway_bind');
 if(env.NODE_ENV!=='production'||env.AUTH_MODE!=='private'||env.ALLOW_DEMO_AUTH!=='false')fail('invalid_private_mode');
 const c=preflightCompose(env);
 const hosts=[new URL(c.apiOrigin).hostname,new URL(c.webOrigin).hostname];
 if(c.smtp)hosts.push(c.smtp.host,c.smtp.from.split('@')[1]);
 if(hosts.some(h=>/(^|\.)example\.(com|org|net)$/i.test(h)))fail('placeholder_origin');
 return {configurationValid:true,bind,emailDelivery:c.emailDelivery,googleConfigured:c.nativeGoogle!==null,apiOrigin:c.apiOrigin,webOrigin:c.webOrigin};
}
export function generateTemplate(emailDelivery='smtp'){
 if(!['smtp','manual'].includes(emailDelivery))fail('invalid_email_delivery');
 const b64=()=>randomBytes(32).toString('base64'),hex=()=>randomBytes(32).toString('hex');
 const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 return [
 '# Edit domains and, for smtp only, mail settings locally. Never commit or share this file.',
 'NODE_ENV=production','AUTH_MODE=private','ALLOW_DEMO_AUTH=false',
 'PRIVATE_API_ORIGIN=https://api.example.com','PRIVATE_WEB_ORIGIN=https://collection.example.com',
 'PRIVATE_GATEWAY_BIND=127.0.0.1',
 'PRIVATE_POSTGRES_PASSWORD='+hex(),'PRIVATE_API_DB_PASSWORD='+hex(),'PRIVATE_REDIS_PASSWORD='+hex(),
 'AUTH_PRIVATE_KEY_B64='+Buffer.from(privateKey).toString('base64'),
 'AUTH_PRIVATE_RATE_SECRET_B64='+b64(),'AUTH_PRIVATE_MAIL_KEY_B64='+b64(),
 'AUTH_PRIVATE_EMAIL_DELIVERY='+emailDelivery,
 ...(emailDelivery==='smtp'?[
 'AUTH_PRIVATE_SMTP_HOST=smtp.example.com','AUTH_PRIVATE_SMTP_PORT=587','AUTH_PRIVATE_SMTP_MODE=starttls',
 'AUTH_PRIVATE_SMTP_USER=REPLACE_SMTP_USER','AUTH_PRIVATE_SMTP_PASSWORD=REPLACE_SMTP_PASSWORD','AUTH_PRIVATE_SMTP_FROM=sender@example.com',
 ]:[]),
 'AUTH_PRIVATE_GOOGLE=false',
 '# SMTP mode only: enable both Google profiles together after registering callbacks.',
 ...googleNames.map(k=>'# '+k+'='+(k.endsWith('_STATE_KEY_B64')?b64():'REPLACE_VALUE')),''
 ].join('\n');
}
export async function initFile(path=ENV,emailDelivery='smtp'){
 await writeFile(path,generateTemplate(emailDelivery),{flag:'wx',mode:0o600});
 return {created:true,configurationComplete:false};
}
export async function readLaunchEnv(path=ENV){
 const s=await lstat(path);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||(s.mode&0o077)!==0||s.size>65536)fail('unsafe_private_env_file');
 return validateLaunchEnv(parsePrivateEnv(await readFile(path,'utf8')));
}
export function dockerEnvironment(parent,envFile=ENV){
 const env={};
 for(const k of ['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL'])if(parent[k]!==undefined)env[k]=parent[k];
 return {...env,PRIVATE_ENV_FILE:envFile};
}
export function composeArgs(action,envFile=ENV){
 const prefix=['--host','unix:///var/run/docker.sock','compose','--project-name',PROJECT,'--env-file',envFile,...FILES.flatMap(f=>['-f',join(ROOT,'infra',f)])];
 const suffix={check:['config','--quiet'],status:['ps'],start:['up','-d','--build','--wait','--wait-timeout','180'],stop:['stop','gateway','web','api']};
 if(!Object.hasOwn(suffix,action))fail('invalid_command');
 return [...prefix,...suffix[action]];
}
export function authorizeStart(summary,flag){
 if(summary.bind==='0.0.0.0'&&flag!=='--allow-public')fail('public_bind_requires_explicit_flag');
}
function runDocker(action,{quiet=false}={}){
 const p=spawnSync('docker',composeArgs(action),{env:dockerEnvironment(process.env),cwd:ROOT,stdio:quiet?'ignore':['ignore','inherit','ignore'],timeout:action==='start'?900000:60000});
 if(p.error||p.status!==0)fail('compose_operation_failed');
}
async function main(){
 const [action,flag,...extra]=process.argv.slice(2);
 if(extra.length||!['init','check','status','start','stop'].includes(action)||(flag!==undefined&&!(action==='start'&&flag==='--allow-public')&&!(action==='init'&&flag==='--manual')))fail('invalid_command');
 if(action==='init'){console.log(JSON.stringify(await initFile(ENV,flag==='--manual'?'manual':'smtp')));return;}
 const summary=await readLaunchEnv();
 if(action==='start'){authorizeStart(summary,flag);runDocker('check',{quiet:true});}
 runDocker(action,{quiet:action==='check'});
 console.log(JSON.stringify({...summary,action,liveReadinessVerified:false}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(e=>{console.error(e.code==='EEXIST'?'configuration_already_exists':/^[a-z_]+(?::[A-Z_a-z]+)?$/.test(e.message)?e.message:'private_deploy_failed');process.exitCode=1;});
}

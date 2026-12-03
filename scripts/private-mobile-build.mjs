#!/usr/bin/env node
// Local release preparation and production-JS verification, not signing or distribution.
import {nativeAuthConfiguration} from '../apps/mobile/src/auth-build-config.ts';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {lstat,mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..'),MOBILE=join(ROOT,'apps/mobile');
const require=createRequire(join(MOBILE,'package.json'));
export const PRIVATE_ID='com.jason22432150.aismartcollection';
const fail=code=>{throw Error(code);};
export function buildEnvironment(parent,origin,google){
 const c=nativeAuthConfiguration({mode:'private',privateOrigin:origin,google});
 if(c.kind!=='private')fail('invalid_private_mobile_configuration');
 const env={...parent};
 for(const k of Object.keys(env))if(k.startsWith('EXPO_PUBLIC_')||k==='EXPO_NO_CLIENT_ENV_VARS'||k==='NODE_ENV')delete env[k];
 return {...env,EXPO_NO_DOTENV:'1',EXPO_NO_TELEMETRY:'1',EXPO_PUBLIC_AUTH_MODE:'private',
  EXPO_PUBLIC_PRIVATE_API_ORIGIN:c.origin,EXPO_PUBLIC_PRIVATE_GOOGLE:String(c.google)};
}
export function assertPrivateConfig(config){
 if(config.ios?.bundleIdentifier!==PRIVATE_ID||config.android?.package!==PRIVATE_ID||config.scheme!=='aismartcollectionprivate')fail('private_identity_mismatch');
 if(!config.plugins?.some(p=>Array.isArray(p)&&p[0]==='expo-sharing'&&p[1]?.ios?.enabled===true&&p[1]?.android?.enabled===true))fail('share_plugin_missing');
}
export async function assertFreshNativeDirectory(path){
 try{await lstat(path);}catch(e){if(e.code==='ENOENT')return;throw e;}
 fail('native_directory_exists_use_fresh_checkout');
}
function expo(args,env,capture=false){
 const cli=join(dirname(require.resolve('expo/package.json')),'bin','cli');
 const p=spawnSync(process.execPath,[cli,...args],{cwd:MOBILE,env,encoding:'utf8',stdio:capture?['ignore','pipe','pipe']:'inherit',timeout:600000,maxBuffer:4*1024*1024});
 if(p.error||p.status!==0)fail('expo_operation_failed');
 return p.stdout;
}
async function verifyBundle(dir,platform,origin){
 const folder=join(dir,'_expo','static','js',platform);
 const names=(await readdir(folder)).filter(n=>n.endsWith('.js'));
 if(names.length===0)fail('missing_production_bundle');
 let found=false,privateMode=false;
 for(const name of names){
  const js=await readFile(join(folder,name),'utf8');
  if(js.includes(origin))found=true;
  if(js.includes('native-private-session-v1')&&js.includes('smart-collection-private-accounts.db'))privateMode=true;
 }
 if(!found||!privateMode)fail('private_bundle_markers_missing');
 return {platform,productionJsVerified:true};
}
async function main(){
 const [action,platform,origin,google,...extra]=process.argv.slice(2);
 if(extra.length||!['config','export-check','prepare'].includes(action)||!['android','ios'].includes(platform))fail('invalid_command');
 const env=buildEnvironment(process.env,origin,google);
 if(action==='prepare'&&platform==='ios'&&process.platform!=='darwin')fail('ios_requires_macos');
 // Check before generation; never clean or overwrite an existing native tree.
 if(action==='prepare')await assertFreshNativeDirectory(join(MOBILE,platform));
 const c=JSON.parse(expo(['config','--type','public','--json'],env,true));assertPrivateConfig(c);
 if(action==='config'){console.log(JSON.stringify({platform,identifier:PRIVATE_ID,origin,google:google==='true',configurationValid:true}));return;}
 if(action==='prepare'){
  expo(['prebuild','--platform',platform,'--non-interactive','--no-install'],env);
  console.log(JSON.stringify({platform,identifier:PRIVATE_ID,prepared:true,signed:false}));return;
 }
 const temp=await mkdtemp(join(tmpdir(),'collection-private-bundle-'));
 try{
  // JS output is for inspection only; real native builds still use Hermes.
  expo(['export','--platform',platform,'--no-bytecode','--output-dir',temp,'--max-workers','2'],env);
  console.log(JSON.stringify(await verifyBundle(temp,platform,origin)));
 }finally{await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 main().catch(e=>{console.error(/^[a-z_]+$/.test(e.message)?e.message:'private_mobile_build_failed');process.exitCode=1;});
}

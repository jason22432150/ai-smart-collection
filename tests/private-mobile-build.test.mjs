import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,mkdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildEnvironment,assertPrivateConfig,assertFreshNativeDirectory,PRIVATE_ID} from '../scripts/private-mobile-build.mjs';
const require=createRequire(import.meta.url),dynamic=require('../apps/mobile/app.config.js'),base=require('../apps/mobile/app.json').expo;
const origin='https://api.collection-ci.example.net.au';
test('private build replaces inherited public settings and disables dotenv',()=>{
 const result=buildEnvironment({PATH:'/usr/bin',EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN:'https://preview.example.com',EXPO_PUBLIC_UNEXPECTED:'secret-fixture',EXPO_NO_CLIENT_ENV_VARS:'1',EXPO_NO_DOTENV:'0',NODE_ENV:'development'},origin,'false');
 assert.deepEqual(result,{PATH:'/usr/bin',EXPO_NO_DOTENV:'1',EXPO_NO_TELEMETRY:'1',EXPO_PUBLIC_AUTH_MODE:'private',EXPO_PUBLIC_PRIVATE_API_ORIGIN:origin,EXPO_PUBLIC_PRIVATE_GOOGLE:'false'});
 for(const [url,google] of [[undefined,'false'],[origin,undefined],['http://api.collection.net.au','false'],['https://api.example.com','true'],[origin,'yes']])assert.throws(()=>buildEnvironment({},url,google),/invalid_private_mobile_configuration/);
});
test('private native identity differs from QA and preserves share configuration',()=>{
 const previous=process.env.EXPO_PUBLIC_AUTH_MODE;
 try{
  delete process.env.EXPO_PUBLIC_AUTH_MODE;
  assert.deepEqual(dynamic({config:base}),base);
  assert.throws(()=>assertPrivateConfig(base),/private_identity_mismatch/);
  process.env.EXPO_PUBLIC_AUTH_MODE='private';
  const config=dynamic({config:base});
  assertPrivateConfig(config);
  assert.equal(config.android.package,PRIVATE_ID);
  assert.notEqual(config.android.package,base.android.package);
  assert.notEqual(config.ios.bundleIdentifier,base.ios.bundleIdentifier);
  assert.deepEqual(config.plugins,base.plugins);
  assert.throws(()=>assertPrivateConfig({...config,plugins:[]}),/share_plugin_missing/);
 }finally{if(previous===undefined)delete process.env.EXPO_PUBLIC_AUTH_MODE;else process.env.EXPO_PUBLIC_AUTH_MODE=previous;}
});
test('prepare refuses existing native directory or symlink',async t=>{
 const root=await mkdtemp(join(tmpdir(),'collection-mobile-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const path=join(root,'android');await assertFreshNativeDirectory(path);
 await mkdir(path);await assert.rejects(assertFreshNativeDirectory(path),/native_directory_exists/);
 const link=join(root,'ios');await symlink(join(root,'missing'),link);
 await assert.rejects(assertFreshNativeDirectory(link),/native_directory_exists/);
});

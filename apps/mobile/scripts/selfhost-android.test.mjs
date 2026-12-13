import {test} from 'node:test';
import assert from 'node:assert/strict';
import {options, verifyArtifact} from './selfhost-android.mjs';

const origin='https://api.collection-ci.example.net.au';
const header="package: name='com.jason22432150.aismartcollection' versionCode='17'";
const markers=[origin,'native-private-session-v1','smart-collection-private-accounts.db'];
const config=options([origin,'17'], {EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN:'stale',NODE_ENV:'development'});
test('Android build uses one explicit private endpoint, email by default',()=>{
  assert.equal(config.env.EXPO_PUBLIC_PRIVATE_API_ORIGIN,origin);
  assert.equal(config.env.EXPO_PUBLIC_AUTH_MODE,'private');
  assert.equal(config.env.EXPO_PUBLIC_PRIVATE_GOOGLE,'false');
  assert.equal(config.env.EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN,undefined);
  assert.equal(config.env.EXPO_NO_DOTENV,'1');
  assert.equal(config.env.NODE_ENV,'production');
  assert.equal(options([origin,'18','true'],{}).env.EXPO_PUBLIC_PRIVATE_GOOGLE,'true');
});
test('reject non-HTTPS, URL paths, ambiguous flags and malformed Android versions',()=>{
  for(const args of [['http://10.0.2.2','17'],[origin+'/api','17'],[origin,'17','on'],
    [origin],[origin,'0'],[origin,'-1'],[origin,'2100000001'],[origin,'1; bad']])
    assert.throws(()=>options(args,{}));
});
test('verify actual packaged bundle, version, identity and non-debuggable build',()=>{
  const bundle=Buffer.from(markers.join('\0'));
  verifyArtifact(header,bundle,config);
  for(const bad of [header.replace('17','16'),header.replace('jason22432150','example'),header+'\napplication-debuggable'])
    assert.throws(()=>verifyArtifact(bad,bundle,config));
  for(const marker of markers)
    assert.throws(()=>verifyArtifact(header,Buffer.from(markers.filter(v=>v!==marker).join('\0')),config));
});

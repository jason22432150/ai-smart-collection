const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assertDemoMode}=require('../apps/api/src/demo-policy.cjs');
test('single-owner demo API is OFF by default',()=>{
 for(const NODE_ENV of [undefined,'development','test','production']){
  assert.throws(()=>assertDemoMode({NODE_ENV}),/disabled/);
 }
});
test('production and unspecified NODE_ENV cannot opt into demo',()=>{
 for(const NODE_ENV of [undefined,'production','staging','Development']){
  assert.throws(()=>assertDemoMode({NODE_ENV,ALLOW_DEMO_AUTH:'true'}),/forbidden/);
 }
});
test('development/test require exact opt-in value',()=>{
 for(const NODE_ENV of ['development','test']){
  for(const flag of ['TRUE','1','false','']){
   assert.throws(()=>assertDemoMode({NODE_ENV,ALLOW_DEMO_AUTH:flag}),/disabled/);
  }
  assert.doesNotThrow(()=>assertDemoMode({NODE_ENV,ALLOW_DEMO_AUTH:'true'}));
 }
});

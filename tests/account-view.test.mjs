import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sameAccountSession,createCollectionReadGate,bookmarkStatus,canAdoptSession} from '../apps/mobile/src/account-view.ts';
test('view identity compares owner AND session, never a same-owner re-login',()=>{
 const a={userId:'a',sessionId:'s1'};
 assert.equal(sameAccountSession(a,{...a}),true);
 assert.equal(sameAccountSession(a,{userId:'b',sessionId:'s1'}),false);
 assert.equal(sameAccountSession(a,{userId:'a',sessionId:'s2'}),false);
 assert.equal(sameAccountSession(a,null),false);
});
test('late SQLite read cannot populate a switched, logged-out or superseded view',()=>{
 const gate=createCollectionReadGate(),a={userId:'a',sessionId:'s1'},b={userId:'b',sessionId:'s2'};
 const first=gate.begin();
 assert.equal(gate.accepts(first,a,a),true);
 assert.equal(gate.accepts(first,a,b),false);
 assert.equal(gate.accepts(first,a,null),false);
 const second=gate.begin();assert.equal(gate.accepts(first,a,a),false);
 assert.equal(gate.accepts(second,a,a),true);
 gate.cancel();assert.equal(gate.accepts(second,a,a),false);
});
test('queued statuses never claim remote success and expose no raw errors',()=>{
 for(const errorMessage of [null,'NETWORK','UNAUTHORIZED','CONFLICT','UNAVAILABLE','private diagnostic']){
  const label=bookmarkStatus({state:'QUEUED',errorMessage});
  assert.match(label,/待同步/);assert.doesNotMatch(label,/已同步|private diagnostic/);
 }
 assert.equal(bookmarkStatus({state:'SYNCED',errorMessage:null}),'已同步至伺服器');
});

test('stale error callback is invalidated on blur or superseding read',()=>{
 const g=createCollectionReadGate(),a=g.begin();g.cancel();const b=g.begin();
 assert.equal(g.current(a),false);assert.equal(g.current(b),true);
});
test('only current displayed session can adopt its own confirmed successor',()=>{
 const a={userId:'a',sessionId:'1'},next={userId:'a',sessionId:'2'},b={userId:'b',sessionId:'3'};
 assert.equal(canAdoptSession(a,a,next,next),true);
 assert.equal(canAdoptSession(a,b,next,next),false);
 assert.equal(canAdoptSession(a,next,next,next),false);
 assert.equal(canAdoptSession(a,a,b,b),false);
 assert.equal(canAdoptSession(a,a,next,null),false);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareShare,reviewShare,shareReviewMatches,saveReviewedShare} from '../apps/mobile/src/account-share.ts';
const session={userId:'a',sessionId:'s1',profile:{userId:'a',username:'A',email:null,providers:['GOOGLE']},accessExpiresAt:'2026-01-01T00:00:00Z'};
const payload=prepareShare([{shareType:'text',value:'https://example.org/a https://example.org/a?utm_source=x'},{shareType:'image',value:'https://example.org/private'}]);
test('share review requires supported URL payload and confirmed account',()=>{
 assert.deepEqual(payload.urls,['https://example.org/a']);assert.equal(payload.supported,true);
 assert.equal(reviewShare(payload,null),null);
 assert.equal(reviewShare(prepareShare([]),session),null);
 assert.equal(reviewShare(prepareShare(Array.from({length:21},(_,i)=>({shareType:'url',value:'https://example.org/'+i}))),session),null);
 assert.ok(reviewShare(payload,session));
});
test('share review rejects changed payload, signed-out or different session, including same owner',async()=>{
 const review=reviewShare(payload,session);let calls=0;const save=async()=>{calls++;};
 for(const [key,current] of [[payload.payloadKey,null],[payload.payloadKey,{...session,userId:'b'}],[payload.payloadKey,{...session,sessionId:'s2'}],['changed',session]]){
  assert.equal(shareReviewMatches(review,key,current),false);
  await assert.rejects(saveReviewedShare(review,key,current,save),/stale_share_review/);
 }
 assert.equal(calls,0);
 await saveReviewedShare(review,payload.payloadKey,session,async(expected,urls)=>{assert.equal(expected,session);assert.deepEqual(urls,['https://example.org/a']);calls++;});
 assert.equal(calls,1);
});
test('failed save propagates without pretending success or replaying',async()=>{
 const review=reviewShare(payload,session);let calls=0;
 await assert.rejects(saveReviewedShare(review,payload.payloadKey,session,async()=>{calls++;throw Error('SQLITE_FULL');}),/SQLITE_FULL/);
 assert.equal(calls,1);
});

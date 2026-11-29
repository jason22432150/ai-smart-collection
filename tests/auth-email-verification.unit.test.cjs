const {test}=require('node:test');
const assert=require('node:assert/strict');
const {
  InvalidEmailVerificationError,hashEmailToken,
  issueEmailVerificationToken,consumeEmailVerificationToken,
}=require('../apps/api/src/auth-email-verification.cjs');

test('email verification token format and hash-only storage helper',()=>{
  const token='A'.repeat(43);
  assert.match(hashEmailToken(token),/^[0-9a-f]{64}$/);
  assert.equal(hashEmailToken(token),hashEmailToken(token));
  assert.notEqual(hashEmailToken(token),token);
});
test('invalid opaque tokens are rejected before database access',async()=>{
  for(const token of [null,undefined,'','abc','a'.repeat(42),'a'.repeat(44),'x'.repeat(42)+'=']){
    assert.throws(()=>hashEmailToken(token),InvalidEmailVerificationError);
  }
  const fakePool={connect(){throw Error('database should not be accessed')}};
  await assert.rejects(consumeEmailVerificationToken(fakePool,'bad'),InvalidEmailVerificationError);
});
test('issuing requires authenticated user UUID and bounded expiration',async()=>{
  const fakePool={query(){throw Error('database should not be accessed')}};
  await assert.rejects(issueEmailVerificationToken(fakePool,'not-a-user'),InvalidEmailVerificationError);
  const uuid='00000000-0000-4000-8000-000000000001';
  for(const ttlMs of [0,Infinity,999,60*60*1000+1,'15000']){
    await assert.rejects(issueEmailVerificationToken(fakePool,uuid,{ttlMs}),/email_token_ttl_out_of_range/);
  }
});

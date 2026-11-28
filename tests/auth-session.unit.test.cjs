const {test}=require('node:test');
const assert=require('node:assert/strict');
const {
  InvalidRefreshSessionError,hashRefreshToken,
  issueRefreshSession,rotateRefreshSession,revokeRefreshFamily,
}=require('../apps/api/src/auth-session.cjs');

test('reject malformed or low-entropy refresh strings before database access',()=>{
  for(const token of [null,undefined,'','abc','123'.repeat(15),'a'.repeat(200),'x'.repeat(42)+'=']){
    assert.throws(()=>hashRefreshToken(token),InvalidRefreshSessionError);
  }
});
test('refresh hash is deterministic 64 lowercase hexadecimal and not plaintext',()=>{
  const secret='A'.repeat(43);
  assert.match(hashRefreshToken(secret),/^[0-9a-f]{64}$/);
  assert.equal(hashRefreshToken(secret),hashRefreshToken(secret));
  assert.notEqual(hashRefreshToken(secret),secret);
});
test('issuance rejects invalid identity / TTL / device label without querying DB',async()=>{
  const pool={query(){throw new Error('unexpected database access')}};
  await assert.rejects(issueRefreshSession(pool,'not-a-uuid'),InvalidRefreshSessionError);
  const id='00000000-0000-4000-8000-000000000001';
  await assert.rejects(issueRefreshSession(pool,id,{ttlMs:0}),/session_ttl_out_of_range/);
  await assert.rejects(issueRefreshSession(pool,id,{ttlMs:31*24*60*60*1000}),/session_ttl_out_of_range/);
  await assert.rejects(issueRefreshSession(pool,id,{deviceLabel:'x'.repeat(121)}),/invalid_session_device_label/);
});
test('unknown refresh tokens do not open a DB transaction',async()=>{
  const pool={connect(){throw new Error('unexpected database access')}};
  await assert.rejects(rotateRefreshSession(pool,'not-a-refresh-token'),InvalidRefreshSessionError);
  await assert.rejects(revokeRefreshFamily(pool,'not-a-refresh-token'),InvalidRefreshSessionError);
});

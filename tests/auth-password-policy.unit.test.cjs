'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validPassword,acceptableNewPassword}=require('../apps/api/src/auth-password-policy.cjs');
const list=require('../apps/api/src/auth-password-blocklist.cjs');
test('source list is present, bounded and rejects eligible source entries',()=>{
  assert.ok(list.length>=300&&list.length<=1000);
  for(const password of list)if(validPassword(password))assert.equal(acceptableNewPassword(password),false);
});
test('common long passwords, decoration, repetition and sequences are rejected',()=>{
  for(const password of ['correct horse battery staple','PASSWORD123456789','  Password123456789  ','ＰＡＳＳＷＯＲＤ１２３４５６７８９','a'.repeat(15),'ab'.repeat(8),'短'.repeat(15),'12345678901234567890','abcdefghijklmnop','qwertyuiopasdfghjkl',' '.repeat(15),'Password-20261231','123456789admin123456789']){
    assert.equal(validPassword(password),true);
    assert.equal(acceptableNewPassword(password),false);
  }
});
test('account-specific whole password checks do not reject unrelated passphrases',()=>{
  const context={username:'orchardtraveler',email:'mailboxholder@example.test'};
  for(const password of ['orchardtraveler2026','mailboxholder2026','mailboxholder@example.test'])assert.equal(acceptableNewPassword(password,context),false);
  for(const password of ['orchardtraveler chose seven violet moons','星光穿過樹林落在安靜的湖面之上','  Violet comet orchard 47  ','a-strong_password is not a single word 39'])assert.equal(acceptableNewPassword(password,context),true);
  assert.equal(validPassword('correct horse battery staple'),true,'legacy login format policy unchanged');
});

test('account identifiers ending in digits remain protected',()=>{
  const context={username:'orchardtraveler42',email:'mailboxholder42@example.test'};
  for(const value of ['orchardtraveler422026','2026orchardtraveler42','mailboxholder422026'])assert.equal(acceptableNewPassword(value,context),false);
});

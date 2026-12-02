'use strict';
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {readAuthMode,PRIVATE_ISSUER,PRIVATE_AUDIENCE,PRIVATE_KID,PREVIEW_ISSUER,PREVIEW_AUDIENCE,PREVIEW_KID}=require('./apps/api/dist/auth-mode.js');
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
const postgres=randomBytes(32).toString('hex'),redis=randomBytes(32).toString('hex'),b64=()=>randomBytes(32).toString('base64');
const env={NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_API_ORIGIN:'https://api.example.com',PRIVATE_WEB_ORIGIN:'https://collection.example.com',PRIVATE_POSTGRES_PASSWORD:postgres,PRIVATE_REDIS_PASSWORD:redis,DATABASE_URL:'postgres://smart_collection:'+postgres+'@postgres:5432/smart_collection',AUTH_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PRIVATE_RATE_SECRET_B64:b64(),AUTH_PRIVATE_MAIL_KEY_B64:b64(),AUTH_PRIVATE_SMTP_HOST:'smtp.example.com',AUTH_PRIVATE_SMTP_PORT:'587',AUTH_PRIVATE_SMTP_MODE:'starttls',AUTH_PRIVATE_SMTP_USER:'fixture',AUTH_PRIVATE_SMTP_PASSWORD:'fixture-only-mail-password',AUTH_PRIVATE_SMTP_FROM:'fixture@example.com',AUTH_PRIVATE_GOOGLE:'false'};
const mode=readAuthMode(env);
assert.equal(mode.kind,'private');assert.equal(mode.http,true);assert.equal(mode.redisUrl,'redis://collection:'+redis+'@redis:6379');assert.equal(mode.config.nativeGoogle,null);assert.equal(mode.config.smtp.mode,'starttls');
assert.notEqual(PRIVATE_ISSUER,PREVIEW_ISSUER);assert.notEqual(PRIVATE_AUDIENCE,PREVIEW_AUDIENCE);assert.notEqual(PRIVATE_KID,PREVIEW_KID);
for(const patch of [{NODE_ENV:'test'},{AUTH_MODE:'jwt-preview'},{AUTH_MODE:'demo'},{ALLOW_DEMO_AUTH:'true'},{DEMO_BEARER_TOKEN:''},{AUTH_PREVIEW_HTTP:'false'},{DATABASE_URL:'postgres://other:secret@postgres:5432/smart_collection'},{DATABASE_URL:''},{PRIVATE_REDIS_PASSWORD:postgres},{AUTH_PRIVATE_SMTP_PASSWORD:''}])assert.throws(()=>readAuthMode({...env,...patch}));
const invalid=spawnSync(process.execPath,['apps/api/dist/main.js'],{env:{...env,DATABASE_URL:''},encoding:'utf8',timeout:10000});
assert.equal(invalid.status,1);assert.match(invalid.stderr,/api_startup_failed/);assert.ok(!invalid.stderr.includes(postgres));
const isolated=spawnSync(process.execPath,['apps/api/dist/main.js'],{env:{...env,PORT:'3198'},encoding:'utf8',timeout:15000});
// CI Redis has no "collection" account; private mode must not fall back to
// anonymous/default Redis or start an unauthenticated listener.
assert.equal(isolated.status,1);assert.ok(!isolated.error);assert.ok(!isolated.stderr.includes(redis));
console.log('AUTH-08b PASS: private mode validation and fail-closed startup, independent JWT namespace, authenticated Redis required.');

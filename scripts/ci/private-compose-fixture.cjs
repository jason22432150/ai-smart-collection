'use strict';
// Disposable Compose fixture, no network SMTP or OAuth.
const {randomBytes,generateKeyPairSync}=require('node:crypto');
const hex=()=>randomBytes(32).toString('hex'),b64=()=>randomBytes(32).toString('base64');
const key=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'}});
const env={NODE_ENV:'production',AUTH_MODE:'private',ALLOW_DEMO_AUTH:'false',PRIVATE_API_ORIGIN:'https://api.example.com',PRIVATE_WEB_ORIGIN:'https://collection.example.com',PRIVATE_POSTGRES_PASSWORD:hex(),PRIVATE_API_DB_PASSWORD:hex(),PRIVATE_REDIS_PASSWORD:hex(),AUTH_PRIVATE_KEY_B64:Buffer.from(key.privateKey).toString('base64'),AUTH_PRIVATE_RATE_SECRET_B64:b64(),AUTH_PRIVATE_MAIL_KEY_B64:b64(),AUTH_PRIVATE_SMTP_HOST:'smtp.example.com',AUTH_PRIVATE_SMTP_PORT:'587',AUTH_PRIVATE_SMTP_MODE:'starttls',AUTH_PRIVATE_SMTP_USER:'ci-fixture',AUTH_PRIVATE_SMTP_PASSWORD:'fixture-only-mail-password',AUTH_PRIVATE_SMTP_FROM:'fixture@example.com',AUTH_PRIVATE_GOOGLE:'false'};
process.stdout.write(Object.entries(env).map(([k,v])=>k+'='+v).join('\n')+'\n');

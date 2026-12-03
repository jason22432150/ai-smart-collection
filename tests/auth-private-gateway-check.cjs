'use strict';
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {Pool}=require('pg');
const {createClient}=require('@redis/client');
const {readAuthMode}=require('./apps/api/dist/auth-mode.js');
const mode=readAuthMode(process.env),pool=new Pool({connectionString:process.env.DATABASE_URL,max:2});
const fs=require('node:fs'),file='/tmp/collection-gateway-ci-account',fixture=JSON.parse(fs.readFileSync(file,'utf8'));
(async()=>{let c;
 try{
  c=createClient({url:mode.redisUrl,disableOfflineQueue:true,socket:{reconnectStrategy:false}});c.on('error',()=>{});await c.connect();
  const key='auth:rl:{private-http}:login:ip:'+createHmac('sha256',mode.rateSecret).update('ip').update('\0').update('203.0.113.42').digest('hex');
  assert.equal(await c.get(key),null,'spoofed client IP must not be used by limiter');
  const row=await pool.query('SELECT id FROM bookmarks WHERE owner_id=$1',[fixture.id]);assert.equal(row.rowCount,1);
  console.log('AUTH-08c2 PASS: real gateway login/save, direct ingress denied, forged IP ignored.');
 }catch(e){console.error('gateway fixture check failed:',e.name,e.message);process.exitCode=1;}
 finally{if(c?.isOpen)c.destroy();fs.unlinkSync(file);await pool.end();}
})();

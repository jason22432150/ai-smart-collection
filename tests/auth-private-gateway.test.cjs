'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect,gatewayMiddleware,requestClientIp}=require('../apps/api/src/auth-private-gateway.cjs');
function req(peer,rawHeaders=[],path='/api/v1/auth/login',method='POST'){return {socket:{remoteAddress:peer},rawHeaders,path,method};}
const header=['X-Collection-Client-IP','203.0.113.42'];
test('only exact gateway socket may forward a single valid address',()=>{
 assert.deepEqual(inspect(req('172.30.239.2',header)),{clientIp:'203.0.113.42'});
 assert.deepEqual(inspect(req('::ffff:172.30.239.2',header)),{clientIp:'203.0.113.42'});
 for(const peer of ['172.30.239.3','172.30.239.1','10.0.0.2','127.0.0.1','::1'])assert.equal(inspect(req(peer,header)),null);
 for(const raw of [[],[...header,...header],['X-Collection-Client-IP','203.0.113.42, 192.0.2.1'],['X-Collection-Client-IP','fe80::1%eth0'],['X-Forwarded-For','203.0.113.42']])assert.equal(inspect(req('172.30.239.2',raw)),null);
 assert.deepEqual(inspect(req('127.0.0.1')),{clientIp:'127.0.0.1'});
});
test('native public routes exact method and path; private Web and health not exposed',()=>{
 for(const [path,method] of [['/health','GET'],['/api/v1/auth/web/google/begin','POST'],['/api/v1/auth/login/','POST'],['/api/v1/auth/LOGIN','POST'],['/api/v1/auth/%6cogin','POST'],['/api/v1/auth/login','GET'],['/api/v1/future','GET']])assert.deepEqual(inspect(req('172.30.239.2',header,path,method)),{notFound:true});
 assert.deepEqual(inspect(req('172.30.239.2',header,'/api/v1/auth/google/callback','GET')),{clientIp:'203.0.113.42'});
});
test('controller uses only middleware-validated identity; default ignores spoofed headers',()=>{
 const r=req('172.30.239.2',header);assert.equal(requestClientIp(r),'172.30.239.2');
 gatewayMiddleware(r,{},()=>{});assert.equal(requestClientIp(r),'203.0.113.42');
 const denied=req('172.30.239.3',header);
 let status,body;gatewayMiddleware(denied,{setHeader(){},status(v){status=v;return this;},json(v){body=v;}},()=>assert.fail());
 assert.equal(status,403);assert.deepEqual(body,{error:'request_rejected'});assert.equal(requestClientIp(denied),'172.30.239.3');
});

test('explicit private Web peer has separate exact routes and validated client IP',()=>{
 const p='/api/v1/auth/web/google/begin',options={webEnabled:true};
 assert.equal(inspect(req('172.30.239.4',header,p)),null);
 assert.deepEqual(inspect(req('172.30.239.4',header,p),options),{clientIp:'203.0.113.42'});
 assert.deepEqual(inspect(req('172.30.239.2',header,p),options),{notFound:true});
 assert.deepEqual(inspect(req('172.30.239.4',header,'/api/v1/auth/google/begin'),options),{notFound:true});
 assert.deepEqual(inspect(req('172.30.239.4',header,'/health','GET'),options),{notFound:true});
 assert.equal(inspect(req('172.30.239.4',[],p),options),null);
 assert.equal(inspect(req('172.30.239.5',header,p),options),null);
});

test('source routes use exact native and trusted BFF gateway paths',()=>{
 for(const [method,path] of [['POST','/api/v1/source/tasks'],['GET','/api/v1/source/task'],['GET','/api/v1/source/snapshots'],['GET','/api/v1/source/snapshot'],['GET','/api/v1/source/analyses']]){
  assert.deepEqual(inspect(req('172.30.239.2',header,path,method)),{clientIp:'203.0.113.42'});
  assert.deepEqual(inspect(req('172.30.239.4',header,path,method),{webEnabled:true}),{clientIp:'203.0.113.42'});
  assert.deepEqual(inspect(req('172.30.239.2',header,path+'/',method)),{notFound:true});
 }
});

test('AI job routes are exact native bearer paths, not exposed to Web yet',()=>{
 for(const [method,path] of [['POST','/api/v1/source/analysis-jobs'],['GET','/api/v1/source/analysis-job']]){
  assert.deepEqual(inspect(req('172.30.239.2',header,path,method)),{clientIp:'203.0.113.42'});
  assert.deepEqual(inspect(req('172.30.239.4',header,path,method),{webEnabled:true}),{notFound:true});
  assert.deepEqual(inspect(req('172.30.239.2',header,path+'/',method)),{notFound:true});
 }
});

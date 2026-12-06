'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {inspect}=require('../infra/gpu/source-ai-host-preflight.cjs');
const config={address:'192.168.10.10',tlsPort:'18443',upstreamPort:'8080'};
function fixture(){
 return {platform:'linux',exists:()=>false,interfaces:()=>({eth0:[{family:'IPv4',internal:false,address:config.address}]}),command:(file,args)=>{
  if(file.endsWith('/node'))return {status:0,stdout:'v22.1.0\n'};
  if(file.endsWith('/getent'))return {status:2,stdout:''};
  if(file.endsWith('/systemctl'))return {status:0,stdout:args.includes('--property=Version')?'255\n':'not-found\n'};
  if(file.endsWith('/ss'))return {status:0,stdout:'LISTEN 0 128 127.0.0.1:8080 0.0.0.0:*\n'};
  throw Error();
 }};
}
test('read-only host preflight reports ready only when all checks pass',()=>{
 const r=inspect(config,fixture());assert.equal(r.ready,true);assert.equal(r.installed,false);assert.equal(r.activated,false);assert.equal(r.firewallVerified,false);
 assert.throws(()=>inspect({...config,address:'8.8.8.8'},fixture()));
 assert.throws(()=>inspect({...config,tlsPort:'8080'},fixture()));
});
test('conflicts and unavailable inspection fail closed',()=>{
 const base=fixture();
 const cases=[
  [{platform:'darwin'},'linux','blocked'],
  [{exists:()=>true},'destinations_available','blocked'],
  [{interfaces:()=>({})},'bind_address_present','blocked'],
  [{command:(f,a)=>f.endsWith('/getent')?{status:0,stdout:'existing'}:base.command(f,a)},'user_available','blocked'],
  [{command:(f,a)=>f.endsWith('/systemctl')&&a.at(-1)==='source-ai-gpu-firewall-restore.service'?{status:0,stdout:'loaded\n'}:base.command(f,a)},'unit_available','blocked'],
  [{command:(f,a)=>f.endsWith('/ss')?{status:0,stdout:'LISTEN 0 128 0.0.0.0:8080 0.0.0.0:*\n'}:base.command(f,a)},'upstream_loopback_only','blocked'],
  [{command:(f,a)=>f.endsWith('/ss')?{status:0,stdout:'LISTEN 0 128 [::]:18443 [::]:*\nLISTEN 0 128 127.0.0.1:8080 0.0.0.0:*\n'}:base.command(f,a)},'tls_port_available','blocked'],
  [{command:(f,a)=>f.endsWith('/ss')?{status:0,stdout:'unrecognized'}:base.command(f,a)},'tls_port_available','unknown'],
  [{command:()=>{throw Error();}},'systemd','unknown']
 ];
 for(const [patch,key,status] of cases){const r=inspect(config,{...base,...patch});assert.equal(r.ready,false);assert.equal(r.checks[key],status);}
});

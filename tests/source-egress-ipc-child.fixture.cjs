'use strict';
// Synthetic transport only: this child cannot perform real HTTPS.
const {egressSession}=require('../apps/api/src/source-egress-ipc.cjs');
const {createPublicWebTransport}=require('../apps/api/src/source-https.cjs');
const {EventEmitter}=require('node:events');
const {Readable}=require('node:stream');
if(Object.keys(process.env).some(k=>/^(AUTH_PRIVATE_|DATABASE_URL$|PGPASSWORD$|SOURCE_.*DB_PASSWORD)/.test(k)))process.exit(1);
const transport=createPublicWebTransport({
 resolveHost:async()=>[{address:'93.184.216.34',family:4}],
 send(url,_options,callback){
  const req=new EventEmitter();req.destroy=()=>{};
  req.end=()=>queueMicrotask(()=>{
   const res=Readable.from([Buffer.from('synthetic private content')]);
   res.statusCode=url.pathname==='/start'?302:200;
   res.headers=res.statusCode===302?{location:'/next'}:{'content-type':'text/plain'};
   res.socket={remoteAddress:'93.184.216.34'};res.complete=true;
   callback(res);
  });
  return req;
 }
});
egressSession({input:process.stdin,output:process.stdout,transport}).then(()=>{process.exitCode=0;},()=>{process.exitCode=1;});

'use strict';
const {createSourceFetchLease}=require('./source-fetch-lease.cjs');
const {brokerSession}=require('./source-egress-ipc.cjs');
const receipt=outcome=>Object.freeze({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function createEgressBroker({pool}={}){
 const leases=createSourceFetchLease({pool});
 let active=false;
 async function run({input,output,signal=null}={}){
  if(active||typeof input?.destroy!=='function'||typeof output?.destroy!=='function'||(signal!==null&&!(signal instanceof AbortSignal)))return receipt('REJECTED');
  active=true;
  let lease,outcome='REJECTED';
  try{
   if(signal?.aborted)return receipt('REJECTED');
   lease=await leases.claim();
   if(!lease)return receipt('IDLE');
   const r=await brokerSession({input,output,lease,leases,signal});
   if(r.outcome==='VALIDATED')outcome='VALIDATED';
  }catch{outcome='REJECTED';}
  finally{
   // A validated session has already ended its output gracefully, so the
   // final ACK must not be discarded by destroying that pipe here.
   if(outcome!=='VALIDATED'){input.destroy();output.destroy();}
   if(lease){
    try{if(!await leases.cancel(lease))outcome='REJECTED';}catch{outcome='REJECTED';}
    if(signal?.aborted||Date.parse(lease.leaseUntil)<=Date.now())outcome='REJECTED';
   }
   active=false;
  }
  return receipt(outcome);
 }
 return Object.freeze({run});
}
module.exports={createEgressBroker};

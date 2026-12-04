'use strict';
const {createSourceFetchLease}=require('./source-fetch-lease.cjs');
const {brokerSession}=require('./source-egress-ipc.cjs');
const receipt=outcome=>Object.freeze({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function createEgressBroker({pool,recordOutcomes=false,snapshotMode=false}={}){
 if(typeof recordOutcomes!=='boolean'||typeof snapshotMode!=='boolean')throw TypeError('invalid_egress_outcome_mode');
 const leases=createSourceFetchLease({pool});
 let active=false;
 async function run({input,output,signal=null}={}){
  if(active||typeof input?.destroy!=='function'||typeof output?.destroy!=='function'||(signal!==null&&!(signal instanceof AbortSignal)))return receipt('REJECTED');
  active=true;
  let lease,outcome='REJECTED',recorded=false;
  try{
   if(signal?.aborted)return receipt('REJECTED');
   lease=await leases.claim();
   if(!lease)return receipt('IDLE');
   const recordOutcome=recordOutcomes?async(target,code)=>{
    if(signal?.aborted)return null;
    const status=await leases.finish(lease,target,code);
    recorded=status!==null;
    return status;
   }:null;
   const storeSnapshot=snapshotMode?async fetched=>{
    if(signal?.aborted)return false;
    const stored=await leases.storeSnapshot(lease,fetched);
    recorded=stored!==null;
    return recorded;
   }:null;
   const r=await brokerSession({input,output,lease,leases,signal,recordOutcome,storeSnapshot});
   if(['VALIDATED','RETRY_WAIT','FAILED','CAPTURED'].includes(r.outcome))outcome=r.outcome;
  }catch{outcome='REJECTED';}
  finally{
   // A validated session has already ended its output gracefully, so the
   // final ACK must not be discarded by destroying that pipe here.
   if(!['VALIDATED','RETRY_WAIT','FAILED','CAPTURED'].includes(outcome)){input.destroy();output.destroy();}
   if(lease&&!recorded){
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

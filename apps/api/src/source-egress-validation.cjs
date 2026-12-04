'use strict';
// Internal validation harness only. No production resolver/socket default,
// no runner entrypoint, no content output, and no storage or AI path.
const {createPublicWebTransport}=require('./source-https.cjs');
const {createSourceFetchLease}=require('./source-fetch-lease.cjs');
const {extractArticle}=require('./source-article.cjs');
const receipt=outcome=>Object.freeze({outcome,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
function createEgressValidation({pool,resolveHost,send}={}){
 if(typeof resolveHost!=='function'||typeof send!=='function')throw TypeError('invalid_egress_validation_configuration');
 const leases=createSourceFetchLease({pool}),transport=createPublicWebTransport({resolveHost,send});
 let active=false;
 async function run({signal=null}={}){
  if(signal!==null&&!(signal instanceof AbortSignal))return receipt('REJECTED');
  if(signal?.aborted||active)return receipt('REJECTED');
  active=true;
  let lease,timer,controller,stop,outcome='REJECTED';
  try{
   lease=await leases.claim();
   if(!lease)return receipt('IDLE');
   controller=new AbortController();
   stop=()=>controller.abort();
   signal?.addEventListener('abort',stop,{once:true});
   const remaining=Math.min(12000,Date.parse(lease.leaseUntil)-Date.now());
   if(remaining<=0||signal?.aborted)stop();
   else timer=setTimeout(stop,remaining);
   async function authorize(target){
    if(controller.signal.aborted)return false;
    const r=await leases.recheck(lease,target);
    return !controller.signal.aborted&&r.leaseValid===true&&r.networkEnabled===false&&
     r.persistentStorageAuthorized===false&&r.aiProcessingAuthorized===false;
   }
   const fetched=await transport(lease.canonicalUrl,{beforeRequest:authorize,signal:controller.signal});
   try{
    if(!await authorize(fetched.finalUrl))throw Error('validation_rejected');
    const parsed=extractArticle(fetched);
    if(parsed.contentTrust!=='UNTRUSTED_SOURCE'||!await authorize(fetched.finalUrl))throw Error('validation_rejected');
    outcome='VALIDATED';
   }finally{fetched.body.fill(0);}
  }catch{outcome='REJECTED';}
  finally{
   clearTimeout(timer);
   if(stop)signal?.removeEventListener('abort',stop);
   if(lease){
    try{if(!await leases.cancel(lease))outcome='REJECTED';}catch{outcome='REJECTED';}
   }
   if(controller?.signal.aborted||signal?.aborted||(lease&&Date.parse(lease.leaseUntil)<=Date.now()))outcome='REJECTED';
   active=false;
  }
  return receipt(outcome);
 }
 return Object.freeze({run});
}
module.exports={createEgressValidation};

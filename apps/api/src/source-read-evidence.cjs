'use strict';
const {createHash}=require('node:crypto');
const {classifySource}=require('./source-resolver.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operations=new Set(['INITIAL_CAPTURE','REFRESH_SOURCE']);
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
function exactPublicUrl(value){
 if(typeof value!=='string'||value.length>2048||/[\x00-\x20\x7f\\]/.test(value))return null;
 try{
  const u=new URL(value),classification=classifySource(value);
  return u.href===value&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&
    classification.eligible&&classification.platform==='WEB'?u:null;
 }catch{return null;}
}
const verdict=evidencePresent=>Object.freeze({evidencePresent,networkEnabled:false,persistentStorageAuthorized:false,aiProcessingAuthorized:false});
// Separate from the true/false transient transport callback: an evidence
// receipt alone must NEVER be usable as network authority.
function createLeaseReadEvidence({pool,jobId,leaseId,canonicalUrl,operation}={}){
 const canonical=exactPublicUrl(canonicalUrl);
 if(typeof pool?.query!=='function'||typeof jobId!=='string'||!UUID.test(jobId)||
 typeof leaseId!=='string'||!UUID.test(leaseId)||!canonical||!operations.has(operation))
 throw TypeError('invalid_source_read_evidence_configuration');
 const originalHash=digest(canonicalUrl);
 async function check(targetUrl){
  const target=exactPublicUrl(targetUrl);
  if(!target||target.origin!==canonical.origin)return verdict(false);
  try{
   const result=await pool.query('SELECT public.check_source_read_evidence($1,$2,$3,$4,$5) AS present',
    [jobId,leaseId,originalHash,digest(targetUrl),operation]);
   return verdict(result?.rowCount===1&&result.rows?.[0]?.present===true);
  }catch{return verdict(false);}
 }
 return Object.freeze({check});
}
module.exports={createLeaseReadEvidence};

'use strict';
const {createHash}=require('node:crypto');
const {classifySource}=require('./source-resolver.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const operations=new Set(['INITIAL_CAPTURE','REFRESH_SOURCE']);
const bases=new Set(['OWNER_AUTHORIZED','LICENSE_PERMITS_TRANSIENT_READ']);
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
function url(v){
 if(typeof v!=='string'||v.length>2048||/[\x00-\x20\x7f\\]/.test(v))return null;
 try{
  const u=new URL(v),s=classifySource(v);
  return u.href===v&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&s.eligible&&s.platform==='WEB'?u:null;
 }catch{return null;}
}
const reject=()=>{throw Error('source_read_evidence_mutation_rejected');};
function createSourceReadEvidenceAdministration({pool,authorizeMutation}={}){
 if(typeof pool?.connect!=='function'||typeof authorizeMutation!=='function')throw TypeError('invalid_read_evidence_admin_configuration');
 async function mutate(input,issue){
  const fields=['userId','canonicalUrl','targetUrl','operation',...(issue?['basis','reference','validUntil']:[])];
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k)))reject();
  const {userId,canonicalUrl,targetUrl,operation}=input;
  const canonical=url(canonicalUrl),target=url(targetUrl);
  if(typeof userId!=='string'||!UUID.test(userId)||!canonical||!target||canonical.origin!==target.origin||!operations.has(operation))reject();
  const p={action:issue?'ISSUE':'REVOKE',userId,canonicalUrl,targetUrl,operation};
  if(issue){
   const {basis,reference,validUntil}=input;
   if(!bases.has(basis)||typeof reference!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(reference)||
   !Number.isSafeInteger(validUntil)||validUntil<=Date.now()||validUntil>Date.now()+30*86400000)reject();
   Object.assign(p,{basis,reference,validUntil});
  }
  let c,started=false,committing=false;
  try{
   // Trusted host-owned callback; never accept an approval flag from input.
   if(await authorizeMutation(Object.freeze(p))!==true)reject();
   c=await pool.connect();await c.query('BEGIN');started=true;
   await c.query("SET LOCAL lock_timeout='1s'");await c.query("SET LOCAL statement_timeout='5s'");
   const params=[userId,digest(canonicalUrl),digest(targetUrl),operation];
   const r=issue?await c.query('SELECT public.issue_source_read_evidence($1,$2,$3,$4,$5,$6,$7) AS outcome',
    [...params,p.basis,p.reference,new Date(p.validUntil).toISOString()]):
    await c.query('SELECT * FROM public.revoke_source_read_evidence($1,$2,$3,$4)',params);
   const row=r.rows?.[0];
   if(r.rowCount!==1||!(issue?['ISSUED','UNCHANGED']:['REVOKED','ALREADY_REVOKED']).includes(row?.outcome)||
    (!issue&&(!Number.isSafeInteger(row.cancelled)||row.cancelled<0)))reject();
   committing=true;await c.query('COMMIT');committing=false;started=false;
   return Object.freeze({outcome:row.outcome,...(issue?{}:{cancelled:row.cancelled}),networkEnabled:false});
  }catch{
   if(started){try{await c.query('ROLLBACK');}catch{try{c.release(true);}catch{}c=null;}}
   if(committing&&c){try{c.release(true);}catch{}c=null;}
   reject();
  }finally{c?.release();}
 }
 return Object.freeze({issue:input=>mutate(input,true),revoke:input=>mutate(input,false)});
}
module.exports={createSourceReadEvidenceAdministration};

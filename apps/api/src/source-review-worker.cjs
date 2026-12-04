'use strict';
// No network transport, URL, snapshot access or approval path.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const valid=v=>typeof v==='string'&&UUID.test(v);
function createSourceReviewWorker({pool}={}){
 if(typeof pool?.connect!=='function')throw TypeError('invalid_source_review_configuration');
 async function tx(work){
  let c,started=false,committing=false;
  try{
   c=await pool.connect();await c.query('BEGIN');started=true;
   await c.query("SET LOCAL lock_timeout='1s'");
   await c.query("SET LOCAL statement_timeout='5s'");
   const value=await work(c);
   committing=true;await c.query('COMMIT');committing=false;started=false;
   return value;
  }catch{
   if(started){try{await c.query('ROLLBACK');}catch{try{c.release(true);}catch{}c=null;}}
   if(committing&&c){try{c.release(true);}catch{}c=null;}
   throw Error('source_review_unavailable');
  }finally{c?.release();}
 }
 async function claim(){
  return tx(async c=>{
   const r=await c.query('SELECT * FROM public.claim_source_review()');
   if(r.rowCount===0)return null;
   const j=r.rows?.[0],until=new Date(j?.lease_until).getTime();
   if(r.rowCount!==1||!valid(j?.job_id)||!valid(j?.lease_id)||!Number.isFinite(until))throw Error('invalid_review_receipt');
   return Object.freeze({jobId:j.job_id,leaseId:j.lease_id,leaseUntil:new Date(until).toISOString(),networkEnabled:false});
  });
 }
 async function check(lease,finish){
  if(!valid(lease?.jobId)||!valid(lease?.leaseId))throw Error('source_review_rejected');
  return tx(async c=>{
   const r=await c.query('SELECT public.check_source_review($1,$2,$3) AS valid',[lease.jobId,lease.leaseId,finish]);
   if(r.rowCount!==1||typeof r.rows?.[0]?.valid!=='boolean')throw Error('invalid_review_result');
   return r.rows[0].valid;
  });
 }
 return Object.freeze({claim,recheck:lease=>check(lease,false),deny:lease=>check(lease,true)});
}
module.exports={createSourceReviewWorker};

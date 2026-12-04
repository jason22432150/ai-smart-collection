'use strict';
const {createHash}=require('node:crypto');
const {planSource}=require('./source-resolver.cjs');
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=v=>typeof v==='string'&&UUID.test(v);
const consentFor=Object.freeze({INITIAL_CAPTURE:'INITIAL_CAPTURE_PERMISSION',REFRESH_SOURCE:'EXPLICIT_REFRESH_PERMISSION'});
const reject=()=>{throw Error('source_queue_rejected');};
const unavailable=()=>{throw Error('source_queue_unavailable');};
function createSourceCaptureQueue({pool,accessTokens}={}){
 if(typeof pool?.connect!=='function'||typeof accessTokens?.verifyDetailed!=='function')throw TypeError('invalid_source_queue_configuration');
 const verify=accessTokens.verifyDetailed.bind(accessTokens);
 async function enqueue(input){
  const fields=['accessToken','bookmarkId','requestId','operation','consent'];
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k)))reject();
  const {accessToken,bookmarkId,requestId,operation,consent}=input;
  if(typeof accessToken!=='string'||!accessToken||accessToken.length>4096||!validId(bookmarkId)||!validId(requestId)||
    typeof operation!=='string'||!Object.hasOwn(consentFor,operation)||consent!==consentFor[operation])reject();
  let actor;
  try{actor=await verify(accessToken);}catch(e){if(e?.name==='InvalidAccessTokenError')reject();unavailable();}
  if(!validId(actor?.userId)||!validId(actor?.sessionId)||!Number.isSafeInteger(actor?.expiresAt)||
    actor.expiresAt*1000<=Date.now()||actor.expiresAt>8640000000000)reject();
  let client,started=false,committing=false;
  try{
   client=await pool.connect();await client.query('BEGIN');started=true;
   await client.query("SET LOCAL lock_timeout='1s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   const source=await client.query("SELECT b.canonical_url FROM bookmarks b JOIN auth_users u ON u.id=b.owner_id JOIN auth_sessions s ON s.user_id=u.id WHERE b.id=$1 AND b.owner_id=$2 AND s.id=$3 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL) AND "+ACTIVE_APPROVED_SQL,[bookmarkId,actor.userId,actor.sessionId]);
   const url=source.rows?.[0]?.canonical_url;
   if(source.rowCount!==1||typeof url!=='string'||url.length>2048)reject();
   const plan=planSource(url,operation);
   if(plan.status!=='CONSENT_AND_ADAPTER_REQUIRED'||plan.route!=='PUBLIC_WEB'||!plan.candidateStages.includes('ARTICLE'))reject();
   const hash=createHash('sha256').update(url,'utf8').digest('hex');
   const result=await client.query('SELECT * FROM public.enqueue_source_capture_job($1,$2,$3,$4,$5,$6,$7,$8)',[actor.userId,actor.sessionId,bookmarkId,requestId,hash,operation,consent,new Date(actor.expiresAt*1000).toISOString()]);
   const r=result.rows?.[0],expiresAt=new Date(r?.expires_at).getTime();
   if(result.rowCount!==1||!validId(r?.job_id)||!['AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','POLICY_DENIED','CANCELLED','RETRY_WAIT','VALIDATED','FAILED','CAPTURED'].includes(r.status)||typeof r.created!=='boolean'||
     !Number.isFinite(expiresAt)||expiresAt<=Date.now()||actor.expiresAt*1000<=Date.now())reject();
   committing=true;await client.query('COMMIT');committing=false;started=false;
   return Object.freeze({jobId:r.job_id,status:r.status,expiresAt:new Date(expiresAt).toISOString(),created:r.created,networkEnabled:false});
  }catch(e){
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   if(committing&&client){try{client.release(true);}catch{}client=null;}
   if(e?.message==='source_queue_rejected'||e?.code==='42501')reject();
   unavailable();
  }finally{client?.release();}
 }
 return Object.freeze({enqueue});
}
module.exports={createSourceCaptureQueue};

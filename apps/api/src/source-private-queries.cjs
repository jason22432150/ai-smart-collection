'use strict';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id=v=>typeof v==='string'&&UUID.test(v);
const missing=()=>{throw Error('source_query_not_found');};
const unavailable=()=>{throw Error('source_query_unavailable');};
function createSourceQueries({pool,accessTokens}={}){
 if(typeof pool?.connect!=='function'||typeof accessTokens?.verifyDetailed!=='function')throw TypeError('invalid_source_queries_configuration');
 async function query(input,mode){
  const fields=mode==='task'?['accessToken','bookmarkId','jobId']:['read','analysis'].includes(mode)?['accessToken','bookmarkId','snapshotId']:['accessToken','bookmarkId','after','limit'];
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==fields.length||!fields.every(k=>Object.hasOwn(input,k))||
   typeof input.accessToken!=='string'||!input.accessToken||input.accessToken.length>4096||!id(input.bookmarkId)||
   (mode==='task'&&!id(input.jobId))||(['read','analysis'].includes(mode)&&!id(input.snapshotId))||
   (mode==='list'&&((input.after!==null&&!id(input.after))||!Number.isInteger(input.limit)||input.limit<1||input.limit>50)))missing();
  let actor;
  try{actor=await accessTokens.verifyDetailed(input.accessToken);}catch(e){if(e?.name==='InvalidAccessTokenError')missing();unavailable();}
  if(!id(actor?.userId)||!id(actor?.sessionId)||!Number.isSafeInteger(actor?.expiresAt)||actor.expiresAt*1000<=Date.now()||actor.expiresAt>8640000000000)missing();
  const until=new Date(actor.expiresAt*1000).toISOString();
  let client,started=false,committing=false;
  try{
   client=await pool.connect();await client.query('BEGIN');started=true;
   await client.query("SET LOCAL lock_timeout='1s'");
   await client.query("SET LOCAL statement_timeout='5s'");
   const args=[actor.userId,actor.sessionId,input.bookmarkId];
   const r=mode==='task'?await client.query('SELECT public.get_source_task($1,$2,$3,$4,$5) AS result',[...args,input.jobId,until]):
    mode==='analysis'?await client.query('SELECT public.query_source_ai_results($1,$2,$3,$4,$5) AS result',[...args,input.snapshotId,until]):
    await client.query('SELECT public.query_source_snapshots($1,$2,$3,$4,$5,$6,$7) AS result',[...args,until,mode==='read'?input.snapshotId:null,mode==='list'?input.after:null,mode==='list'?input.limit:1]);
   if(r.rowCount!==1)unavailable();
   const value=r.rows[0]?.result;
   if(value===null)missing();
   const deadline=Math.min(actor.expiresAt*1000,Date.parse(value?.releaseUntil));
   if(!value?.data||typeof value.data!=='object'||Array.isArray(value.data)||!Number.isFinite(deadline)||deadline<=Date.now())missing();
   committing=true;await client.query('COMMIT');committing=false;started=false;
   if(deadline<=Date.now())missing();
   return value.data;
  }catch(e){
   if(started){try{await client.query('ROLLBACK');}catch{try{client.release(true);}catch{}client=null;}}
   if(committing&&client){try{client.release(true);}catch{}client=null;}
   if(e?.message==='source_query_not_found'||e?.code==='42501')missing();
   unavailable();
  }finally{client?.release();}
 }
 return Object.freeze({task:input=>query(input,'task'),list:input=>query(input,'list'),read:input=>query(input,'read'),analysis:input=>query(input,'analysis')});
}
module.exports={createSourceQueries};

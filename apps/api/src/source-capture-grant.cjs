'use strict';
// Internal process-local grants; no HTTP route, job, DNS or network request.
const {randomBytes,createHash}=require('node:crypto');
const {ACTIVE_APPROVED_SQL}=require('./auth-eligibility.cjs');
const {planSource}=require('./source-resolver.cjs');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TTL=300000,MAX_GRANTS=1024,MAX_PER_USER=16;
const operations=['INITIAL_CAPTURE','REFRESH_SOURCE'];
const stages=['METADATA','ARTICLE','MEDIA','COMMENTS'];
class CaptureRejectedError extends Error{constructor(){super('capture_rejected');this.name='CaptureRejectedError';}}
class CaptureUnavailableError extends Error{constructor(){super('capture_unavailable');this.name='CaptureUnavailableError';}}
const reject=()=>{throw new CaptureRejectedError();};
const validId=v=>typeof v==='string'&&UUID.test(v);
const hash=v=>createHash('sha256').update(v,'utf8').digest('hex');
function fields(input){
 if(!validId(input?.bookmarkId)||!operations.includes(input?.operation)||!stages.includes(input?.stage))reject();
 return {bookmarkId:input.bookmarkId,operation:input.operation,stage:input.stage};
}
function grantHash(token){
 if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||Buffer.from(token,'base64url').toString('base64url')!==token)reject();
 return hash(token);
}
function createCaptureGrantService({pool,accessTokens,now=Date.now}={}){
 if(typeof pool?.query!=='function'||typeof accessTokens?.verifyDetailed!=='function'||typeof now!=='function')throw TypeError('invalid_capture_grant_configuration');
 const query=pool.query.bind(pool),verify=accessTokens.verifyDetailed.bind(accessTokens),grants=new Map();
 function clock(){
  const t=now();if(!Number.isSafeInteger(t)||t<=0)throw new CaptureUnavailableError();return t;
 }
 function prune(t){for(const [key,g] of grants)if(g.expiresAt<=t)grants.delete(key);}
 async function actor(token){
  let proof;
  try{proof=await verify(token);}catch(e){
   if(e?.name==='InvalidAccessTokenError')reject();
   throw new CaptureUnavailableError();
  }
  if(!validId(proof?.userId)||!validId(proof?.sessionId)||!Number.isSafeInteger(proof?.expiresAt)||proof.expiresAt*1000<=clock())reject();
  return {userId:proof.userId,sessionId:proof.sessionId,expiresAt:proof.expiresAt*1000};
 }
 async function lookupSource(a,f){
  let result;
  try{
   result=await query("SELECT b.canonical_url,s.expires_at FROM bookmarks b JOIN auth_users u ON u.id=b.owner_id JOIN auth_sessions s ON s.user_id=u.id WHERE b.id=$1 AND b.owner_id=$2 AND s.id=$3 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND (s.delivery_deadline IS NULL OR s.delivery_confirmed_at IS NOT NULL) AND "+ACTIVE_APPROVED_SQL,[f.bookmarkId,a.userId,a.sessionId]);
  }catch{throw new CaptureUnavailableError();}
  if(result?.rowCount!==1||typeof result.rows?.[0]?.canonical_url!=='string')reject();
  const row=result.rows[0],expiresAt=Math.min(a.expiresAt,new Date(row.expires_at).getTime());
  if(!Number.isFinite(expiresAt)||expiresAt<=clock())reject();
  const plan=planSource(row.canonical_url,f.operation);
  return {url:row.canonical_url,expiresAt,plan};
 }
 async function ownedSource(a,f){
  const source=await lookupSource(a,f),plan=source.plan;
  if(plan.status!=='CONSENT_AND_ADAPTER_REQUIRED'||!plan.candidateStages.includes(f.stage))reject();
  return {url:source.url,expiresAt:source.expiresAt,route:plan.route,platform:plan.platform};
 }
 // Read-only planning is bound to the same live identity and owned bookmark,
 // but returns neither the URL nor an authorization/grant.
 async function inspect(input){
  if(!validId(input?.bookmarkId)||!operations.includes(input?.operation))reject();
  const a=await actor(input.accessToken);
  const source=await lookupSource(a,{bookmarkId:input.bookmarkId,operation:input.operation});
  if(source.expiresAt<=clock())reject();
  return source.plan;
 }
 // The future authenticated approval endpoint must obtain explicit stage-specific
 // consent before calling issue. This internal method is not itself an HTTP proof.
 async function issue(input){
  const f=fields(input);
  if(input?.approved!==true)reject();
  const a=await actor(input.accessToken),source=await ownedSource(a,f);
  const t=clock();prune(t);
  const expiresAt=Math.min(t+TTL,source.expiresAt);
  if(expiresAt<=t)reject();
  if(grants.size>=MAX_GRANTS||[...grants.values()].filter(g=>g.userId===a.userId).length>=MAX_PER_USER)throw new CaptureUnavailableError();
  const token=randomBytes(32).toString('base64url'),key=hash(token);
  if(grants.has(key))throw new CaptureUnavailableError();
  grants.set(key,Object.freeze({...f,userId:a.userId,sessionId:a.sessionId,urlHash:hash(source.url),expiresAt}));
  return Object.freeze({grant:token,expiresAt:new Date(expiresAt).toISOString(),operation:f.operation,stage:f.stage});
 }
 async function claim(input){
  const f=fields(input),key=grantHash(input?.grant),a=await actor(input.accessToken);
  const t=clock();prune(t);
  const g=grants.get(key);
  if(!g||g.userId!==a.userId||g.sessionId!==a.sessionId||g.bookmarkId!==f.bookmarkId||g.operation!==f.operation||g.stage!==f.stage)reject();
  // Claim synchronously before awaiting DB: concurrent consumers cannot replay.
  // Errors/expiry after claim burn the grant rather than restore authority.
  grants.delete(key);
  const source=await ownedSource(a,f);
  if(g.expiresAt<=clock()||hash(source.url)!==g.urlHash)reject();
  // Internal decision only. A later transport must separately recheck authority,
  // source policy, rights and SSRF; never treat this as durable worker authority.
  const decision=Object.freeze({userId:a.userId,sessionId:a.sessionId,bookmarkId:f.bookmarkId,operation:f.operation,stage:f.stage,route:source.route,platform:source.platform,networkEnabled:false});
  const token=input.accessToken;
  async function recheck(){
   if(g.expiresAt<=clock())reject();
   const current=await actor(token);
   if(current.userId!==a.userId||current.sessionId!==a.sessionId)reject();
   const next=await ownedSource(current,f);
   if(g.expiresAt<=clock()||hash(next.url)!==g.urlHash)reject();
   return next.url;
  }
  return {decision,url:source.url,recheck,expiresAt:g.expiresAt};
 }
 async function consume(input){return (await claim(input)).decision;}
 // Trusted internal caller only: URL and live guard never enter an HTTP response.
 async function consumeForArticle(input){
  if(input?.stage!=='ARTICLE')reject();
  const result=await claim(input);
  if(result.decision.route!=='PUBLIC_WEB')reject();
  return Object.freeze(result);
 }
 return Object.freeze({inspect,issue,consume,consumeForArticle});
}
module.exports={createCaptureGrantService,CaptureRejectedError,CaptureUnavailableError};

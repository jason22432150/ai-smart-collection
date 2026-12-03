'use strict';
// Trusted internal orchestration. No production wiring and no default transport or rights provider.
const {extractArticle}=require('./source-article.cjs');
const {createHash}=require('node:crypto');
const hash=v=>createHash('sha256').update(v).digest('hex');
const {classifySource}=require('./source-resolver.cjs');
class WebCaptureError extends Error{constructor(code){super(code);this.name='WebCaptureError';}}
const fail=code=>{throw new WebCaptureError(code);};
function createWebArticleCapture({grants,transport,rightsPolicy}={}){
 if(typeof grants?.consumeForArticle!=='function'||typeof transport!=='function'||typeof rightsPolicy!=='function')throw TypeError('invalid_web_capture_configuration');
 const claim=grants.consumeForArticle.bind(grants);
 return async function capture(input){
  let proof;
  try{proof=await claim(input);}catch{fail('web_capture_rejected');}
  if(proof?.decision?.stage!=='ARTICLE'||proof.decision.route!=='PUBLIC_WEB'||typeof proof.url!=='string'||typeof proof.recheck!=='function')fail('web_capture_rejected');
  const origin=new URL(proof.url).origin;
  let lastApproved=null;
  // The policy is server-owned, not caller-supplied; true means transient reading
  // only. It does not authorize durable storage, sharing, or AI processing.
  async function authorize(value){
   try{
    if(typeof value!=='string'||new URL(value).origin!==origin)return false;
    const classification=classifySource(value);
    if(!classification.eligible||classification.platform!=='WEB')return false;
    if(await proof.recheck()!==proof.url)return false;
    if(await rightsPolicy(Object.freeze({userId:proof.decision.userId,bookmarkId:proof.decision.bookmarkId,operation:proof.decision.operation,stage:'ARTICLE',sourceUrl:value}))!==true)return false;
    if(await proof.recheck()!==proof.url)return false;
    lastApproved=value;return true;
   }catch{return false;}
  }
  if(!await authorize(proof.url))fail('web_capture_rejected');
  let fetched;
  try{fetched=await transport(proof.url,{beforeRequest:authorize});}catch{fail('web_capture_transport_failed');}
  if(!fetched||typeof fetched.finalUrl!=='string'||fetched.finalUrl!==lastApproved||!await authorize(fetched.finalUrl))fail('web_capture_rejected');
  let parsed;
  try{parsed=extractArticle(fetched);}catch{fail('web_capture_parse_failed');}
  if(!await authorize(fetched.finalUrl))fail('web_capture_rejected');
  return Object.freeze({
   bookmarkId:proof.decision.bookmarkId,operation:proof.decision.operation,
   stage:'ARTICLE',metadata:parsed.metadata,article:parsed.article,method:parsed.method,
   coverage:parsed.coverage,truncated:parsed.truncated,contentTrust:parsed.contentTrust,
   rightsStatus:'UNKNOWN',rawContentSha256:hash(fetched.body),
   persistentStorageAuthorized:false,aiProcessingAuthorized:false
  });
 };
}
module.exports={createWebArticleCapture,WebCaptureError};

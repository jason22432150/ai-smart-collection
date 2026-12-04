'use strict';
const {createCaptureGrantService}=require('./source-capture-grant.cjs');
const {createWebArticleCapture}=require('./source-web-capture.cjs');
const {createPublicWebTransport}=require('./source-https.cjs');
const consentFor=Object.freeze({INITIAL_CAPTURE:'INITIAL_CAPTURE_PERMISSION',REFRESH_SOURCE:'EXPLICIT_REFRESH_PERMISSION'});
const reject=()=>{throw Error('source_runtime_rejected');};
const unavailable=()=>{throw Error('source_runtime_unavailable');};
function validInput(input,fields){
 return input!==null&&typeof input==='object'&&!Array.isArray(input)&&
 Object.keys(input).length===fields.length&&fields.every(k=>Object.hasOwn(input,k))&&
 typeof input.accessToken==='string'&&input.accessToken.length>0&&input.accessToken.length<=4096&&
 typeof input.bookmarkId==='string'&&typeof input.operation==='string'&&Object.hasOwn(consentFor,input.operation);
}
// Server-owned dependency injection only. No HTTP endpoints, persistent consent,
// rights issuance, storage policy or production network capability is supplied here.
function createSourceRuntime({pool,accessTokens,rightsPolicy=null,transport=null}={}){
 if(rightsPolicy!==null&&typeof rightsPolicy!=='function')throw TypeError('invalid_source_runtime_configuration');
 if(transport!==null&&(typeof transport!=='function'||rightsPolicy===null))throw TypeError('invalid_source_runtime_configuration');
 const grants=createCaptureGrantService({pool,accessTokens});
 const capture=rightsPolicy===null?null:createWebArticleCapture({
  grants,rightsPolicy,transport:transport??createPublicWebTransport()
 });
 let active=0;
 async function plan(input){
  if(!validInput(input,['accessToken','bookmarkId','operation']))reject();
  try{return Object.freeze({...await grants.inspect(input),articleCaptureConfigured:capture!==null});}
  catch(e){if(e?.name==='CaptureUnavailableError')unavailable();reject();}
 }
 async function captureArticle(input){
  if(!validInput(input,['accessToken','bookmarkId','operation','consent'])||
   input.consent!==consentFor[input.operation])reject();
  if(capture===null||active>=4)unavailable();
  // No caller-supplied URL, grant, rights policy, or storage override accepted.
  active++;
  try{
   const bound={accessToken:input.accessToken,bookmarkId:input.bookmarkId,operation:input.operation,stage:'ARTICLE'};
   const issued=await grants.issue({...bound,approved:true});
   return await capture({...bound,grant:issued.grant});
  }catch(e){
   if(e?.name==='CaptureUnavailableError')unavailable();
   reject();
  }finally{active--;}
 }
 return Object.freeze({plan,captureArticle});
}
module.exports={createSourceRuntime};

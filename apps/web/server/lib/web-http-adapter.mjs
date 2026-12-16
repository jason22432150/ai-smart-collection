import {createWebAuthService} from './web-auth-service.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {isIP} from 'node:net';
import {configuredOrigin,privateResponseHeaders,WebAuthError} from './web-auth-policy.mjs';

const MAX_BODY=4096;
// A 2048-character URL and 500-character note can exceed 4 KiB in UTF-8.
// Allow for JSON escaping only on bookmark creation, never on auth routes.
const MAX_BOOKMARK_BODY=16384;
const SENSITIVE=new Set(['cookie','origin','authorization','content-type','content-length','transfer-encoding','x-smart-collection-web','x-csrf-token','sec-fetch-site','x-collection-client-ip']);
export function browserHeaders(rawHeaders){
 const headers=new Headers(),seen=new Set();
 for(let i=0;i<rawHeaders.length;i+=2){
  const name=rawHeaders[i].toLowerCase();
  if(SENSITIVE.has(name)&&seen.has(name))throw new WebAuthError(400);
  seen.add(name);headers.append(name,rawHeaders[i+1]);
 }
 return headers;
}
export async function readWebJson(req,headers,action){
 const limit=action==='createBookmark'?MAX_BOOKMARK_BODY:MAX_BODY;
 if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('content-type')??''))throw new WebAuthError(403);
 const length=headers.get('content-length');
 if(length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>limit))throw new WebAuthError(400);
 let total=0;const chunks=[];
 try{
  for await(const chunk of req){
   const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
   total+=b.length;if(total>limit)throw new WebAuthError(400);chunks.push(b);
  }
  if(length!==null&&total!==Number(length))throw new WebAuthError(400);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 }catch{throw new WebAuthError(400);}
}
function error(status){return {status,headers:{...privateResponseHeaders,'Content-Type':'application/json; charset=utf-8'},body:{error:status===503?'unavailable':status===404?'not_found':'request_rejected'}};}
const PRIVATE_UPSTREAM='http://172.30.239.3:3000';
function privateConfiguration(env){
 if(env.NODE_ENV!=='production'||env.WEB_AUTH_MODE!=='private'||
  [env.WEB_AUTH_PREVIEW,env.WEB_GOOGLE_PREVIEW].some(v=>v!==undefined&&v!=='false')||
  ['WEB_PUBLIC_ORIGIN','WEB_API_ORIGIN','WEB_GOOGLE_CLIENT_ID'].some(k=>env[k]!==undefined))throw new WebAuthError(503);
 const publicOrigin=configuredOrigin(env.PRIVATE_WEB_ORIGIN),url=new URL(publicOrigin);
 if(url.port||isIP(url.hostname)||!url.hostname.includes('.')||url.hostname.endsWith('.')||!url.hostname.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v)))throw new WebAuthError(503);
 const flag=env.WEB_PRIVATE_GOOGLE,delivery=env.WEB_PRIVATE_EMAIL_DELIVERY??'smtp';
 if(!['manual','smtp'].includes(delivery)||(delivery==='manual'&&flag!=='false'))throw new WebAuthError(503);
 if(!['true','false'].includes(flag))throw new WebAuthError(503);
 const id=env.WEB_PRIVATE_GOOGLE_CLIENT_ID??'';
 if(flag==='true'?!/^[A-Za-z0-9._-]{1,230}\.apps\.googleusercontent\.com$/.test(id):id!=='')throw new WebAuthError(503);
 return {publicOrigin,apiOrigin:PRIVATE_UPSTREAM,googleClientId:flag==='true'?id:null,privateTransport:true,manual:delivery==='manual'};
}
function privateClient(req,headers){
 const peer=req.socket?.remoteAddress,ip=headers.get('x-collection-client-ip');
 if(!['172.30.239.2','::ffff:172.30.239.2'].includes(peer)||typeof ip!=='string'||ip.length>64||ip.includes('%')||!isIP(ip))throw new WebAuthError(403);
 return ip;
}
export function createWebHttpAdapter({env=process.env,makeService=createWebAuthService,privateHttp=fetch}={}){
 let service;
 const clientContext=new AsyncLocalStorage();
 const privateFetch=(url,options)=>{
  const clientIp=clientContext.getStore();
  if(typeof url!=='string'||!url.startsWith(PRIVATE_UPSTREAM+'/api/v1/')||!clientIp)throw new WebAuthError(503);
  const headers=new Headers(options.headers);
  headers.set('X-Collection-Client-IP',clientIp);
  return privateHttp(url,{...options,headers,redirect:'error'});
 };
 return async function dispatch(req,action){
  try{
   const privateMode=env.WEB_AUTH_MODE==='private';
   if(!privateMode&&(env.WEB_AUTH_MODE!==undefined||env.WEB_AUTH_PREVIEW!=='true'))return error(404);
   const privateOptions=privateMode?privateConfiguration(env):null;
   if(!privateMode&&['createSourceTask','getSourceTask','listSourceSnapshots','readSourceSnapshot','listSourceAnalyses','createSourceAiJob','getSourceAiJob'].includes(action))return error(404);
   if(privateOptions?.manual&&['inviteRequest','forgotPassword','resetPassword'].includes(action))return error(404);
   const google=['googleBegin','googleCallback','googleFinish','unlinkGoogle','linkGoogleBegin','linkGoogleCallback','linkGoogleFinish','linkEmailBegin','linkEmailCallback','linkEmailRequest','linkEmailActivate','unlinkEmailBegin','unlinkEmailCallback','unlinkEmailFinish'].includes(action);
   if(google&&(privateMode?!privateOptions.googleClientId:env.WEB_GOOGLE_PREVIEW!=='true'))return error(404);
   const method=['session','googleCallback','linkGoogleCallback','linkEmailCallback','unlinkEmailCallback'].includes(action)?'GET':'POST';
   if(!['login','session','logout','inviteRequest','inviteActivate','forgotPassword','resetPassword','googleBegin','googleCallback','googleFinish','listBookmarks','createBookmark','createSourceTask','getSourceTask','listSourceSnapshots','readSourceSnapshot','listSourceAnalyses','createSourceAiJob','getSourceAiJob','listDevices','revokeDevice','logoutAll','changePassword','unlinkGoogle','linkGoogleBegin','linkGoogleCallback','linkGoogleFinish','linkEmailBegin','linkEmailCallback','linkEmailRequest','linkEmailActivate','unlinkEmailBegin','unlinkEmailCallback','unlinkEmailFinish'].includes(action)||req.method!==method)return error(405);
   const headers=browserHeaders(req.rawHeaders);
   const client=privateMode?privateClient(req,headers):null;
   return await clientContext.run(client,async()=>{
   if(!service)service=makeService(privateMode?{...privateOptions,http:privateFetch}:{publicOrigin:env.WEB_PUBLIC_ORIGIN,apiOrigin:env.WEB_API_ORIGIN,googleClientId:env.WEB_GOOGLE_PREVIEW==='true'?(env.WEB_GOOGLE_CLIENT_ID??''):null});
   if(method==='GET'){
    if((headers.get('content-length')??'0')!=='0'||headers.has('transfer-encoding'))return error(400);
    if(action!=='session')return service[action](headers,req.url);
    const result=await service.session(headers);
    // Only public UI capability, never include a credential or user identity.
    if(privateOptions?.manual&&[200,401].includes(result.status))return {...result,body:{...result.body,manualInvitation:true}};
    return result;
   }
   const body=await readWebJson(req,headers,action);
   return await service[action](headers,body);
   });
  }catch(e){
   return error(e instanceof WebAuthError&&[400,403,503].includes(e.status)?e.status:503);
  }
 };
}
const dispatch=createWebHttpAdapter();
export async function handleWebAuth(event,action){
 const result=await dispatch(event.node.req,action);
 event.node.res.statusCode=result.status;
 for(const [key,value] of Object.entries(result.headers))event.node.res.setHeader(key,value);
 return result.body;
}

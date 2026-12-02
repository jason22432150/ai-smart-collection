import {createWebAuthService} from './web-auth-service.mjs';
import {privateResponseHeaders,WebAuthError} from './web-auth-policy.mjs';

const MAX_BODY=4096;
const SENSITIVE=new Set(['cookie','origin','authorization','content-type','content-length','transfer-encoding','x-smart-collection-web','x-csrf-token','sec-fetch-site']);
export function browserHeaders(rawHeaders){
 const headers=new Headers(),seen=new Set();
 for(let i=0;i<rawHeaders.length;i+=2){
  const name=rawHeaders[i].toLowerCase();
  if(SENSITIVE.has(name)&&seen.has(name))throw new WebAuthError(400);
  seen.add(name);headers.append(name,rawHeaders[i+1]);
 }
 return headers;
}
export async function readWebJson(req,headers){
 if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers.get('content-type')??''))throw new WebAuthError(403);
 const length=headers.get('content-length');
 if(length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>MAX_BODY))throw new WebAuthError(400);
 let total=0;const chunks=[];
 try{
  for await(const chunk of req){
   const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
   total+=b.length;if(total>MAX_BODY)throw new WebAuthError(400);chunks.push(b);
  }
  if(length!==null&&total!==Number(length))throw new WebAuthError(400);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 }catch{throw new WebAuthError(400);}
}
function error(status){return {status,headers:{...privateResponseHeaders,'Content-Type':'application/json; charset=utf-8'},body:{error:status===503?'unavailable':status===404?'not_found':'request_rejected'}};}
export function createWebHttpAdapter({env=process.env,makeService=createWebAuthService}={}){
 let service;
 return async function dispatch(req,action){
  try{
   // The upstream is still integration-only. Explicit opt-in, no fallback.
   if(env.WEB_AUTH_PREVIEW!=='true')return error(404);
   const google=['googleBegin','googleCallback','googleFinish','unlinkGoogle','linkGoogleBegin','linkGoogleCallback','linkGoogleFinish','linkEmailBegin','linkEmailCallback','linkEmailRequest','linkEmailActivate','unlinkEmailBegin','unlinkEmailCallback','unlinkEmailFinish'].includes(action);
   if(google&&env.WEB_GOOGLE_PREVIEW!=='true')return error(404);
   const method=['session','googleCallback','linkGoogleCallback','linkEmailCallback','unlinkEmailCallback'].includes(action)?'GET':'POST';
   if(!['login','session','logout','inviteRequest','inviteActivate','forgotPassword','resetPassword','googleBegin','googleCallback','googleFinish','listBookmarks','createBookmark','listDevices','revokeDevice','logoutAll','changePassword','unlinkGoogle','linkGoogleBegin','linkGoogleCallback','linkGoogleFinish','linkEmailBegin','linkEmailCallback','linkEmailRequest','linkEmailActivate','unlinkEmailBegin','unlinkEmailCallback','unlinkEmailFinish'].includes(action)||req.method!==method)return error(405);
   const headers=browserHeaders(req.rawHeaders);
   if(!service)service=makeService({publicOrigin:env.WEB_PUBLIC_ORIGIN,apiOrigin:env.WEB_API_ORIGIN,googleClientId:env.WEB_GOOGLE_PREVIEW==='true'?(env.WEB_GOOGLE_CLIENT_ID??''):null});
   if(method==='GET'){
    if((headers.get('content-length')??'0')!=='0'||headers.has('transfer-encoding'))return error(400);
    return action==='session'?await service.session(headers):await service[action](headers,req.url);
   }
   const body=await readWebJson(req,headers);
   return await service[action](headers,body);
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

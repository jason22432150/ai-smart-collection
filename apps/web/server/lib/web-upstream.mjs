import {configuredOrigin,isOpaqueHandle,WebAuthError} from './web-auth-policy.mjs';
import {validatedPair} from './web-session-vault.mjs';

const MAX_JSON_BYTES=16384;
function object(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw new WebAuthError(503);
 return value;
}
function text(value,max){return typeof value==='string'&&value.length>0&&value.length<=max&&!value.includes('\0');}
async function boundedJson(response){
 if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw new WebAuthError(503);
 const length=response.headers.get('content-length');
 if(length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>MAX_JSON_BYTES))throw new WebAuthError(503);
 if(!response.body)throw new WebAuthError(503);
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0,raw='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.byteLength;if(size>MAX_JSON_BYTES)throw new WebAuthError(503);
   raw+=decoder.decode(value,{stream:true});
  }
  return object(JSON.parse(raw+decoder.decode()));
 }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
/** Server-only fixed upstream. No browser header, request URL or token forwarding. */
export function createWebUpstream({apiOrigin,http=fetch,now=Date.now,timeoutMs=15000}){
 const origin=configuredOrigin(apiOrigin);
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new WebAuthError(503);
 async function call(path,body,token){
  const url=origin+'/api/v1/'+path;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await http(url,{
    method:body===undefined?'GET':'POST',
    headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal
   });
   if(response.redirected||(response.url&&response.url!==url))throw new WebAuthError(503);
   if(response.status===401)throw new WebAuthError(401);
   if(response.status!==200)throw new WebAuthError(503);
   return await boundedJson(response);
  }catch(e){if(e instanceof WebAuthError)throw e;throw new WebAuthError(503);}
  finally{clearTimeout(timer);}
 }
 return Object.freeze({
  async login(email,password){
   if(!text(email,254)||!text(password,512))throw new WebAuthError(400);
   return validatedPair(await call('auth/login',{email,password,deviceLabel:'Web browser'}),now());
  },
  async refresh(pair){
   if(!isOpaqueHandle(pair?.refreshToken))throw new WebAuthError(503);
   return validatedPair(await call('auth/refresh',{refreshToken:pair.refreshToken}),now());
  },
  async me(pair){
   const v=object((await call('me',undefined,pair.accessToken)).data);
   if(v.userId!==pair.userId||!text(v.username,40)||(v.email!==null&&!text(v.email,254))||!Array.isArray(v.providers)||v.providers.length<1||v.providers.length>2||v.providers.some(x=>x!=='EMAIL'&&x!=='GOOGLE')||new Set(v.providers).size!==v.providers.length)throw new WebAuthError(503);
   return Object.freeze({userId:v.userId,username:v.username,email:v.email,providers:Object.freeze([...v.providers])});
  },
  async logout(pair){
   if((await call('auth/logout',{},pair.accessToken)).accepted!==true)throw new WebAuthError(503);
  }
 });
}

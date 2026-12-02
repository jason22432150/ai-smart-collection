// Identifiers only: never fetch saved URLs or resolve hostnames here.
import {WebAuthError,isOpaqueHandle} from './web-auth-policy.mjs';
export const BOOKMARK_PAGE_SIZE=20;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validBookmarkId=v=>typeof v==='string'&&UUID.test(v);
export function normalizeBookmarkUrl(value){
 if(typeof value!=='string'||value.length>2048||!value.trim())throw new WebAuthError(400);
 let u;try{u=new URL(value.trim());}catch{throw new WebAuthError(400);}
 if(!['http:','https:'].includes(u.protocol)||!u.hostname||u.username||u.password||u.hostname==='localhost'||u.hostname.endsWith('.localhost'))throw new WebAuthError(400);
 u.hash='';
 for(const key of [...u.searchParams.keys()]){
  if(/^utm_/i.test(key)||['fbclid','gclid','msclkid'].includes(key.toLowerCase()))u.searchParams.delete(key);
 }
 return u.toString();
}
function row(v){
 if(!v||typeof v!=='object'||!validBookmarkId(v.id)||typeof v.canonicalUrl!=='string'||typeof v.createdAt!=='string'||!Number.isFinite(Date.parse(v.createdAt))||!['UNREAD','IN_PROGRESS','DONE','ARCHIVED'].includes(v.status)||(v.intent!==null&&(typeof v.intent!=='string'||v.intent.length>500)))throw new WebAuthError(503);
 try{if(normalizeBookmarkUrl(v.originalUrl)!==v.canonicalUrl)throw Error();}catch{throw new WebAuthError(503);}
 return {id:v.id.toLowerCase(),originalUrl:v.originalUrl,canonicalUrl:v.canonicalUrl,intent:v.intent,status:v.status,createdAt:new Date(v.createdAt).toISOString()};
}
export function bookmarkPage(v,after){
 if(!Array.isArray(v?.data)||v.data.length>BOOKMARK_PAGE_SIZE)throw new WebAuthError(503);
 const data=v.data.map(row),ids=new Set(data.map(v=>v.id)),urls=new Set(data.map(v=>v.canonicalUrl));
 if(ids.size!==data.length||urls.size!==data.length||(after!==null&&ids.has(after.toLowerCase())))throw new WebAuthError(503);
 if(v.nextCursor!==null&&(!validBookmarkId(v.nextCursor)||data.length!==BOOKMARK_PAGE_SIZE||v.nextCursor.toLowerCase()!==data.at(-1).id))throw new WebAuthError(503);
 return {data,nextCursor:v.nextCursor===null?null:v.nextCursor.toLowerCase()};
}
export function bookmarkInput({url,intent,clientRequestId}){
 const canonical=normalizeBookmarkUrl(url);
 if((intent!==undefined&&(typeof intent!=='string'||intent.length>500))||!isOpaqueHandle(clientRequestId))throw new WebAuthError(400);
 return {canonical,body:{url,...(intent===undefined?{}:{intent}),clientRequestId}};
}
export function bookmarkCreated(v,canonical){
 if(typeof v?.alreadySaved!=='boolean')throw new WebAuthError(503);
 const data=row(v.data);if(data.canonicalUrl!==canonical)throw new WebAuthError(503);
 return {data,alreadySaved:v.alreadySaved};
}

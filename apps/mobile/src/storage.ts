import * as SQLite from 'expo-sqlite';
export interface PendingBookmark {
 id:string;canonicalUrl:string;originalUrl:string;
 state:'QUEUED'|'SYNCED';remoteId:string|null;errorMessage:string|null;createdAt:string;
}
const dbPromise=SQLite.openDatabaseAsync('smart-collection.db');
export function normalizeSharedUrl(value:string):string {
 const url=new URL(value.trim());
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('僅支援 HTTP/HTTPS 網址');
 url.hash='';
 for(const key of [...url.searchParams.keys()]){
  if(/^utm_/i.test(key)||['fbclid','gclid','msclkid'].includes(key.toLowerCase()))url.searchParams.delete(key);
 }
 return url.toString();
}
export async function prepareStore(){
 const db=await dbPromise;
 await db.execAsync('CREATE TABLE IF NOT EXISTS pending_bookmarks (id TEXT PRIMARY KEY NOT NULL,canonical_url TEXT NOT NULL UNIQUE,original_url TEXT NOT NULL,state TEXT NOT NULL DEFAULT "QUEUED",remote_id TEXT,error_message TEXT,created_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS app_settings (name TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL);');
 return db;
}
export async function queueBookmark(rawUrl:string):Promise<void>{
 const canonical=normalizeSharedUrl(rawUrl);
 const db=await prepareStore();
 await db.runAsync('INSERT OR IGNORE INTO pending_bookmarks (id, canonical_url, original_url, created_at) VALUES (?,?,?,?)',Date.now()+'-'+Math.random().toString(36).slice(2),canonical,rawUrl,new Date().toISOString());
}
export async function listBookmarks():Promise<PendingBookmark[]>{
 const db=await prepareStore();
 const rows=await db.getAllAsync<{id:string;canonical_url:string;original_url:string;state:'QUEUED'|'SYNCED';remote_id:string|null;error_message:string|null;created_at:string}>('SELECT * FROM pending_bookmarks ORDER BY created_at DESC');
 return rows.map(r=>({id:r.id,canonicalUrl:r.canonical_url,originalUrl:r.original_url,state:r.state,remoteId:r.remote_id,errorMessage:r.error_message,createdAt:r.created_at}));
}
export async function setApiUrl(url:string){
 const parsed=new URL(url);
 if(!['https:','http:'].includes(parsed.protocol))throw Error('API URL 必須是 HTTP 或 HTTPS');
 const db=await prepareStore();
 await db.runAsync('INSERT INTO app_settings (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value','apiUrl',parsed.toString().replace(/\/$/,''));
}
export async function getApiUrl():Promise<string>{
 const db=await prepareStore();
 const row=await db.getFirstAsync<{value:string}>('SELECT value FROM app_settings WHERE name=?','apiUrl');
 return row?.value??'';
}
export async function syncQueued(apiUrl:string,token:string):Promise<{done:number;failed:number}>{
 if(!apiUrl||!token)throw Error('請先設定 API URL 與 Demo Token');
 const db=await prepareStore();
 const pending=await db.getAllAsync<{id:string;original_url:string}>('SELECT id,original_url FROM pending_bookmarks WHERE state=?','QUEUED');
 let done=0,failed=0;
 for(const row of pending){
  try{
   const response=await fetch(apiUrl.replace(/\/$/,'')+'/api/v1/bookmarks',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify({url:row.original_url})
   });
   if(!response.ok)throw Error('HTTP '+response.status);
   const body=(await response.json()) as {data?:{id?:string}};
   if(!body.data?.id)throw Error('API 回應缺少 id');
   await db.runAsync('UPDATE pending_bookmarks SET state=?,remote_id=?,error_message=NULL WHERE id=?','SYNCED',body.data.id,row.id);
   done++;
  }catch(e){
   await db.runAsync('UPDATE pending_bookmarks SET error_message=? WHERE id=?',String(e),row.id);failed++;
  }
 }
 return {done,failed};
}

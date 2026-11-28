import * as SQLite from 'expo-sqlite';
import { normalizeSharedUrl } from './share-utils';
export { normalizeSharedUrl } from './share-utils';
import { createSingleFlight, sendBookmark, validateApiBaseUrl } from './sync-client';
import { drainPendingQueue } from './sync-queue';
export interface PendingBookmark {
 id:string;canonicalUrl:string;originalUrl:string;
 state:'QUEUED'|'SYNCED';remoteId:string|null;errorMessage:string|null;createdAt:string;
}
const dbPromise=SQLite.openDatabaseAsync('smart-collection.db');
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
export async function setApiUrl(url: string) {
  const base = validateApiBaseUrl(url);
  const db = await prepareStore();
  await db.runAsync('INSERT INTO app_settings (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value','apiUrl',base);
}
export async function getApiUrl():Promise<string>{
 const db=await prepareStore();
 const row=await db.getFirstAsync<{value:string}>('SELECT value FROM app_settings WHERE name=?','apiUrl');
 return row?.value??'';
}
/** Defaults OFF. User must opt in before foreground-only retry sends URLs to API. */
export async function getForegroundAutoSyncEnabled():Promise<boolean>{
 const db=await prepareStore();
 const row=await db.getFirstAsync<{value:string}>('SELECT value FROM app_settings WHERE name=?','foregroundAutoSync');
 return row?.value==='true';
}
export async function setForegroundAutoSyncEnabled(value:boolean):Promise<void>{
 const db=await prepareStore();
 await db.runAsync('INSERT INTO app_settings (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value','foregroundAutoSync',value?'true':'false');
}
async function syncQueuedInternal(apiUrl: string, token: string): Promise<{done:number;failed:number}> {
  if(!apiUrl || !token) throw Error('請先設定 API URL 與 Demo Token');
  const baseUrl=validateApiBaseUrl(apiUrl);
  const db=await prepareStore();
  return drainPendingQueue({
    listQueued: async()=>{
      const rows=await db.getAllAsync<{id:string;original_url:string}>('SELECT id,original_url FROM pending_bookmarks WHERE state=?','QUEUED');
      return rows.map(r=>({id:r.id,originalUrl:r.original_url}));
    },
    markSynced: async(id,remoteId)=>{
      await db.runAsync('UPDATE pending_bookmarks SET state=?,remote_id=?,error_message=NULL WHERE id=?','SYNCED',remoteId,id);
    },
    markFailed: async(id,message)=>{
      await db.runAsync('UPDATE pending_bookmarks SET error_message=? WHERE id=?',message,id);
    },
  },row=>sendBookmark(baseUrl,token,row.originalUrl,row.id));
}


// Calls from the manual button and foreground retry share one SQLite/network pass.
export const syncQueued = createSingleFlight(syncQueuedInternal);

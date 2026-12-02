/** Account-scoped local outbox. No Demo data, credentials, or network access. */
export interface AccountSql {
 execAsync(sql:string):Promise<void>;
 runAsync(sql:string,...params:string[]):Promise<{changes:number}>;
 getAllAsync<T>(sql:string,...params:string[]):Promise<T[]>;
}
export type AccountScope=Readonly<{origin:string;userId:string}>;
export type AccountBookmark=Readonly<{id:string;canonicalUrl:string;originalUrl:string;state:'QUEUED'|'SYNCED';remoteId:string|null;errorMessage:string|null;createdAt:string}>;
export type ImportedBookmark=Readonly<{id:string;originalUrl:string;canonicalUrl:string;createdAt:string}>;
export type QueueFailure='NETWORK'|'UNAUTHORIZED'|'CONFLICT'|'UNAVAILABLE';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const DEMO='00000000-0000-4000-8000-000000000001';
export function accountScope(origin:string,userId:string):AccountScope{
 let url:URL;
 try{url=new URL(origin);}catch{throw Error('invalid_account_scope');}
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!url.hostname||!UUID.test(userId)||userId.toLowerCase()===DEMO)throw Error('invalid_account_scope');
 return Object.freeze({origin:url.origin,userId:userId.toLowerCase()});
}
const schema=`CREATE TABLE IF NOT EXISTS account_outbox (
 origin TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 id TEXT NOT NULL,
 canonical_url TEXT NOT NULL,
 original_url TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','SYNCED')),
 remote_id TEXT,
 error_message TEXT CHECK(error_message IS NULL OR error_message IN ('NETWORK','UNAUTHORIZED','CONFLICT','UNAVAILABLE')),
 created_at TEXT NOT NULL,
 PRIMARY KEY(origin,owner_id,id),
 UNIQUE(origin,owner_id,canonical_url),
 CHECK((state='QUEUED' AND remote_id IS NULL) OR (state='SYNCED' AND remote_id IS NOT NULL AND error_message IS NULL))
);
CREATE INDEX IF NOT EXISTS account_outbox_pending ON account_outbox(origin,owner_id,state,created_at,id);`;
type Row={id:string;canonical_url:string;original_url:string;state:'QUEUED'|'SYNCED';remote_id:string|null;error_message:string|null;created_at:string};
function project(r:Row):AccountBookmark{return Object.freeze({id:r.id,canonicalUrl:r.canonical_url,originalUrl:r.original_url,state:r.state,remoteId:r.remote_id,errorMessage:r.error_message,createdAt:r.created_at});}
/** Caller must supply a confirmed session's origin/owner, not user input. */
export function createAccountStore(db:AccountSql,scope:AccountScope,normalize:(value:string)=>string,makeId:()=>Promise<string>,now:()=>Date=()=>new Date()){
 const key=accountScope(scope.origin,scope.userId);
 const args=[key.origin,key.userId];
 async function prepare(){await db.execAsync(schema);}
 async function update(id:string,sql:string,...values:string[]){
  if(!REQUEST.test(id))throw Error('invalid_request_id');
  await prepare();
  const result=await db.runAsync(sql,...values,...args,id);
  if(result.changes!==1)throw Error('account_outbox_row_not_queued');
 }
 return Object.freeze({
  scope:key,
  async queue(rawUrl:string){
   const canonical=normalize(rawUrl),id=await makeId();
   if(!REQUEST.test(id))throw Error('invalid_request_id');
   await prepare();
   await db.runAsync('INSERT INTO account_outbox(origin,owner_id,id,canonical_url,original_url,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(origin,owner_id,canonical_url) DO NOTHING',...args,id,canonical,rawUrl,now().toISOString());
  },
  /** Insert new server rows only. Never rewrite a queued request, its URL, or a local error. */
  async importRemote(rows:readonly ImportedBookmark[]){
   if(!Array.isArray(rows)||rows.length>100)throw Error('invalid_remote_batch');
   const ids=new Set<string>(),urls=new Set<string>();
   for(const row of rows){
    if(!UUID.test(row.id)||normalize(row.originalUrl)!==row.canonicalUrl||!Number.isFinite(Date.parse(row.createdAt))||ids.has(row.id.toLowerCase())||urls.has(row.canonicalUrl))throw Error('invalid_remote_batch');
    ids.add(row.id.toLowerCase());urls.add(row.canonicalUrl);
   }
   await prepare();
   let inserted=0,retained=0;
   for(const row of rows){
    const id=await makeId();if(!REQUEST.test(id))throw Error('invalid_request_id');
    const result=await db.runAsync("INSERT INTO account_outbox(origin,owner_id,id,canonical_url,original_url,state,remote_id,created_at) VALUES (?,?,?,?,?,'SYNCED',?,?) ON CONFLICT(origin,owner_id,canonical_url) DO NOTHING",...args,id,row.canonicalUrl,row.originalUrl,row.id.toLowerCase(),new Date(row.createdAt).toISOString());
    if(result.changes===1)inserted++;else retained++;
   }
   return {inserted,retained};
  },
  async list(){
   await prepare();
   return (await db.getAllAsync<Row>('SELECT id,canonical_url,original_url,state,remote_id,error_message,created_at FROM account_outbox WHERE origin=? AND owner_id=? ORDER BY created_at DESC,id DESC',...args)).map(project);
  },
  async listQueued(){
   await prepare();
   return (await db.getAllAsync<{id:string;original_url:string}>("SELECT id,original_url FROM account_outbox WHERE origin=? AND owner_id=? AND state='QUEUED' ORDER BY created_at,id",...args)).map(r=>Object.freeze({id:r.id,originalUrl:r.original_url}));
  },
  async queuedById(id:string){
   if(!REQUEST.test(id))throw Error('invalid_request_id');
   await prepare();
   const rows=await db.getAllAsync<{id:string;original_url:string;canonical_url:string}>("SELECT id,original_url,canonical_url FROM account_outbox WHERE origin=? AND owner_id=? AND id=? AND state='QUEUED'",...args,id);
   const r=rows[0];
   return r?Object.freeze({id:r.id,originalUrl:r.original_url,canonicalUrl:r.canonical_url}):null;
  },
  async markSynced(id:string,remoteId:string){
   if(!UUID.test(remoteId))throw Error('invalid_remote_id');
   await update(id,"UPDATE account_outbox SET state='SYNCED',remote_id=?,error_message=NULL WHERE origin=? AND owner_id=? AND id=? AND state='QUEUED'",remoteId);
  },
  async markFailed(id:string,error:QueueFailure){
   if(!['NETWORK','UNAUTHORIZED','CONFLICT','UNAVAILABLE'].includes(error))throw Error('invalid_queue_error');
   await update(id,"UPDATE account_outbox SET error_message=? WHERE origin=? AND owner_id=? AND id=? AND state='QUEUED'",error);
  }
 });
}

import type {AccountSessionKey,SessionView,AccountUploadResult,createSessionManager} from './auth-client';
import type {createAccountStore} from './account-store';
type Manager=ReturnType<typeof createSessionManager>;
type Store=ReturnType<typeof createAccountStore>;
type OpenStore=(origin:string,session:SessionView)=>Promise<Store>;
export type DownloadContinuation=Readonly<{session:AccountSessionKey;after:string}>;
const MAX_DOWNLOAD_PAGES=5;
/** No exported credentials. One bounded manual batch at a time. */
export function createAccountCollection(manager:Manager,openStore:OpenStore){
 let syncing=false;
 async function scoped(origin:string,session:SessionView){
  const s=await openStore(origin,session);
  if(s.scope.origin!==origin||s.scope.userId!==session.userId.toLowerCase())throw Error('account_scope_mismatch');
  return s;
 }
 return Object.freeze({
  queue:(expected:AccountSessionKey,url:string)=>manager.accountLocal(expected,async(origin,session)=>(await scoped(origin,session)).queue(url)),
  queueMany:(expected:AccountSessionKey,urls:readonly string[])=>manager.accountLocal(expected,async(origin,session)=>{
   if(!Array.isArray(urls)||urls.length<1||urls.length>20)throw Error('invalid_share_count');
   const s=await scoped(origin,session);
   // Keep all writes in one manager operation; a failure may leave a durable prefix.
   // Callers retain the payload and retry only after explicit confirmation.
   for(const url of urls)await s.queue(url);
  }),
  list:(expected:AccountSessionKey)=>manager.accountLocal(expected,async(origin,session)=>(await scoped(origin,session)).list()),
  download:async(expected:AccountSessionKey,continuation:DownloadContinuation|null=null)=>{
   if(syncing)throw Error('account_sync_busy');
   if(continuation&&(continuation.session.userId!==expected.userId||continuation.session.sessionId!==expected.sessionId))throw Error('stale_download_cursor');
   syncing=true;
   try{
    let key=expected,after=continuation?.after??null,inserted=0,retained=0,pages=0;
    let error:'NETWORK'|'UNAUTHORIZED'|'UNAVAILABLE'|null=null;
    const seen=new Set<string>();if(after)seen.add(after);
    const seenIds=new Set<string>();
    while(pages<MAX_DOWNLOAD_PAGES){
     const step=await manager.accountDownload(key,async(origin,session,rows)=>{
      // Reject an overlapping/cyclic response before applying that page.
      if(rows.some(r=>seenIds.has(r.id)))throw Error('invalid_download_page');
      const result=await (await scoped(origin,session)).importRemote(rows);
      for(const row of rows)seenIds.add(row.id);
      return result;
     },after);
     if(step.session)key={userId:step.session.userId,sessionId:step.session.sessionId};
     if(!step.result.ok){error=step.result.error;break;}
     if(!step.merged)throw Error('account_merge_missing');
     inserted+=step.merged.inserted;retained+=step.merged.retained;pages++;
     after=step.result.nextCursor;
     if(after===null)break;
     if(seen.has(after))throw Error('invalid_download_cursor');
     seen.add(after);
    }
    const current=manager.snapshot();
    const session=current&&current.userId===key.userId&&current.sessionId===key.sessionId?current:null;
    return {session,inserted,retained,pages,mayHaveMore:after!==null,continuation:session&&after!==null?Object.freeze({session:Object.freeze({...key}),after}):null,error};
   }finally{syncing=false;}
  },
  sync:async(expected:AccountSessionKey)=>{
   if(syncing)throw Error('account_sync_busy');
   syncing=true;
   try{
    const ids=await manager.accountLocal(expected,async(origin,session)=>(await (await scoped(origin,session)).listQueued()).slice(0,20).map(r=>r.id));
    let key=expected,done=0,failed=0,stopped:false|'NETWORK'|'UNAUTHORIZED'|'UNAVAILABLE'=false;
    for(const id of ids){
     let target:Store|undefined;
     const step=await manager.accountUpload(key,async(origin,session)=>{
      target=await scoped(origin,session);
      return target.queuedById(id);
     },async(result:AccountUploadResult)=>{
      if(!target)throw Error('account_scope_mismatch');
      if(result.ok)await target.markSynced(id,result.remoteId);
      else await target.markFailed(id,result.error);
     });
     if(step.session)key={userId:step.session.userId,sessionId:step.session.sessionId};
     if(step.result?.ok)done++;
     if(step.result&&!step.result.ok){failed++;if(step.result.error!=='CONFLICT'){stopped=step.result.error;break;}}
     if(!step.session){stopped='UNAUTHORIZED';break;}
    }
    const session=manager.snapshot();
    return {done,failed,stopped,session:session&&session.userId===key.userId&&session.sessionId===key.sessionId?session:null};
   }finally{syncing=false;}
  }
 });
}

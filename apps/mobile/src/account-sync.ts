import type {AccountSessionKey,SessionView,AccountUploadResult,createSessionManager} from './auth-client';
import type {createAccountStore} from './account-store';
type Manager=ReturnType<typeof createSessionManager>;
type Store=ReturnType<typeof createAccountStore>;
type OpenStore=(origin:string,session:SessionView)=>Promise<Store>;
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
  download:async(expected:AccountSessionKey)=>{
   if(syncing)throw Error('account_sync_busy');
   syncing=true;
   try{
    const step=await manager.accountDownload(expected,async(origin,session,rows)=>(await scoped(origin,session)).importRemote(rows));
    const current=manager.snapshot();
    const session=step.session&&current&&current.userId===step.session.userId&&current.sessionId===step.session.sessionId?step.session:null;
    if(!step.result.ok)return {session,inserted:0,retained:0,mayHaveMore:false,error:step.result.error};
    if(!step.merged)throw Error('account_merge_missing');
    return {session,...step.merged,mayHaveMore:step.result.mayHaveMore,error:null};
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

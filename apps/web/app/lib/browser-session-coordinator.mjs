const MUTATIONS=new Set(['login','google/begin','google/finish','logout','password-reset','security/logout-all','security/password-change','security/unlink-google','security/link-google/finish','security/link-email/activate','security/unlink-email/finish']);
export function announcesChange(path,result){
 return result?.data?.signedOut===true||
  (result?.status===200&&['login','google/finish','password-reset'].includes(path));
}
export function createBrowserSessionCoordinator({locks,channel,onChange=()=>{}}={}){
 let epoch=0,closed=false;
 const listener=event=>{
  if(closed||event.data!=='session-changed')return;
  epoch++;onChange();
 };
 channel?.addEventListener('message',listener);
 return Object.freeze({
  async execute(path,send){
   const started=epoch;
   const perform=async()=>{
    if(closed||started!==epoch)throw Error('session_changed');
    let result;
    try{result=await send();}
    catch(e){
     // Failed transport may have committed a cookie/session mutation.
     if(!closed&&MUTATIONS.has(path)&&path!=='google/begin')try{channel?.postMessage('session-changed');}catch{}
     throw e;
    }
    if(!closed&&announcesChange(path,result))try{channel?.postMessage('session-changed');}catch{}
    if(closed||started!==epoch)throw Error('session_changed');
    return result;
   };
   if(MUTATIONS.has(path)&&typeof locks?.request==='function')return locks.request('smart-collection-session-v1',{mode:'exclusive'},perform);
   return perform();
  },
  close(){closed=true;epoch++;channel?.removeEventListener('message',listener);channel?.close();}
 });
}

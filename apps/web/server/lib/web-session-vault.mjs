import {handleKey,isOpaqueHandle,newHandle,WEB_SESSION_MAX_SECONDS,WebAuthError} from './web-auth-policy.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEMO='00000000-0000-4000-8000-000000000001';
export function validatedPair(p,now){
 if(!p||typeof p!=='object'||![p.userId,p.sessionId,p.refreshFamilyId].every(v=>typeof v==='string'&&UUID.test(v))||p.userId.toLowerCase()===DEMO||typeof p.accessToken!=='string'||p.accessToken.length>4096||!/^[-\w]+\.[-\w]+\.[-\w]+$/.test(p.accessToken)||!isOpaqueHandle(p.refreshToken))throw new WebAuthError(503);
 const expires=Date.parse(p.expiresAt),accessExpires=Date.parse(p.accessExpiresAt),confirmBy=Date.parse(p.confirmBy);
 if(![expires,accessExpires,confirmBy].every(Number.isFinite)||expires<=now||accessExpires<=now||accessExpires>expires||confirmBy>expires)throw new WebAuthError(503);
 return Object.freeze({userId:p.userId,sessionId:p.sessionId,refreshFamilyId:p.refreshFamilyId,accessToken:p.accessToken,refreshToken:p.refreshToken,expiresAt:p.expiresAt,accessExpiresAt:p.accessExpiresAt,confirmBy:p.confirmBy});
}
/** Preview, server-only, single process. No persistence or production fallback.
 * Caller must confirm the API pair with /me before issue/replace. */
export function createWebSessionVault({now=Date.now,maxSessions=100}={}){
 if(!Number.isSafeInteger(maxSessions)||maxSessions<1||maxSessions>1000)throw new WebAuthError(503);
 const entries=new Map();
 function live(key,entry){
  return entries.get(key)===entry&&entry.deadline>now()&&Date.parse(entry.pair.expiresAt)>now();
 }
 function requireLive(key,entry){
  if(!live(key,entry)){if(entries.get(key)===entry)entries.delete(key);throw new WebAuthError(401);}
 }
 function issue(confirmedPair){
  const at=now(),pair=validatedPair(confirmedPair,at);
  for(const [key,entry] of entries)if(!live(key,entry))entries.delete(key);
  if(entries.size>=maxSessions)throw new WebAuthError(503);
  const handle=newHandle(),key=handleKey(handle);
  if(entries.has(key))throw new WebAuthError(503);
  const maxAge=Math.floor(Math.min(WEB_SESSION_MAX_SECONDS*1000,Date.parse(pair.expiresAt)-at)/1000);
  if(maxAge<1)throw new WebAuthError(503);
  entries.set(key,{pair,deadline:at+maxAge*1000,tail:Promise.resolve()});
  return Object.freeze({handle,maxAge});
 }
 async function operate(handle,work){
  const key=handleKey(handle),entry=entries.get(key);
  if(!entry)throw new WebAuthError(401);
  const task=entry.tail.then(async()=>{
   requireLive(key,entry);
   let active=true,discarded=false;
   const access=Object.freeze({
    pair:entry.pair,
    replace(confirmedPair){
     if(!active||discarded)throw new WebAuthError(401);
     requireLive(key,entry);
     try{
      const next=validatedPair(confirmedPair,now()),old=entry.pair;
      if(next.userId!==old.userId||next.refreshFamilyId!==old.refreshFamilyId||next.sessionId===old.sessionId||next.refreshToken===old.refreshToken)throw new WebAuthError(503);
      entry.pair=next;
     }catch(e){entries.delete(key);discarded=true;throw e;}
    },
    discard(){
     if(!active)throw new WebAuthError(401);
     if(entries.get(key)===entry)entries.delete(key);
     discarded=true;
    }
   });
   try{
    const result=await work(access);
    if(!discarded)requireLive(key,entry);
    return result;
   }finally{active=false;}
  });
  entry.tail=task.then(()=>undefined,()=>undefined);
  return task;
 }
 return Object.freeze({issue,operate,discard:handle=>operate(handle,session=>session.discard())});
}

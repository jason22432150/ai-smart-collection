import {WebAuthError,newHandle,isOpaqueHandle} from './web-auth-policy.mjs';
export function linkEmailAddress(value){
 if(typeof value!=='string'||value.length>254)throw new WebAuthError(400);
 const email=value.trim().toLowerCase(),parts=email.split('@');
 if(parts.length!==2||!/^[\x21-\x7e]+$/.test(email))throw new WebAuthError(400);
 const [local,domain]=parts;
 if(!local||local.length>64||!(/^[a-z0-9!#$%&'*+\-/=?^_\x60{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_\x60{|}~]+)*$/).test(local))throw new WebAuthError(400);
 const labels=domain.split('.');
 if(labels.length<2||labels.some(x=>!(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/).test(x)))throw new WebAuthError(400);
 return email;
}
// Only accepted mail requests create a local continuation. All data is server memory.
export function createMailboxContinuations({now=Date.now,max=100}={}){
 const entries=new Map();
 const prune=()=>{for(const [k,v] of entries)if(v.expiresAt<=now())entries.delete(k);};
 return Object.freeze({
  discard(actor){entries.delete(actor.sessionKey);},
  issue(actor,email,expiresAt){
   prune();
   if(!Number.isSafeInteger(expiresAt)||expiresAt<=now()||(!entries.has(actor.sessionKey)&&entries.size>=max))throw new WebAuthError(503);
   const challengeId=newHandle();
   entries.set(actor.sessionKey,{...actor,email,expiresAt,challengeId});
   return challengeId;
  },
  read(actor,challengeId,email){
   prune();const v=entries.get(actor.sessionKey);
   if(!v||v.userId!==actor.userId||v.sessionId!==actor.sessionId||v.email!==email||!isOpaqueHandle(challengeId)||v.challengeId!==challengeId)throw new WebAuthError(409);
   return v;
  }
 });
}

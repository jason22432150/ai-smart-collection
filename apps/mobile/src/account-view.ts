import type {AccountSessionKey} from './auth-client';
import type {AccountBookmark} from './account-store';
/** Both user and exact session must match; a later login by the same user is stale. */
export function sameAccountSession(a:AccountSessionKey|null|undefined,b:AccountSessionKey|null|undefined):boolean{
 return !!a&&!!b&&a.userId===b.userId&&a.sessionId===b.sessionId;
}
/** Ignore superseded, cancelled or stale asynchronous list results. */
export function createCollectionReadGate(){
 let generation=0;
 return Object.freeze({
  begin:()=>++generation,
  cancel:()=>{generation++;},
  current:(ticket:number)=>ticket===generation,
  accepts:(ticket:number,expected:AccountSessionKey,current:AccountSessionKey|null|undefined)=>ticket===generation&&sameAccountSession(expected,current)
 });
}
export function bookmarkStatus(item:Pick<AccountBookmark,'state'|'errorMessage'>):string{
 if(item.state==='SYNCED')return '已同步至伺服器';
 switch(item.errorMessage){
  case 'NETWORK':return '待同步 · 網路未連線或逾時';
  case 'UNAUTHORIZED':return '待同步 · 需要重新登入';
  case 'CONFLICT':return '待同步 · 請求識別碼衝突';
  case 'UNAVAILABLE':return '待同步 · 伺服器暫不可用';
  default:return '已保存於手機 · 待同步';
 }
}

/** A stale callback cannot change another screen, even for the same owner. */
export function canAdoptSession(expected:AccountSessionKey,current:AccountSessionKey|null,next:AccountSessionKey,confirmed:AccountSessionKey|null|undefined):boolean{
 return sameAccountSession(expected,current)&&next.userId===expected.userId&&sameAccountSession(next,confirmed);
}

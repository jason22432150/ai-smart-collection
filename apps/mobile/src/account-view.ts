import type {AccountSessionKey} from './auth-client';
import type {AccountBookmark} from './account-store';
import type {DownloadContinuation} from './account-sync';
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

/** Never offer a cursor from a different account or earlier session. */
export function currentDownloadContinuation(session:AccountSessionKey|null,continuation:DownloadContinuation|null):DownloadContinuation|null{
 return continuation&&sameAccountSession(session,continuation.session)?continuation:null;
}
export function downloadMessage(result:{inserted:number;retained:number;pages:number;mayHaveMore:boolean;error:'NETWORK'|'UNAUTHORIZED'|'UNAVAILABLE'|null}):string{
 const count='本批下載：新增 '+result.inserted+' 筆，保留既有 '+result.retained+' 筆（'+result.pages+' 頁）。';
 if(result.error==='NETWORK')return count+' 網路中斷，已保存的收藏不會遺失；請稍後重試。';
 if(result.error==='UNAUTHORIZED')return count+' 登入已失效，請重新登入。';
 if(result.error==='UNAVAILABLE')return count+' 伺服器或分頁回應異常，請稍後重試或從第一頁重新下載。';
 return count+(result.mayHaveMore?' 尚有更多收藏，請按繼續下載。':' 已讀取至本次分頁末端。');
}

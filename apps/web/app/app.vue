<script setup>
import {createBrowserSessionCoordinator} from './lib/browser-session-coordinator.mjs';
const phase=ref('checking'),profile=ref(null),csrf=ref(''),email=ref(''),password=ref(''),message=ref(''),busy=ref(false);
const manualInvitation=ref(false),mode=ref('login'),invite=ref(''),proof=ref(''),username=ref(''),confirmPassword=ref('');
function clearEnrollment(){invite.value='';proof.value='';username.value='';password.value='';confirmPassword.value='';}
function chooseMode(next){if(busy.value)return;clearEnrollment();message.value='';mode.value=next;}
const bookmarks=ref([]),nextCursor=ref(null),bookmarkUrl=ref(''),bookmarkIntent=ref(''),bookmarkLoaded=ref(false);
const devices=ref([]),deviceCursor=ref(null),devicesLoaded=ref(false),currentPassword=ref(''),newPassword=ref(''),confirmNewPassword=ref(''),unlinkPassword=ref(''),linkPassword=ref(''),linkReturned=ref(false),unlinkEmailReturned=ref(false),linkEmailTarget=ref(''),emailReturned=ref(false),mailChallenge=ref(null),mailProof=ref(''),mailPassword=ref(''),mailConfirm=ref('');
function clearMailLink(){linkEmailTarget.value='';emailReturned.value=false;mailChallenge.value=null;mailProof.value='';mailPassword.value='';mailConfirm.value='';}
function clearSecurity(){unlinkEmailReturned.value=false;clearMailLink();linkPassword.value='';linkReturned.value=false;unlinkPassword.value='';devices.value=[];deviceCursor.value=null;devicesLoaded.value=false;currentPassword.value='';newPassword.value='';confirmNewPassword.value='';}
const sourceBookmark=ref(null),sourceVersions=ref([]),sourceCursor=ref(null),sourceArticle=ref(null),sourceTask=ref(null),sourceNotice=ref(''),sourceLoaded=ref(false);
const aiJob=ref(null),aiModel=ref(''),aiConsent=ref(false),aiStorageConsent=ref(false),aiPending=ref(null);
const aiJobLabels={AWAITING_APPROVAL:'等待授權',APPROVED:'已授權',RUNNING:'AI 分析中',COMPLETED:'分析完成',FAILED:'分析失敗',EXPIRED:'任務已過期',REVOKED:'授權已撤銷'};
const aiJobActive=['AWAITING_APPROVAL','APPROVED','RUNNING'];
const sourceAnalyses=ref([]),sourceAnalysisId=ref(null),sourceAnalysisLoaded=ref(false);
const aiCategories={TECHNOLOGY:'科技',SCIENCE:'科學',BUSINESS:'商業',HEALTH:'健康',EDUCATION:'教育',CULTURE:'文化',LIFESTYLE:'生活',OTHER:'其他'};
let sourceEpoch=0,pendingSource=null,sourceExpiryTimer=null,analysisExpiryTimer=null;
const sourceStatuses={AWAITING_POLICY:'等待授權',POLICY_REVIEW:'權限審查中',FETCH_LEASE:'擷取文章中',RETRY_WAIT:'等待重新擷取',VALIDATED:'傳輸驗證完成（未保存）',CAPTURED:'文章保存完成',POLICY_DENIED:'權限不足',FAILED:'擷取失敗',CANCELLED:'任務取消'};
const activeSourceStatuses=['AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','RETRY_WAIT'];
function clearAnalyses(){clearTimeout(analysisExpiryTimer);analysisExpiryTimer=null;sourceAnalyses.value=[];sourceAnalysisId.value=null;sourceAnalysisLoaded.value=false;}
function clearSource(){
 aiJob.value=null;aiPending.value=null;aiModel.value='';aiConsent.value=false;aiStorageConsent.value=false;
 clearAnalyses();
 sourceEpoch++;clearTimeout(sourceExpiryTimer);sourceExpiryTimer=null;
 sourceBookmark.value=null;sourceVersions.value=[];sourceCursor.value=null;sourceArticle.value=null;sourceTask.value=null;sourceNotice.value='';sourceLoaded.value=false;pendingSource=null;
}
function clearArticle(){
 aiConsent.value=false;aiStorageConsent.value=false;
 clearAnalyses();
 clearTimeout(sourceExpiryTimer);sourceExpiryTimer=null;sourceArticle.value=null;
}
function sourceLive(epoch){return mounted&&phase.value==='signedIn'&&epoch===sourceEpoch&&document.visibilityState==='visible';}
function sourceFailure(result){
 clearArticle();
 if(result.status===401||result.status===403){collectionFailure(result);return;}
 if(result.status===404){sourceVersions.value=[];sourceCursor.value=null;sourceLoaded.value=false;sourceNotice.value='資料不存在、已過期、權限已變更，或文章功能尚未啟用。請重新載入。';}
 else if(result.status===400)sourceNotice.value='操作資料無效，請重新選擇收藏。';
 else sourceNotice.value='目前無法確認操作結果，請手動重試。';
}
async function sourceCall(path,body){
 const epoch=sourceEpoch;
 let result;
 try{result=await call('source/'+path,body,csrf.value);}
 catch{if(sourceLive(epoch)){clearArticle();sourceNotice.value='連線中斷，無法確認操作結果。請手動重試。';}return null;}
 if(!sourceLive(epoch))return null;
 if(result.status!==200){sourceFailure(result);return null;}
 return result.data;
}
async function readSourceVersions(after=null){
 const bookmarkId=sourceBookmark.value?.id;if(!bookmarkId)return;
 clearArticle();sourceNotice.value='';
 const data=await sourceCall('snapshots',{bookmarkId,after});
 if(!data)return;
 if(data.bookmarkId!==bookmarkId||!Array.isArray(data.data))throw Error('invalid_source_page');
 const previous=after===null?[]:sourceVersions.value;
 const ids=new Set(previous.map(v=>v.snapshotId));
 if(data.data.some(v=>ids.has(v.snapshotId))){sourceVersions.value=[];sourceCursor.value=null;sourceLoaded.value=false;sourceNotice.value='版本清單已變更，請重新載入。';return;}
 sourceVersions.value=[...previous,...data.data];sourceCursor.value=data.nextCursor;sourceLoaded.value=true;
}
const openSource=item=>run(async()=>{
 clearSource();sourceBookmark.value={id:item.id,url:item.canonicalUrl};await readSourceVersions();
});
const reloadSource=()=>run(()=>readSourceVersions());
const moreSource=()=>run(async()=>{if(sourceCursor.value)await readSourceVersions(sourceCursor.value);});
const readSource=item=>run(async()=>{
 const bookmarkId=sourceBookmark.value?.id;if(!bookmarkId)return;
 clearArticle();sourceNotice.value='';
 const data=await sourceCall('snapshot',{bookmarkId,snapshotId:item.snapshotId});
 if(!data)return;
 if(data.bookmarkId!==bookmarkId||data.snapshotId!==item.snapshotId||data.contentTrust!=='UNTRUSTED_SOURCE')throw Error('invalid_source_detail');
 const remaining=Date.parse(data.retentionUntil)-Date.now();
 if(!Number.isFinite(remaining)||remaining<=0){sourceNotice.value='文章已過期，請重新載入。';return;}
 sourceArticle.value=data;
 sourceExpiryTimer=setTimeout(()=>{clearArticle();sourceNotice.value='閱讀權限需重新確認，請再次開啟文章。';},Math.min(remaining,60000));
});
async function readSourceAnalyses(){
 const bookmarkId=sourceBookmark.value?.id,snapshotId=sourceArticle.value?.snapshotId;
 if(!bookmarkId||!snapshotId)return;
 clearAnalyses();sourceNotice.value='';
 const data=await sourceCall('analyses',{bookmarkId,snapshotId});
 if(!data||sourceArticle.value?.snapshotId!==snapshotId)return;
 if(data.bookmarkId!==bookmarkId||data.snapshotId!==snapshotId||data.accessScope!=='PRIVATE'||data.sharingAuthorized!==false||!Array.isArray(data.data))throw Error('invalid_analysis_page');
 const remaining=Math.min(Date.parse(sourceArticle.value.retentionUntil),...data.data.map(v=>Date.parse(v.retentionUntil)))-Date.now();
 if(!Number.isFinite(remaining)||remaining<=0){sourceNotice.value='分析結果已過期，請重新讀取文章。';return;}
 sourceAnalyses.value=data.data;sourceAnalysisId.value=data.data[0]?.analysisId??null;sourceAnalysisLoaded.value=true;
 analysisExpiryTimer=setTimeout(()=>{clearAnalyses();sourceNotice.value='分析閱讀權限需重新確認。';},Math.min(remaining,60000));
}
const loadSourceAnalyses=()=>run(readSourceAnalyses);
const submitAiJob=()=>run(async()=>{
 const bookmarkId=sourceBookmark.value?.id,snapshotId=sourceArticle.value?.snapshotId,model=aiModel.value.trim();
 if(!bookmarkId||!snapshotId||sourceArticle.value.coverage!=='PARTIAL'||!aiConsent.value||!aiStorageConsent.value||!(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/).test(model)||/[\r\n]/.test(model))return;
 if(aiJob.value&&aiJobActive.includes(aiJob.value.status)&&Date.parse(aiJob.value.expiresAt)>Date.now())return;
 if(aiPending.value&&(aiPending.value.snapshotId!==snapshotId||aiPending.value.model!==model)){sourceNotice.value='前次提交結果不明，請使用原文章版本及模型重試。';return;}
 if(!aiPending.value)aiPending.value={bookmarkId,snapshotId,requestId:crypto.randomUUID(),provider:'local-openai',model,consent:'EXPLICIT_AI_ANALYSIS_PERMISSION',resultConsent:'EXPLICIT_AI_RESULT_STORAGE_PERMISSION'};
 const input=aiPending.value;
 const data=await sourceCall('analysis-jobs',input);
 if(!data)return;
 if(data.bookmarkId!==bookmarkId||data.snapshotId!==snapshotId||data.model!==model||data.provider!=='local-openai'||!Object.hasOwn(aiJobLabels,data.status))throw Error('invalid_ai_job');
 aiPending.value=null;aiJob.value=data;aiConsent.value=false;aiStorageConsent.value=false;
 sourceNotice.value='已提交 AI 分析任務，仍需獨立授權與模型服務。';
 if(data.status==='COMPLETED'&&sourceArticle.value?.snapshotId===snapshotId)await readSourceAnalyses();
});
const refreshAiJob=()=>run(async()=>{
 const job=aiJob.value;if(!job)return;
 const data=await sourceCall('analysis-job',{bookmarkId:job.bookmarkId,snapshotId:job.snapshotId,jobId:job.jobId});
 if(!data)return;
 if(data.jobId!==job.jobId||data.bookmarkId!==job.bookmarkId||data.snapshotId!==job.snapshotId||data.model!==job.model||data.provider!==job.provider||!Object.hasOwn(aiJobLabels,data.status))throw Error('invalid_ai_job_status');
 aiJob.value=data;
 if(data.status==='COMPLETED'){
  if(sourceArticle.value?.snapshotId===job.snapshotId)await readSourceAnalyses();
  else sourceNotice.value='分析已完成，請重新閱讀原文章版本並載入 AI 分析。';
 }
});
const requestSource=operation=>run(async()=>{
 const bookmarkId=sourceBookmark.value?.id;if(!bookmarkId)return;
 if(sourceTask.value&&activeSourceStatuses.includes(sourceTask.value.status)&&Date.parse(sourceTask.value.expiresAt)>Date.now())return;
 const label=operation==='REFRESH_SOURCE'?'重新擷取':'擷取';
 if(!window.confirm('確認'+label+'此收藏的文章？提交任務不代表已獲得來源讀取或保存權限。'))return;
 if(!pendingSource||pendingSource.bookmarkId!==bookmarkId||pendingSource.operation!==operation){
  pendingSource={bookmarkId,requestId:crypto.randomUUID(),operation,consent:operation==='REFRESH_SOURCE'?'EXPLICIT_REFRESH_PERMISSION':'INITIAL_CAPTURE_PERMISSION'};
 }
 const data=await sourceCall('tasks',pendingSource);
 if(!data)return;
 pendingSource=null;sourceTask.value={...data,operation};sourceNotice.value='已提交任務；須等待授權及擷取服務處理。';
});
const refreshSourceTask=()=>run(async()=>{
 const bookmarkId=sourceBookmark.value?.id,jobId=sourceTask.value?.jobId;
 if(!bookmarkId||!jobId)return;
 if(Date.parse(sourceTask.value.expiresAt)<=Date.now()){sourceTask.value=null;sourceNotice.value='任務已過期；可重新確認版本或建立新任務。';return;}
 const data=await sourceCall('task',{bookmarkId,jobId});
 if(!data)return;
 sourceTask.value=data;
 if(data.status==='CAPTURED')await readSourceVersions();
});
let pendingSave=null;
function clearBookmarks(){clearSource();clearSecurity();bookmarks.value=[];nextCursor.value=null;bookmarkUrl.value='';bookmarkIntent.value='';bookmarkLoaded.value=false;pendingSave=null;}
let mounted=false,coordinator=null,needsRecheck=false,needsVisibleRecheck=false;
async function call(path,body,token=''){
 const send=async()=>{
 const response=await fetch('/api/web/'+path,{
  method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
  headers:{'X-Smart-Collection-Web':'1',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-CSRF-Token':token}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 });
 const data=await response.json();
 return {status:response.status,data};
 };
 return coordinator?coordinator.execute(path,send):send();
}
function signedOut(){clearBookmarks();profile.value=null;csrf.value='';clearEnrollment();mode.value='login';phase.value='anonymous';}
function accept(data){
 if(!data?.profile||typeof data.csrfToken!=='string')throw Error('invalid_response');
 clearEnrollment();clearBookmarks();profile.value=data.profile;csrf.value=data.csrfToken;phase.value='signedIn';
}
async function run(task){
 if(busy.value)return;
 busy.value=true;message.value='';
 try{await task();}
 catch{if(mounted){clearBookmarks();clearEnrollment();profile.value=null;csrf.value='';phase.value='recovery';message.value='目前無法確認登入狀態，請重新檢查。';}}
 finally{if(mounted){busy.value=false;if(needsRecheck){needsRecheck=false;needsVisibleRecheck=false;void check();}else if(needsVisibleRecheck){needsVisibleRecheck=false;recheckVisible();}}}
}
const check=()=>run(async()=>{
 clearBookmarks();phase.value='checking';profile.value=null;csrf.value='';
 const result=await call('session');
 if(!mounted)return;
 manualInvitation.value=result.data?.manualInvitation===true;
 if(result.status===200)accept(result.data);
 else if(result.status===401)signedOut();
 else{phase.value='recovery';message.value=result.status===404?'Web 登入尚未啟用。':'目前無法確認登入狀態。';}
});
function peerChanged(){
 if(!mounted)return;
 clearBookmarks();clearEnrollment();profile.value=null;csrf.value='';phase.value='checking';
 if(busy.value)needsRecheck=true;else void check();
}
function recheckVisible(){
 if(document.visibilityState!=='visible'){clearSource();return;}
 if(!mounted||phase.value!=='signedIn')return;
 clearArticle();
 if(busy.value){needsVisibleRecheck=true;return;}
 void run(async()=>{
  const previous=profile.value?.userId,token=csrf.value;
  phase.value='checking';
  const result=await call('session');
  if(!mounted)return;
  if(result.status===200){
   if(result.data?.profile?.userId===previous&&result.data.csrfToken===token){profile.value=result.data.profile;phase.value='signedIn';}
   else accept(result.data);
  }else if(result.status===401)signedOut();
  else{clearBookmarks();clearEnrollment();profile.value=null;csrf.value='';phase.value='recovery';message.value='無法確認目前登入狀態。';}
 });
}
function onPageShow(event){if(event.persisted)recheckVisible();}
const login=()=>run(async()=>{
 const secret=password.value;password.value='';
 const result=await call('login',{email:email.value.trim(),password:secret});
 if(!mounted)return;
 if(result.status===200){accept(result.data);email.value='';}
 else if(result.status===401){signedOut();message.value='登入失敗，請確認 Email、密碼及受邀資格。';}
 else{phase.value='recovery';message.value=result.status===409?'瀏覽器已有登入，請重新確認。':'目前無法完成登入。';}
});
async function enrollment(path,body,success,expected){
 const result=await call(path,body);
 if(!mounted)return;
 if(result.status===expected&&result.data.accepted===true&&((path!=='invite-activate'&&path!=='password-reset')||result.data.requiresLogin===true)){
  if(path==='invite-activate'||path==='password-reset'){signedOut();message.value=success;return;}
  message.value=success;
 }else if(result.status===409){clearEnrollment();phase.value='recovery';message.value='瀏覽器已有登入，請重新確認。';}
 else message.value=result.status===401?'資料無效、已過期或不符合安全規則。請確認後再操作。':'目前無法完成操作；請勿連續重送。';
}
const requestInvite=()=>run(()=>enrollment('invite-request',{email:email.value.trim(),invitationToken:invite.value.trim()},'驗證信已接受寄送，請查閱信箱；不代表已送達。',202));
const activate=()=>run(async()=>{
 if(password.value!==confirmPassword.value){message.value='兩次密碼不一致。';return;}
 const body={email:email.value.trim(),invitationToken:invite.value.trim(),...(manualInvitation.value?{}:{verificationToken:proof.value.trim()}),username:username.value.trim(),password:password.value};
 password.value='';confirmPassword.value='';proof.value='';
 await enrollment('invite-activate',body,'帳號已啟用，請使用 Email 與密碼登入。',200);
});
const forgot=()=>run(()=>enrollment('password-forgot',{email:email.value.trim()},'若帳號符合條件，系統將安排寄送重設信。請查閱信箱。',202));
const reset=()=>run(async()=>{
 if(password.value!==confirmPassword.value){message.value='兩次密碼不一致。';return;}
 const body={resetToken:proof.value.trim(),password:password.value};
 password.value='';confirmPassword.value='';proof.value='';
 await enrollment('password-reset',body,'密碼已重設，舊登入已撤銷。請重新登入。',200);
});
const googleBegin=()=>run(async()=>{
 const token=invite.value.trim();clearEnrollment();
 const result=await call('google/begin',token?{invitationToken:token}:{});
 if(!mounted)return;
 if(result.status===200&&typeof result.data.authorizationUrl==='string'){
  const url=new URL(result.data.authorizationUrl);
  if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||url.username||url.password||url.hash)throw Error('invalid_google_url');
  window.location.assign(url.href);return;
 }
 if(result.status===409){phase.value='recovery';message.value='瀏覽器已有登入，請重新確認。';}
 else message.value=result.status===404?'Google 登入尚未啟用。':'無法開始 Google 登入，請稍後重試。';
});
const googleFinish=()=>run(async()=>{
 const result=await call('google/finish',{});
 if(!mounted)return;
 if(result.status===200){accept(result.data);return;}
 // Reconcile the current cookie after failure or an existing-account collision.
 const current=await call('session');
 if(!mounted)return;
 if(current.status===200)accept(current.data);
 else if(current.status===401)signedOut();
 else phase.value='recovery';
 message.value='Google 登入未完成，請確認邀請資格或重新開始。';
});
function collectionFailure(result){
 if(result.status===401){signedOut();message.value='登入已失效，請重新登入。';}
 else if(result.status===403){clearBookmarks();profile.value=null;csrf.value='';phase.value='recovery';message.value='登入狀態已變更，請重新確認。';}
 else if(result.status===400){message.value='網址或分頁資料無效，請確認輸入或重新載入。';}
 else if(result.status===409){pendingSave=null;message.value='收藏請求衝突，請重新載入後再操作。';}
 else message.value='目前無法確認收藏操作結果，請稍後手動重試。';
}
async function readBookmarks(after=null){
 const result=await call('bookmarks/list',{after},csrf.value);
 if(!mounted)return;
 if(result.status!==200){collectionFailure(result);return;}
 const {data,nextCursor:cursor}=result.data;
 if(!Array.isArray(data)||(cursor!==null&&typeof cursor!=='string'))throw Error('invalid_bookmark_page');
 if(after===null)bookmarks.value=data;
 else{
  const known=new Set(bookmarks.value.map(v=>v.id));
  if(data.some(v=>known.has(v.id))){message.value='分頁資料已變更，請重新載入。';nextCursor.value=null;return;}
  bookmarks.value=[...bookmarks.value,...data];
 }
 nextCursor.value=cursor;bookmarkLoaded.value=true;
}
const loadBookmarks=()=>run(()=>readBookmarks());
const moreBookmarks=()=>run(async()=>{if(nextCursor.value)await readBookmarks(nextCursor.value);});
function newRequestId(){
 const bytes=crypto.getRandomValues(new Uint8Array(32));
 return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
const saveBookmark=()=>run(async()=>{
 const url=bookmarkUrl.value.trim(),intent=bookmarkIntent.value.trim();
 if(!url)return;
 if(!pendingSave||pendingSave.url!==url||pendingSave.intent!==intent)pendingSave={url,intent,clientRequestId:newRequestId()};
 // No automatic retry. Preserve the same request ID for an explicit retry.
 let result;
 try{result=await call('bookmarks/create',pendingSave,csrf.value);}
 catch{if(mounted)message.value='無法確認是否已保存，請保持原輸入並手動重試。';return;}
 if(!mounted)return;
 if(result.status!==200){collectionFailure(result);return;}
 const saved=result.data;
 pendingSave=null;bookmarkUrl.value='';bookmarkIntent.value='';
 message.value=saved.alreadySaved?'此網址已存在，未重複新增。':'已保存至伺服器收藏。';
 // Reload newest page only; no optimistic display of an unconfirmed record.
 try{await readBookmarks();}catch{if(mounted)message.value+=' 收藏列表尚未更新，請重新載入。';}
});
function securityFailure(result){
 if(result.status===401){signedOut();message.value='登入或安全驗證失效，請重新登入。';}
 else if(result.status===403){clearBookmarks();profile.value=null;csrf.value='';phase.value='recovery';message.value='登入狀態已變更，請重新確認。';}
 else if(result.status===400)message.value='安全操作資料無效，請確認後再試。';
 else message.value='目前無法確認安全操作結果，請重新檢查裝置清單。';
}
async function readDevices(after=null){
 const result=await call('security/devices',{after},csrf.value);
 if(!mounted)return;
 if(result.status!==200){securityFailure(result);return;}
 const {items,nextCursor:cursor}=result.data;
 if(!Array.isArray(items)||(cursor!==null&&typeof cursor!=='string'))throw Error('invalid_devices');
 if(after===null)devices.value=items;
 else{
  const known=new Set(devices.value.map(v=>v.familyId));
  if(items.some(v=>known.has(v.familyId))){deviceCursor.value=null;message.value='裝置清單已變動，請重新載入。';return;}
  devices.value=[...devices.value,...items];
 }
 deviceCursor.value=cursor;devicesLoaded.value=true;
}
const loadDevices=()=>run(()=>readDevices());
const moreDevices=()=>run(async()=>{if(deviceCursor.value)await readDevices(deviceCursor.value);});
const revokeDevice=item=>run(async()=>{
 if(item.current||!devices.value.some(v=>v.familyId===item.familyId&&!v.current))return;
 if(!window.confirm('確定撤銷這個登入裝置？該裝置將需要重新登入。'))return;
 const result=await call('security/revoke',{familyId:item.familyId},csrf.value);
 if(!mounted)return;
 if(result.status!==200||result.data.accepted!==true){securityFailure(result);return;}
 devices.value=devices.value.filter(v=>v.familyId!==item.familyId);
 message.value='撤銷請求已完成，正在重新確認裝置清單。';
 await readDevices();
});
async function finishSecurity(path,body,success,uncertain){
 let result;
 try{result=await call(path,body,csrf.value);}
 catch{
  if(mounted){clearBookmarks();profile.value=null;csrf.value='';phase.value='recovery';message.value=uncertain+' 請重新確認登入狀態。';}
  return;
 }
 if(!mounted)return;
 if(result.data?.signedOut===true){
  signedOut();message.value=result.status===200&&result.data.remoteConfirmed===true?success:uncertain+' 請重新登入。';
 }else securityFailure(result);
}
const logoutAll=()=>run(async()=>{
 if(!window.confirm('確定登出所有裝置（包含目前瀏覽器）？'))return;
 await finishSecurity('security/logout-all',{},'所有登入裝置已撤銷，請重新登入。','無法確認所有遠端裝置均已撤銷。');
});
const changePassword=()=>run(async()=>{
 if(!profile.value?.providers.includes('EMAIL'))return;
 if(!currentPassword.value||!newPassword.value||newPassword.value!==confirmNewPassword.value||currentPassword.value===newPassword.value){message.value='請確認目前密碼、新密碼及二次輸入，新密碼不可與目前密碼相同。';return;}
 if(!window.confirm('確定變更密碼？成功後所有裝置都需要重新登入。'))return;
 const body={currentPassword:currentPassword.value,newPassword:newPassword.value};
 currentPassword.value='';newPassword.value='';confirmNewPassword.value='';
 await finishSecurity('security/password-change',body,'密碼已變更，所有登入裝置已撤銷。請使用新密碼登入。','未確認密碼變更成功，可能遭拒絕或網路中斷。');
});
const linkGoogle=()=>run(async()=>{
 if(!profile.value?.providers.includes('EMAIL')||profile.value.providers.includes('GOOGLE')||!linkPassword.value)return;
 const password=linkPassword.value;linkPassword.value='';linkReturned.value=false;
 const result=await call('security/link-google/begin',{password},csrf.value);
 if(!mounted)return;
 if(result.status===200&&typeof result.data.authorizationUrl==='string'){
  const url=new URL(result.data.authorizationUrl);
  if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||url.username||url.password||url.hash||url.searchParams.get('redirect_uri')!==window.location.origin+'/api/web/security/link-google/callback')throw Error('invalid_google_link_url');
  window.location.assign(url.href);return;
 }
 if(result.status===401){message.value='密碼或登入驗證未通過，請重新確認登入狀態。';}
 else if(result.status===404)message.value='Google 帳號連結尚未啟用。';
 else securityFailure(result);
});
const finishLinkGoogle=()=>run(async()=>{
 if(!linkReturned.value||!profile.value?.providers.includes('EMAIL')||profile.value.providers.includes('GOOGLE'))return;
 if(!window.confirm('確定將剛才授權的 Google 帳號連結至目前帳號？成功後所有裝置需要重新登入。'))return;
 linkReturned.value=false;
 const result=await call('security/link-google/finish',{},csrf.value);
 if(!mounted)return;
 if(result.data?.signedOut===true){
  signedOut();message.value=result.status===200&&result.data.remoteConfirmed===true?'Google 帳號已連結，請重新登入。':'未確認 Google 連結成功，請重新登入後檢查。';
 }else if(result.status===200&&result.data.cancelled===true)message.value='已取消 Google 授權，登入狀態不變。';
 else if(result.status===409)message.value='原授權已過期或登入狀態已變更，請重新開始。';
 else securityFailure(result);
});
const beginLinkEmail=()=>run(async()=>{
 if(!profile.value?.providers.includes('GOOGLE')||profile.value.providers.includes('EMAIL'))return;
 const email=linkEmailTarget.value.trim();if(!email)return;
 clearMailLink();
 const result=await call('security/link-email/begin',{email},csrf.value);
 if(!mounted)return;
 if(result.status===200&&typeof result.data.authorizationUrl==='string'){
  const url=new URL(result.data.authorizationUrl);
  if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||url.username||url.password||url.hash||url.searchParams.get('redirect_uri')!==window.location.origin+'/api/web/security/link-email/callback')throw Error('invalid_email_link_url');
  window.location.assign(url.href);return;
 }
 if(result.status===404)message.value='Email 連結尚未啟用。';else securityFailure(result);
});
const requestLinkEmail=()=>run(async()=>{
 if(!emailReturned.value||!profile.value?.providers.includes('GOOGLE')||profile.value.providers.includes('EMAIL'))return;
 emailReturned.value=false;
 const result=await call('security/link-email/request',{},csrf.value);
 if(!mounted)return;
 if(result.status===202&&result.data.accepted===true&&typeof result.data.email==='string'&&typeof result.data.challengeId==='string'){
  mailChallenge.value={email:result.data.email,challengeId:result.data.challengeId};message.value='驗證信已接受寄送，請查閱信箱。';
 }else if(result.data?.cancelled===true)message.value='已取消 Google 授權。';
 else if(result.status===409)message.value='原授權已過期或登入狀態已變更，請重新開始。';
 else message.value='無法確認驗證信寄送，請重新開始，不要連續重送。';
});
const activateLinkEmail=()=>run(async()=>{
 if(!mailChallenge.value||!profile.value?.providers.includes('GOOGLE')||profile.value.providers.includes('EMAIL'))return;
 if(!mailProof.value.trim()||!mailPassword.value||mailPassword.value!==mailConfirm.value){message.value='請確認驗證碼與兩次新密碼。';return;}
 if(!window.confirm('確定新增 Email 登入方式？成功後所有裝置需要重新登入。'))return;
 const body={...mailChallenge.value,verificationToken:mailProof.value.trim(),password:mailPassword.value};
 mailProof.value='';mailPassword.value='';mailConfirm.value='';
 const result=await call('security/link-email/activate',body,csrf.value);
 if(!mounted)return;
 if(result.data?.signedOut===true){
  signedOut();message.value=result.status===200&&result.data.remoteConfirmed===true?'Email 登入方式已新增，請重新登入。':'未確認 Email 連結成功，請重新登入後檢查。';
 }else if(result.status===401&&result.data.error==='verification_rejected')message.value='驗證碼或密碼未通過，請確認後手動重試。';
 else if(result.status===409){clearMailLink();message.value='驗證已過期或登入狀態已變更，請重新開始。';}
 else securityFailure(result);
});
const beginUnlinkEmail=()=>run(async()=>{
 if(!profile.value?.providers.includes('EMAIL')||!profile.value.providers.includes('GOOGLE'))return;
 unlinkEmailReturned.value=false;
 const result=await call('security/unlink-email/begin',{},csrf.value);
 if(!mounted)return;
 if(result.status===200&&typeof result.data.authorizationUrl==='string'){
  const url=new URL(result.data.authorizationUrl);
  if(url.origin!=='https://accounts.google.com'||url.pathname!=='/o/oauth2/v2/auth'||url.username||url.password||url.hash||url.searchParams.get('redirect_uri')!==window.location.origin+'/api/web/security/unlink-email/callback')throw Error('invalid_unlink_email_url');
  window.location.assign(url.href);return;
 }
 if(result.status===404)message.value='解除 Email 連結尚未啟用。';else securityFailure(result);
});
const finishUnlinkEmail=()=>run(async()=>{
 if(!unlinkEmailReturned.value||!profile.value?.providers.includes('EMAIL')||!profile.value.providers.includes('GOOGLE'))return;
 if(!window.confirm('確定解除 Email 登入？收藏仍保留，但之後只能使用已連結的 Google 帳號，所有裝置須重新登入。'))return;
 unlinkEmailReturned.value=false;
 const result=await call('security/unlink-email/finish',{},csrf.value);
 if(!mounted)return;
 if(result.data?.signedOut===true){
  signedOut();message.value=result.status===200&&result.data.remoteConfirmed===true?'Email 登入已解除，請使用 Google 重新登入。':'未確認 Email 解除連結成功，請重新登入後檢查。';
 }else if(result.status===200&&result.data.cancelled===true)message.value='已取消 Google 授權，登入狀態不變。';
 else if(result.status===409)message.value='原授權已過期或登入狀態已變更，請重新開始。';
 else securityFailure(result);
});
const unlinkGoogle=()=>run(async()=>{
 if(!profile.value?.providers.includes('EMAIL')||!profile.value.providers.includes('GOOGLE')||!unlinkPassword.value)return;
 if(!window.confirm('確定解除 Google 登入？收藏仍會保留，所有裝置須重新登入；之後請使用 Email 與密碼。'))return;
 const password=unlinkPassword.value;unlinkPassword.value='';
 await finishSecurity('security/unlink-google',{password},'Google 登入已解除，請使用 Email 與密碼重新登入。','未確認 Google 登入解除成功，可能遭拒絕或網路中斷。');
});
const logout=()=>run(async()=>{
 clearBookmarks();const result=await call('logout',{},csrf.value);
 if(!mounted)return;
 if(result.status===200&&result.data.signedOut===true){
  signedOut();message.value=result.data.remoteRevoked?'已登出。':'本機 Web Session 已失效，無法確認遠端撤銷。';
 }else if(result.status===401)signedOut();
 else{phase.value='recovery';profile.value=null;csrf.value='';message.value='無法確認登出結果，請重新檢查。';}
});
onMounted(()=>{
 mounted=true;
 let channel;try{if(typeof BroadcastChannel==='function')channel=new BroadcastChannel('smart-collection-session-v1');}catch{}
 coordinator=createBrowserSessionCoordinator({locks:navigator.locks,channel,onChange:peerChanged});
 window.addEventListener('focus',recheckVisible);window.addEventListener('pageshow',onPageShow);document.addEventListener('visibilitychange',recheckVisible);
 const url=new URL(window.location.href),returned=url.searchParams.get('google'),link=url.searchParams.get('linkGoogle'),mail=url.searchParams.get('linkEmail'),unlink=url.searchParams.get('unlinkEmail');
 if(url.hash.startsWith('#activate=')){
  // Strip the bearer secret before any request; never auto-submit on GET.
  const match=/^#activate=([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(url.hash);
  window.history.replaceState(window.history.state,'',url.pathname);
  void check().then(()=>{
   if(!mounted)return;
   if(phase.value==='signedIn'){message.value='請先登出，再重新開啟私人啟用連結。';return;}
   if(phase.value!=='anonymous')return;
   if(!manualInvitation.value||!match){message.value='私人啟用連結無效或管理者尚未啟用此功能。';return;}
   mode.value='invite';invite.value=match[1];
  });return;
 }
 if(unlink==='return'||unlink==='failed'){
  window.history.replaceState(window.history.state,'',url.pathname);
  void check().then(()=>{
   if(!mounted)return;
   if(unlink==='return'&&phase.value==='signedIn'&&profile.value?.providers.includes('EMAIL')&&profile.value.providers.includes('GOOGLE')){unlinkEmailReturned.value=true;message.value='已返回 Google 授權流程，請確認是否解除 Email 登入。';}
   else message.value='解除 Email 連結未完成，請重新開始。';
  });return;
 }
 if(mail==='return'||mail==='failed'){
  window.history.replaceState(window.history.state,'',url.pathname);
  void check().then(()=>{
   if(!mounted)return;
   if(mail==='return'&&phase.value==='signedIn'&&profile.value?.providers.includes('GOOGLE')&&!profile.value.providers.includes('EMAIL')){emailReturned.value=true;message.value='已返回 Google 授權流程，請確認寄送 Email 驗證信。';}
   else message.value='Email 連結未完成，請重新開始。';
  });return;
 }
 if(link==='return'||link==='failed'){
  window.history.replaceState(window.history.state,'',url.pathname);
  void check().then(()=>{
   if(!mounted)return;
   if(link==='return'&&phase.value==='signedIn'&&profile.value?.providers.includes('EMAIL')&&!profile.value.providers.includes('GOOGLE')){
    linkReturned.value=true;message.value='已返回 Google 授權流程，請確認是否完成帳號連結。';
   }else message.value='Google 連結未完成，請重新開始。';
  });
  return;
 }
 if(returned==='return'||returned==='failed'){
  // Only a fixed non-secret result marker is removed, never OAuth code/state.
  window.history.replaceState(window.history.state,'',url.pathname);
  if(returned==='return'){void googleFinish();return;}
 }
 if(returned==='failed'){
  void check().then(()=>{if(mounted&&phase.value==='anonymous')message.value='Google 授權已失效或未完成，請重新開始。';});
  return;
 }
 void check();
});
onBeforeUnmount(()=>{mounted=false;coordinator?.close();window.removeEventListener('focus',recheckVisible);window.removeEventListener('pageshow',onPageShow);document.removeEventListener('visibilitychange',recheckVisible);clearBookmarks();clearEnrollment();csrf.value='';profile.value=null;});
</script>

<template>
 <main class="shell">
  <section class="card">
   <header><p class="eyebrow">AI SMART COLLECTION</p><h1>智慧收藏</h1><p class="muted">私人受邀帳號 · 智慧收藏</p></header>
   <p v-if="phase==='checking'" role="status">正在確認登入狀態…</p>
   <form v-if="phase==='anonymous' && mode==='login'" @submit.prevent="login">
    <label for="email">Email</label><input id="email" v-model="email" type="email" autocomplete="username" required maxlength="254" :disabled="busy">
    <label for="password">密碼</label><input id="password" v-model="password" type="password" autocomplete="current-password" required maxlength="512" :disabled="busy">
    <button type="submit" :disabled="busy || !email.trim() || !password">{{ busy?'登入中…':'登入' }}</button>
    <p class="muted">僅已獲邀並啟用的帳號可登入；沒有公開註冊。</p>
    <button v-if="!manualInvitation" type="button" class="secondary" :disabled="busy" @click="chooseMode('google')">使用 Google 登入</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('invite')">使用私人邀請</button>
    <button v-if="!manualInvitation" type="button" class="secondary" :disabled="busy" @click="chooseMode('forgot')">忘記密碼</button>
   </form>
   <form v-if="phase==='anonymous' && mode==='google'" @submit.prevent="googleBegin">
    <h2>Google 登入</h2>
    <p class="muted">首次使用須持有 Google 專用私人邀請碼；已連結的帳號可留空。</p>
    <label for="google-invite">私人邀請碼（選填）</label><input id="google-invite" v-model="invite" type="password" autocomplete="off" maxlength="43" :disabled="busy">
    <button type="submit" :disabled="busy">前往 Google</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('login')">返回登入</button>
   </form>
   <form v-if="phase==='anonymous' && mode==='invite'" @submit.prevent="activate">
    <h2>受邀啟用帳號</h2>
    <p v-if="manualInvitation" class="muted">輸入管理者指定的 Email 作為登入帳號，不會寄信或驗證信箱。無法透過郵件重設密碼，請妥善保存密碼。</p>
    <label for="invite-email">受邀 Email</label><input id="invite-email" v-model="email" type="email" autocomplete="email" required maxlength="254" :disabled="busy">
    <label for="invite-code">私人邀請碼</label><input id="invite-code" v-model="invite" type="password" autocomplete="off" required maxlength="43" :disabled="busy">
    <template v-if="!manualInvitation">
    <button type="button" :disabled="busy || !email.trim() || !invite.trim()" @click="requestInvite">寄送驗證信</button>
    <label for="invite-proof">郵件驗證碼</label><input id="invite-proof" v-model="proof" type="password" autocomplete="off" required maxlength="43" :disabled="busy">
    </template>
    <p class="muted">使用者名稱限 3–40 個英文字母、數字或底線；密碼請使用 15–128 個字元。</p>
    <label for="invite-name">使用者名稱</label><input id="invite-name" v-model="username" pattern="[A-Za-z0-9_]{3,40}" required maxlength="40" :disabled="busy">
    <label for="invite-password">新密碼</label><input id="invite-password" v-model="password" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
    <label for="invite-confirm">確認新密碼</label><input id="invite-confirm" v-model="confirmPassword" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
    <button type="submit" :disabled="busy">啟用帳號</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('login')">返回登入</button>
   </form>
   <form v-if="phase==='anonymous' && mode==='forgot'" @submit.prevent="forgot">
    <h2>忘記密碼</h2>
    <label for="forgot-email">Email</label><input id="forgot-email" v-model="email" type="email" autocomplete="email" required maxlength="254" :disabled="busy">
    <button type="submit" :disabled="busy">申請重設信</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('reset')">已有重設碼</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('login')">返回登入</button>
   </form>
   <form v-if="phase==='anonymous' && mode==='reset'" @submit.prevent="reset">
    <h2>重設密碼</h2>
    <label for="reset-proof">郵件重設碼</label><input id="reset-proof" v-model="proof" type="password" autocomplete="off" required maxlength="43" :disabled="busy">
    <label for="reset-password">新密碼</label><input id="reset-password" v-model="password" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
    <label for="reset-confirm">確認新密碼</label><input id="reset-confirm" v-model="confirmPassword" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
    <button type="submit" :disabled="busy">重設密碼</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('login')">返回登入</button>
   </form>
   <section v-if="phase==='signedIn' && profile">
    <h2>已登入</h2><p>{{ profile.username }}</p><p>{{ profile.email || '未設定 Email' }}</p>
    <section class="collection">
     <h2>我的收藏</h2>
     <form @submit.prevent="saveBookmark">
      <label for="bookmark-url">收藏網址</label><input id="bookmark-url" v-model="bookmarkUrl" type="url" required maxlength="2048" placeholder="https://example.com" :disabled="busy">
      <label for="bookmark-intent">收藏備註（選填）</label><input id="bookmark-intent" v-model="bookmarkIntent" maxlength="500" :disabled="busy">
      <button type="submit" :disabled="busy || !bookmarkUrl.trim()">新增收藏</button>
     </form>
     <button class="secondary" :disabled="busy" @click="loadBookmarks">{{ bookmarkLoaded?'重新載入收藏':'載入我的收藏' }}</button>
     <p v-if="bookmarkLoaded && !bookmarks.length" class="muted">目前沒有收藏。</p>
     <article v-for="item in bookmarks" :key="item.id" class="bookmark">
      <a :href="item.canonicalUrl" target="_blank" rel="noopener noreferrer">{{ item.canonicalUrl }}</a>
      <p v-if="item.originalUrl !== item.canonicalUrl">
       <a :href="item.originalUrl" target="_blank" rel="noopener noreferrer">開啟原始網址（含原參數與頁內定位）</a>
      </p>
      <p v-if="item.intent">{{ item.intent }}</p>
      <p class="muted">{{ new Date(item.createdAt).toLocaleString('zh-TW') }} · {{ ({UNREAD:'未讀',IN_PROGRESS:'閱讀中',DONE:'已讀',ARCHIVED:'封存'})[item.status] }}</p>
      <button class="secondary" :disabled="busy" @click="openSource(item)">文章與版本</button>
     </article>
     <button v-if="nextCursor" class="secondary" :disabled="busy" @click="moreBookmarks">載入較舊收藏</button>
     <p v-if="bookmarkLoaded" class="muted">已載入 {{ bookmarks.length }} 筆；{{ nextCursor?'尚有更多收藏':'已到本次分頁末端' }}。</p>
     <section v-if="sourceBookmark" class="source-panel" aria-label="文章與版本">
      <h3>文章與版本</h3><p class="muted">{{ sourceBookmark.url }}</p>
      <p class="muted">僅顯示已授權保存的私人文章。擷取任務可能等待授權或服務啟用。</p>
      <button :disabled="busy || (sourceTask && activeSourceStatuses.includes(sourceTask.status) && Date.parse(sourceTask.expiresAt)>Date.now())" @click="requestSource('INITIAL_CAPTURE')">擷取文章</button>
      <button class="secondary" :disabled="busy || (sourceTask && activeSourceStatuses.includes(sourceTask.status) && Date.parse(sourceTask.expiresAt)>Date.now())" @click="requestSource('REFRESH_SOURCE')">重新擷取</button>
      <section v-if="sourceTask" class="bookmark">
       <strong>任務：{{ sourceStatuses[sourceTask.status] }}</strong>
       <p v-if="sourceTask.attemptCount!==undefined" class="muted">嘗試次數：{{ sourceTask.attemptCount }} / 3</p>
       <p class="muted">任務期限：{{ new Date(sourceTask.expiresAt).toLocaleString('zh-TW') }}</p>
       <button class="secondary" :disabled="busy" @click="refreshSourceTask">查詢擷取進度</button>
      </section>
      <p v-if="sourceNotice" role="status">{{ sourceNotice }}</p>
      <button class="secondary" :disabled="busy" @click="reloadSource">重新載入文章版本</button>
      <p v-if="sourceLoaded && !sourceVersions.length" class="muted">目前沒有可讀取的文章版本。</p>
      <article v-for="version in sourceVersions" :key="version.snapshotId" class="bookmark">
       <strong>{{ new Date(version.capturedAt).toLocaleString('zh-TW') }}</strong>
       <p class="muted">保存期限：{{ new Date(version.retentionUntil).toLocaleString('zh-TW') }} · {{ version.coverage==='PARTIAL'?'部分正文':'僅摘要資料' }}</p>
       <button class="secondary" :disabled="busy" @click="readSource(version)">閱讀此版本</button>
      </article>
      <button v-if="sourceCursor" class="secondary" :disabled="busy" @click="moreSource">載入更多文章版本</button>
      <article v-if="sourceArticle" class="source-reader" aria-label="文章正文">
       <h3>{{ sourceArticle.metadata.title || '文章正文' }}</h3>
       <p class="muted" v-if="sourceArticle.metadata.author">{{ sourceArticle.metadata.author }}</p>
       <p v-if="sourceArticle.metadata.description">{{ sourceArticle.metadata.description }}</p>
       <p class="muted">來源內容未經信任驗證 · {{ sourceArticle.truncated?'內容已截短':'僅呈現已保存內容' }}</p>
       <p class="article-text">{{ sourceArticle.articleText || '此版本沒有正文。' }}</p>
       <section class="source-analysis" aria-label="AI 分析">
        <h3>AI 分析</h3>
        <p class="muted">分析任務須經獨立授權；目前僅接受本機 OpenAI-compatible 模型識別名稱，正式模型服務尚未啟用。</p>
        <template v-if="sourceArticle.coverage==='PARTIAL'">
         <label for="source-ai-model">模型識別名稱</label>
         <input id="source-ai-model" v-model="aiModel" @input="aiConsent=false;aiStorageConsent=false" maxlength="128" placeholder="管理者提供的模型名稱" :disabled="busy"/>
         <label class="ai-check"><input type="checkbox" v-model="aiConsent" :disabled="busy"/> 同意將此版本正文提供指定本機模型分析</label>
         <label class="ai-check"><input type="checkbox" v-model="aiStorageConsent" :disabled="busy"/> 同意保存此次 AI 分析結果（受保存權與期限限制）</label>
         <button :disabled="busy||!aiModel.trim()||!aiConsent||!aiStorageConsent||(aiJob&&aiJobActive.includes(aiJob.status)&&Date.parse(aiJob.expiresAt)>Date.now())" @click="submitAiJob">提交 AI 分析</button>
        </template>
        <p v-if="aiPending" class="muted">前次提交尚未確認；請使用相同文章及模型重新提交。</p>
        <button class="secondary" :disabled="busy" @click="loadSourceAnalyses">載入 AI 分析</button>
        <p v-if="sourceAnalysisLoaded && !sourceAnalyses.length" class="muted">此文章版本沒有可讀取的 AI 分析。</p>
        <template v-if="sourceAnalyses.length">
         <label for="source-ai-version">分析版本與模型</label>
         <select id="source-ai-version" v-model="sourceAnalysisId" :disabled="busy">
          <option v-for="entry in sourceAnalyses" :key="entry.analysisId" :value="entry.analysisId">{{ entry.provider }} / {{ entry.model }} · {{ new Date(entry.createdAt).toLocaleString('zh-TW') }}</option>
         </select>
         <template v-for="entry in sourceAnalyses" :key="entry.analysisId">
          <article v-if="entry.analysisId===sourceAnalysisId" class="bookmark">
           <p class="muted">AI 生成，未經獨立事實查證 · 部分來源內容 · Prompt v{{ entry.promptVersion }}</p>
           <p class="muted">保存期限：{{ new Date(entry.retentionUntil).toLocaleString('zh-TW') }}</p>
           <h4>智慧摘要</h4><p class="article-text">{{ entry.result.summary }}</p>
           <h4>文章重點</h4>
           <ol><li v-for="(point,i) in entry.result.keyPoints" :key="i"><p>{{ point.text }}</p><blockquote class="article-text">{{ point.evidence }}</blockquote></li></ol>
           <p>分類：{{ aiCategories[entry.result.category] }}</p>
           <p>標籤：{{ entry.result.tags.join('、') || '無' }}</p>
          </article>
         </template>
         <button class="secondary" :disabled="busy" @click="clearAnalyses">關閉 AI 分析</button>
        </template>
       </section>
       <button class="secondary" :disabled="busy" @click="clearArticle">關閉正文</button>
      </article>
      <section v-if="aiJob" class="bookmark" aria-label="AI 分析任務">
       <strong>AI 任務：{{ aiJobLabels[aiJob.status] }}</strong>
       <p class="muted">{{ aiJob.provider }} / {{ aiJob.model }} · 期限：{{ new Date(aiJob.expiresAt).toLocaleString('zh-TW') }}</p>
       <button class="secondary" :disabled="busy" @click="refreshAiJob">查詢 AI 分析進度</button>
      </section>
      <button class="secondary" :disabled="busy" @click="clearSource">關閉文章與版本</button>
     </section>
     <p class="muted">與手機共用伺服器收藏。暫不支援刪除、編輯、離線儲存或自動抓取內容。</p>
    </section>
    <section class="collection">
     <h2>帳號安全</h2>
     <p class="muted">登入方式：{{ profile.providers.join(' / ') }}</p>
     <button class="secondary" :disabled="busy" @click="loadDevices">{{ devicesLoaded?'重新載入登入裝置':'查看登入裝置' }}</button>
     <p v-if="devicesLoaded && !devices.length" class="muted">此頁沒有登入裝置。</p>
     <article v-for="device in devices" :key="device.familyId" class="bookmark">
      <strong>{{ device.deviceLabel || '未命名裝置' }}{{ device.current?'（目前裝置）':'' }}</strong>
      <p class="muted">登入：{{ new Date(device.createdAt).toLocaleString('zh-TW') }}</p>
      <p class="muted">最近更新：{{ new Date(device.lastRefreshAt).toLocaleString('zh-TW') }}</p>
      <p class="muted">有效期限：{{ new Date(device.expiresAt).toLocaleString('zh-TW') }}</p>
      <button v-if="!device.current" class="secondary" :disabled="busy" @click="revokeDevice(device)">撤銷此裝置</button>
     </article>
     <button v-if="deviceCursor" class="secondary" :disabled="busy" @click="moreDevices">載入更多裝置</button>
     <form v-if="profile.providers.includes('EMAIL')" @submit.prevent="changePassword">
      <h3>變更密碼</h3>
      <label for="current-password">目前密碼</label><input id="current-password" v-model="currentPassword" type="password" autocomplete="current-password" required maxlength="512" :disabled="busy">
      <label for="new-password">新密碼</label><input id="new-password" v-model="newPassword" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
      <label for="confirm-new-password">確認新密碼</label><input id="confirm-new-password" v-model="confirmNewPassword" type="password" autocomplete="new-password" required maxlength="512" :disabled="busy">
      <button type="submit" :disabled="busy">變更密碼並登出所有裝置</button>
     </form>
     <section v-if="!manualInvitation && profile.providers.includes('GOOGLE') && !profile.providers.includes('EMAIL')">
      <h3>新增 Email 登入方式</h3>
      <form v-if="!emailReturned && !mailChallenge" @submit.prevent="beginLinkEmail">
       <label for="link-email-target">欲連結的 Email</label><input id="link-email-target" v-model="linkEmailTarget" type="email" autocomplete="email" maxlength="254" required :disabled="busy">
       <button type="submit" :disabled="busy">重新驗證 Google 身分</button>
      </form>
      <button v-if="emailReturned" :disabled="busy" @click="requestLinkEmail">確認寄送 Email 驗證信</button>
      <form v-if="mailChallenge" @submit.prevent="activateLinkEmail">
       <p>驗證信寄送地址：{{ mailChallenge.email }}</p>
       <label for="mail-proof">郵件驗證碼</label><input id="mail-proof" v-model="mailProof" type="password" autocomplete="off" maxlength="43" required :disabled="busy">
       <label for="mail-password">新密碼</label><input id="mail-password" v-model="mailPassword" type="password" autocomplete="new-password" maxlength="512" required :disabled="busy">
       <label for="mail-confirm">確認新密碼</label><input id="mail-confirm" v-model="mailConfirm" type="password" autocomplete="new-password" maxlength="512" required :disabled="busy">
       <button type="submit" :disabled="busy">新增 Email 登入</button>
      </form>
      <button v-if="mailChallenge || emailReturned" class="secondary" :disabled="busy" @click="clearMailLink">取消並重新開始</button>
      <p class="muted">驗證需於原本登入 Session 完成。重新整理或逾時後請重新開始。</p>
     </section>
     <form v-if="!manualInvitation && profile.providers.includes('EMAIL') && !profile.providers.includes('GOOGLE')" @submit.prevent="linkGoogle">
      <h3>連結 Google 帳號</h3>
      <p class="muted">需再次驗證 Email 密碼。連結成功後所有裝置均須重新登入，收藏仍保留。</p>
      <label for="link-password">目前 Email 密碼</label><input id="link-password" v-model="linkPassword" type="password" autocomplete="current-password" maxlength="512" required :disabled="busy">
      <button type="submit" :disabled="busy">前往 Google 授權</button>
     </form>
     <button v-if="linkReturned" class="secondary" :disabled="busy" @click="finishLinkGoogle">確認完成 Google 連結</button>
     <form v-if="!manualInvitation && profile.providers.includes('EMAIL') && profile.providers.includes('GOOGLE')" @submit.prevent="unlinkGoogle">
      <h3>解除 Google 登入</h3>
      <p class="muted">保留 Email 登入及收藏，成功後撤銷全部登入裝置。需確認保留的 Email 密碼。</p>
      <label for="unlink-password">目前 Email 密碼</label><input id="unlink-password" v-model="unlinkPassword" type="password" autocomplete="current-password" maxlength="512" required :disabled="busy">
      <button type="submit" :disabled="busy">解除 Google 登入</button>
     </form>
     <section v-if="!manualInvitation && profile.providers.includes('EMAIL') && profile.providers.includes('GOOGLE')">
      <h3>解除 Email 登入</h3>
      <p class="muted">保留原本的 Google 登入及收藏。必須重新驗證已連結的 Google 身分，成功後所有裝置均須重新登入。</p>
      <button v-if="!unlinkEmailReturned" class="secondary" :disabled="busy" @click="beginUnlinkEmail">重新驗證 Google 身分</button>
      <button v-if="unlinkEmailReturned" :disabled="busy" @click="finishUnlinkEmail">確認解除 Email 登入</button>
      <button v-if="unlinkEmailReturned" class="secondary" :disabled="busy" @click="unlinkEmailReturned=false">取消</button>
     </section>
     <button class="secondary" :disabled="busy" @click="logoutAll">登出所有裝置</button>
    </section>
    <button :disabled="busy" @click="logout">登出目前裝置</button>
    <button class="secondary" :disabled="busy" @click="check">重新確認登入狀態</button>
   </section>
   <button v-if="phase==='recovery'" :disabled="busy" @click="check">重新檢查登入狀態</button>
   <p v-if="message" role="status" class="message">{{ message }}</p>
  </section>
 </main>
</template>

<style>
*{box-sizing:border-box}body{margin:0;background:#f1f5f9;color:#0f172a;font-family:system-ui,sans-serif}.shell{min-height:100vh;display:grid;place-items:center;padding:24px}.card{width:min(100%,420px);background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:28px;box-shadow:0 12px 32px #0f172a0c}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.1em;color:#1d4ed8}h1{font-size:28px;margin:8px 0}.muted{color:#475569;font-size:14px;line-height:1.6}form{display:grid;gap:10px;margin-top:24px}label{font-weight:600}input,button{width:100%;font:inherit;border-radius:8px;padding:12px}input{border:1px solid #94a3b8}button{border:0;background:#1d4ed8;color:white;font-weight:600;margin-top:8px;cursor:pointer}button.secondary{background:#e2e8f0;color:#0f172a}button:disabled{opacity:.5;cursor:default}.message{line-height:1.6;overflow-wrap:anywhere}
.collection{margin:24px 0;border-top:1px solid #cbd5e1;padding-top:12px}.bookmark{padding:12px 0;border-bottom:1px solid #e2e8f0;overflow-wrap:anywhere}.bookmark a{color:#1d4ed8}.bookmark p{white-space:pre-wrap}
.source-panel{margin:18px 0;padding:16px;border:1px solid #cbd5e1;border-radius:12px;overflow-wrap:anywhere}.source-reader{margin-top:20px;border-top:1px solid #cbd5e1;padding-top:12px;line-height:1.8}.article-text{white-space:pre-wrap;overflow-wrap:anywhere}
.source-analysis{border-top:1px solid #cbd5e1;margin-top:16px;padding-top:12px}.source-analysis select{max-width:100%;width:100%;padding:8px}.source-analysis blockquote{border-left:3px solid #cbd5e1;padding-left:12px;margin-left:0;color:#475569}
.ai-check{display:flex;align-items:flex-start;gap:8px;margin:8px 0}.ai-check input{width:auto;flex:none}
</style>

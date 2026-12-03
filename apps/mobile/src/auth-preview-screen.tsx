import {useCallback,useEffect,useRef,useState} from 'react';
import {AppState,Linking,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native';
import {getRandomBytesAsync} from 'expo-crypto';
import {AuthClientError,launchGoogleBrowser} from './auth-client';
import type {DevicePage,DeviceSession,SessionView} from './auth-client';
import {authPreviewOrigin,nativeAuthConfig} from './auth-preview';
import {getRuntime,runtime} from './auth-runtime';
import AccountCollectionPanel from './account-collection-panel';
import {canAdoptSession,currentDownloadContinuation,sameAccountSession} from './account-view';
import type {DownloadContinuation} from './account-sync';
import {useFocusEffect} from 'expo-router';
type Mode='login'|'invite'|'forgot'|'reset'|'google';
type Stage='checking'|'anonymous'|'signedIn'|'recovery';
function safeError(e:unknown){
 if(e instanceof AuthClientError){
  if(e.kind==='pending')return 'Google 尚未完成授權，請完成瀏覽器操作後再試。';
  if(e.kind==='invalid')return '資料無效、已過期或暫時受限，請確認後再試。';
  if(e.kind==='configuration')return '伺服器設定不符、非 HTTPS 或不支援此平台。請確認原設定，勿直接清除憑證。';
  if(e.kind==='storage')return '無法安全讀寫裝置憑證，請確認裝置已解鎖後重試。';
  if(e.kind==='session_exists')return '已有登入紀錄，請先恢復登入或登出。';
 }
 return '目前無法完成操作，請確認伺服器或網路後重試。';
}
export default function AuthPreviewScreen(){
 const [stage,setStage]=useState<Stage>('checking'),[mode,setMode]=useState<Mode>('login');
 const [profile,setProfileState]=useState<SessionView|null>(null);
 const profileRef=useRef<SessionView|null>(null);
 const [downloadCursor,setDownloadCursor]=useState<DownloadContinuation|null>(null);
 function setProfile(v:SessionView|null){
  if(!sameAccountSession(profileRef.current,v))setDownloadCursor(null);
  profileRef.current=v;setProfileState(v);
 }
 const [foreground,setForeground]=useState(AppState.currentState!=='background'&&AppState.currentState!=='inactive');
 const [focused,setFocused]=useState(true);
 const [collectionVisible,setCollectionVisible]=useState(true);
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[invite,setInvite]=useState(''),[proof,setProof]=useState(''),[username,setUsername]=useState('');
 const [googlePending,setGooglePending]=useState(false);
 const [linkPending,setLinkPending]=useState(false);
 const [showLink,setShowLink]=useState(false);
 const [showEmailLink,setShowEmailLink]=useState(false);
 const [emailLinkPhase,setEmailLinkPhase]=useState<'google'|'mail'|null>(null);
 const [showUnlinkGoogle,setShowUnlinkGoogle]=useState(false);
 const [showUnlinkEmail,setShowUnlinkEmail]=useState(false);
 const [emailUnlinkPending,setEmailUnlinkPending]=useState(false);
 const [showPasswordChange,setShowPasswordChange]=useState(false);
 const [newPassword,setNewPassword]=useState('');
 const [confirmPassword,setConfirmPassword]=useState('');
 const [devicePage,setDevicePage]=useState<DevicePage|null>(null);
 const [confirmDevice,setConfirmDevice]=useState<DeviceSession|null>(null);
 const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const running=useRef(false);
 const mounted=useRef(false);
 async function run(task:()=>Promise<void>,onError?:(e:unknown)=>void){
  if(running.current)return;
  running.current=true;setBusy(true);setMessage('');
  try{await task();}catch(e){if(mounted.current){setMessage(safeError(e));onError?.(e);}}
  finally{running.current=false;if(mounted.current){reconcileSession();setBusy(false);}}
 }
 function showSession(v:SessionView|null){
  if(!mounted.current)return;
  setDownloadCursor(null);setCollectionVisible(true);setShowPasswordChange(false);setNewPassword('');setConfirmPassword('');setShowUnlinkGoogle(false);const pendingUnlink=!!v&&!!getRuntime().manager.emailUnlinkPending();setShowUnlinkEmail(pendingUnlink);setEmailUnlinkPending(pendingUnlink);setPassword('');setDevicePage(null);setConfirmDevice(null);setProfile(v);setStage(v?'signedIn':'anonymous');
  if(v){setGooglePending(false);setInvite('');const pending=!!getRuntime().manager.googleLinkPending();setLinkPending(pending);setShowLink(pending);const e=getRuntime().manager.emailLinkPending();setShowEmailLink(!!e);setEmailLinkPhase(e?.phase??null);if(e)setEmail(e.email);}else{setShowEmailLink(false);setEmailLinkPhase(null);setLinkPending(false);setShowLink(false);const pending=!!getRuntime().manager.googlePending();setGooglePending(pending);if(pending)setMode('google');}
 }
 const restore=()=>run(async()=>{setProfile(null);setStage('checking');showSession(await getRuntime().manager.restore());},()=>{setProfile(null);setStage('recovery');});
 useEffect(()=>{mounted.current=true;void restore();return()=>{mounted.current=false;};},[]);
 // Do not restore automatically on focus: a confirmed warm session can work offline.
 function reconcileSession(){
  if(!mounted.current||running.current)return;
  const shown=profileRef.current;
  if(shown&&!sameAccountSession(shown,runtime?.manager.snapshot()))collectionRecovery(shown);
 }
 useFocusEffect(useCallback(()=>{
  setFocused(true);reconcileSession();
  return()=>{setFocused(false);};
 },[]));
 useEffect(()=>{
  const sub=AppState.addEventListener('change',state=>{
   setForeground(state==='active');
   if(state==='active')reconcileSession();
  });
  return()=>sub.remove();
 },[]);
 function changeMode(next:Mode){
  if(running.current)return;
  setPassword('');setInvite('');setProof('');setUsername('');setMessage('');setMode(next);
 }
 const logout=()=>run(async()=>{
  setProfile(null);setStage('checking');
  const result=await getRuntime().manager.logout();showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage(result.remoteRevoked?'已登出。':'本機憑證已清除，無法確認遠端 Session 已撤銷。');
 },()=>{setProfile(null);setStage('recovery');});
 function changeModeAfterLogout(){setShowPasswordChange(false);setNewPassword('');setConfirmPassword('');setShowUnlinkEmail(false);setEmailUnlinkPending(false);setShowUnlinkGoogle(false);setShowEmailLink(false);setEmailLinkPhase(null);setLinkPending(false);setShowLink(false);setMode('login');setGooglePending(false);setEmail('');setPassword('');setInvite('');setProof('');setUsername('');}
 const signIn=()=>run(async()=>{
  const p=password;setPassword('');
  showSession(await getRuntime().manager.signIn(email.trim(),p));
 },e=>{if(!(e instanceof AuthClientError&&e.kind==='invalid')){setProfile(null);setStage('recovery');}});
 const startGoogle=()=>run(async()=>{
  const token=invite.trim()||undefined;setInvite('');setPassword('');
  await launchGoogleBrowser(getRuntime().manager,()=>getRandomBytesAsync(32),url=>Linking.openURL(url),token);
  if(mounted.current){setGooglePending(!!getRuntime().manager.googlePending());setMessage('請在系統瀏覽器完成 Google 授權，再返回 App 按「完成 Google 登入」。');}
 },()=>{setGooglePending(!!runtime?.manager.googlePending());});
 const completeGoogle=()=>run(async()=>{
  showSession(await getRuntime().manager.completeGoogleSignIn());
 },e=>{
  setGooglePending(!!runtime?.manager.googlePending());
  if(!(e instanceof AuthClientError&&(e.kind==='invalid'||e.kind==='pending'))){setProfile(null);setStage('recovery');}
 });
 const cancelGoogle=()=>run(async()=>{
  await getRuntime().manager.cancelGoogleSignIn();setGooglePending(false);setInvite('');setMode('login');setMessage('已取消本次 Google 登入。');
 });
 function linkFailure(e:unknown){
  const pending=!!runtime?.manager.googleLinkPending();setLinkPending(pending);
  if(!runtime?.manager.snapshot()){setProfile(null);setStage('recovery');setShowLink(false);setMessage('無法確認連結結果。請重新確認登入狀態，不會自動重送。');}
 }
 const beginLink=()=>run(async()=>{
  if(!profile)return;
  const manager=getRuntime().manager,p=password;setPassword('');setDevicePage(null);setConfirmDevice(null);
  const a=await manager.beginGoogleLink(profile.userId,p,()=>getRandomBytesAsync(32));
  try{await Linking.openURL(a.authorizationUrl);}catch{await manager.cancelGoogleLink();throw new AuthClientError('unavailable');}
  if(mounted.current){setLinkPending(!!manager.googleLinkPending());setMessage('完成瀏覽器的 Google 授權後，返回 App 確認連結。');}
 },linkFailure);
 const finishLink=()=>run(async()=>{
  if(!profile)return;
  await getRuntime().manager.completeGoogleLink(profile.userId);
  showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage('Google 已連結至原帳號，請重新登入。');
 },linkFailure);
 const cancelLink=()=>run(async()=>{
  await getRuntime().manager.cancelGoogleLink();setLinkPending(false);setShowLink(false);setPassword('');setMessage('已取消本次連結。');
 });
 function emailLinkFailure(){
  const pending=runtime?.manager.emailLinkPending();setEmailLinkPhase(pending?.phase??null);
  if(!runtime?.manager.snapshot()){setProfile(null);setStage('recovery');setShowEmailLink(false);setMessage('無法確認連結結果，請重新確認登入狀態，不會自動重送。');}
 }
 const beginEmailLink=()=>run(async()=>{
  if(!profile)return;
  const manager=getRuntime().manager;setProof('');setPassword('');setDevicePage(null);setConfirmDevice(null);
  const a=await manager.beginEmailLink(profile.userId,email.trim(),()=>getRandomBytesAsync(32));
  try{await Linking.openURL(a.authorizationUrl);}catch{await manager.cancelEmailLink();throw new AuthClientError('unavailable');}
  if(mounted.current){setEmailLinkPhase(manager.emailLinkPending()?.phase??null);setMessage('請完成原 Google 帳號授權，再返回 App 寄送信箱驗證碼。');}
 },emailLinkFailure);
 const requestEmailProof=()=>run(async()=>{
  if(!profile)return;
  const manager=getRuntime().manager;
  await manager.requestEmailLinkProof(profile.userId);
  if(mounted.current){setEmailLinkPhase(manager.emailLinkPending()?.phase??null);setMessage('已接受信箱驗證請求，請查看信箱。');}
 },emailLinkFailure);
 const activateEmailLink=()=>run(async()=>{
  if(!profile)return;
  const p=password,v=proof.trim();setPassword('');setProof('');
  await getRuntime().manager.activateEmailLink(profile.userId,v,p);
  showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage('Email 已連結至原帳號，請重新登入。');
 },emailLinkFailure);
 const cancelEmailLink=()=>run(async()=>{
  await getRuntime().manager.cancelEmailLink();setShowEmailLink(false);setEmailLinkPhase(null);setEmail('');setProof('');setPassword('');setMessage('已取消本次 Email 連結。');
 });
 const unlinkGoogle=()=>run(async()=>{
  if(!profile||!showUnlinkGoogle)return;
  const p=password;setPassword('');
  await getRuntime().manager.unlinkGoogle(profile.userId,p);
  showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage('Google 登入方式已移除。請使用 Email 重新登入。');
 },e=>{
  if(!runtime?.manager.snapshot()||(e instanceof AuthClientError&&e.kind==='signed_out')){
   setProfile(null);setStage('recovery');setShowUnlinkGoogle(false);
   setMessage('無法確認解除連結結果，請重新確認登入狀態，不會自動重送。');
  }
 });
 function emailUnlinkFailure(){
  const pending=!!runtime?.manager.emailUnlinkPending();setEmailUnlinkPending(pending);
  if(!runtime?.manager.snapshot()){setShowUnlinkEmail(false);setProfile(null);setStage('recovery');setMessage('無法確認解除結果，請重新確認登入狀態，不會自動重送。');}
 }
 const beginEmailUnlink=()=>run(async()=>{
  if(!profile||!showUnlinkEmail)return;
  const manager=getRuntime().manager;
  const a=await manager.beginEmailUnlink(profile.userId,()=>getRandomBytesAsync(32));
  try{await Linking.openURL(a.authorizationUrl);}catch{await manager.cancelEmailUnlink();throw new AuthClientError('unavailable');}
  if(mounted.current){setEmailUnlinkPending(!!manager.emailUnlinkPending());setMessage('請驗證原 Google 帳號，再返回 App 確認解除 Email 登入。');}
 },emailUnlinkFailure);
 const finishEmailUnlink=()=>run(async()=>{
  if(!profile||!showUnlinkEmail)return;
  await getRuntime().manager.completeEmailUnlink(profile.userId);
  showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage('Email 登入方式已移除。請使用原 Google 帳號重新登入。');
 },emailUnlinkFailure);
 const cancelEmailUnlink=()=>run(async()=>{
  await getRuntime().manager.cancelEmailUnlink();setShowUnlinkEmail(false);setEmailUnlinkPending(false);setMessage('已取消解除 Email 登入方式。');
 });
 function clearPasswordFields(){setPassword('');setNewPassword('');setConfirmPassword('');}
 const passwordReady=!!password&&!!newPassword&&newPassword===confirmPassword&&newPassword!==password&&[...newPassword].length>=15&&[...newPassword].length<=128;
 const changePassword=()=>run(async()=>{
  if(!profile||!showPasswordChange||!passwordReady)return;
  const old=password,next=newPassword;clearPasswordFields();
  await getRuntime().manager.changePassword(profile.userId,old,next);
  showSession(null);changeModeAfterLogout();
  if(mounted.current)setMessage('密碼已變更，所有舊登入已失效。請使用新密碼重新登入。');
 },e=>{
  if(!runtime?.manager.snapshot()||(e instanceof AuthClientError&&e.kind==='signed_out')){
   setShowPasswordChange(false);setProfile(null);setStage('recovery');setMessage('無法確認密碼變更結果，請重新確認登入狀態，不會自動重送。');
  }
 });
 function deviceFailure(e:unknown){
  setDevicePage(null);setConfirmDevice(null);
  if(e instanceof AuthClientError&&(e.kind==='signed_out'||e.kind==='invalid'||e.kind==='storage')||!runtime?.manager.snapshot()){
   setProfile(null);setStage('recovery');
  }
 }
 const loadDevices=(after:string|null=null)=>run(async()=>{
  if(!profile)return;
  const expected=profile;setConfirmDevice(null);
  const result=await getRuntime().manager.devicesForSession(expected,after);
  if(!acceptCollectionSession(expected,result.session)){collectionRecovery(expected);return;}
  if(mounted.current)setDevicePage(result.page);
 },deviceFailure);
 const revokeDevice=()=>run(async()=>{
  if(!profile||!confirmDevice||confirmDevice.current)return;
  const expected=profile,family=confirmDevice.familyId;
  setConfirmDevice(null);setDevicePage(null);
  const next=await getRuntime().manager.revokeDeviceForSession(expected,family);
  if(!acceptCollectionSession(expected,next)){collectionRecovery(expected);return;}
  if(mounted.current)setMessage('已接受遠端登出請求，請重新整理裝置清單確認。');
 },e=>{deviceFailure(e);if(mounted.current)setMessage('無法確認遠端登出結果；請重新確認登入及裝置清單，不會自動重送。');});
 const requestInvite=()=>run(async()=>{
  await getRuntime().client.requestInvitation(email.trim(),invite.trim());
  if(mounted.current)setMessage('已接受寄送請求，請查看信箱。');
 });
 const activate=()=>run(async()=>{
  const p=password;setPassword('');
  await getRuntime().client.activateInvitation(email.trim(),invite.trim(),proof.trim(),username.trim(),p);
  if(mounted.current){setInvite('');setProof('');setUsername('');setMode('login');setMessage('帳號已啟用，請使用 Email 與密碼登入。');}
 });
 const forgot=()=>run(async()=>{
  await getRuntime().client.forgotPassword(email.trim());
  if(mounted.current){setMode('reset');setMessage('若帳號符合重設資格，將寄送驗證碼。');}
 });
 const reset=()=>run(async()=>{
  const p=password;setPassword('');
  await getRuntime().client.resetPassword(proof.trim(),p);
  if(mounted.current){setProof('');setMode('login');setMessage('密碼已重設，請重新登入。');}
 });
 function collectionRecovery(expected:SessionView){
  if(mounted.current&&sameAccountSession(expected,profileRef.current)){
   setProfile(null);setDevicePage(null);setConfirmDevice(null);clearPasswordFields();setProof('');setEmail('');setStage('recovery');setMessage('請重新確認登入狀態。已保存的本機收藏不會因此刪除。');
  }
 }
 function acceptCollectionSession(expected:SessionView,next:SessionView){
  if(!mounted.current||!canAdoptSession(expected,profileRef.current,next,runtime?.manager.snapshot()))return false;
  if(!sameAccountSession(expected,next)){setDevicePage(null);setConfirmDevice(null);}
  setProfile(next);return true;
 }
 function acceptDownload(expected:SessionView,next:SessionView,continuation:DownloadContinuation|null){
  if(!acceptCollectionSession(expected,next))return false;
  setDownloadCursor(currentDownloadContinuation(next,continuation));
  return true;
 }
 const identityPanelOpen=showLink||showEmailLink||showUnlinkGoogle||showUnlinkEmail||showPasswordChange;
 function action(label:string,fn:()=>void,disabled=false,secondary=false){
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:busy||disabled}} disabled={busy||disabled} onPress={fn} style={[styles.button,secondary&&styles.secondary,(busy||disabled)&&styles.disabled]}><Text style={secondary?styles.secondaryText:styles.buttonText}>{label}</Text></Pressable>;
 }
 function field(label:string,value:string,set:(v:string)=>void,{secret=false,mail=false,max=512}:{secret?:boolean;mail?:boolean;max?:number}={}){
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={set} editable={!busy} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} keyboardType={mail?'email-address':'default'} maxLength={max} style={styles.input}/></View>;
 }
 return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
  <Text style={styles.title}>{nativeAuthConfig.kind==='private'?'智慧收藏 · 私人帳號':'智慧收藏 · 登入測試'}</Text>
  <Text style={styles.caption}>{nativeAuthConfig.kind==='private'?'私人邀請制。正式收藏與測試、Demo 資料分開保存。':nativeAuthConfig.kind==='invalid'?'伺服器設定無效，禁止登入與 Demo fallback。':'私人邀請制。此測試模式使用帳號專屬本機收藏，不讀取或同步 Demo 資料。'}</Text>
  <Text style={styles.caption}>伺服器：{authPreviewOrigin}</Text>
  {stage==='checking'&&<Text>正在確認登入狀態…</Text>}
  {stage==='recovery'&&<>{action('重新確認登入狀態',restore)}{action('清除本機登入並嘗試遠端登出',logout,false,true)}</>}
  {stage==='signedIn'&&profile&&foreground&&focused&&<><Text style={styles.label}>已登入：{profile.profile.username}</Text><Text>{profile.profile.email??'未設定 Email'}</Text><Text>登入方式：{profile.profile.providers.join(' / ')}</Text>{!linkPending&&!emailLinkPhase&&!showUnlinkGoogle&&!showUnlinkEmail&&!showPasswordChange&&action('重新確認登入狀態',restore,false,true)}
   {!identityPanelOpen&&<>
    {action(collectionVisible?'收合本機收藏':'開啟本機收藏',()=>setCollectionVisible(v=>!v),false,true)}
    {collectionVisible&&runtime&&<AccountCollectionPanel key={profile.userId+':'+profile.sessionId} session={profile} manager={runtime.manager} collection={runtime.collection} busy={busy} run={run} onSession={acceptCollectionSession} continuation={currentDownloadContinuation(profile,downloadCursor)} onDownload={acceptDownload} onRecovery={()=>collectionRecovery(profile)} onMessage={setMessage}/>}
   </>}
   {nativeAuthConfig.google&&!showPasswordChange&&profile.profile.providers.length===1&&profile.profile.providers[0]==='EMAIL'&&<>
    {!showLink&&action('新增 Google 登入方式',()=>{setShowLink(true);setDevicePage(null);setConfirmDevice(null);},false,true)}
    {showLink&&<>
     <Text style={styles.caption}>連結成功會保留原帳號及收藏，並撤銷所有舊登入。請重新登入。不要選擇其他人的 Google 帳號。</Text>
     {!linkPending&&<>{field('目前 Email 密碼',password,setPassword,{secret:true})}{action('重新驗證並開啟 Google 授權',beginLink,!password)}</>}
     {linkPending&&action('確認連結 Google 帳號',finishLink)}
     {action('取消帳號連結',cancelLink,false,true)}
    </>}
   </>}
   {nativeAuthConfig.google&&!showPasswordChange&&profile.profile.providers.length===1&&profile.profile.providers[0]==='GOOGLE'&&<>
    {!showEmailLink&&action('新增 Email 登入方式',()=>{setEmail('');setProof('');setPassword('');setShowEmailLink(true);setDevicePage(null);setConfirmDevice(null);},false,true)}
    {showEmailLink&&<>
     <Text style={styles.caption}>請先驗證原 Google 身分及新信箱。成功後保留原帳號和收藏，所有舊登入會被撤銷。</Text>
     {!emailLinkPhase&&<>{field('欲新增的 Email',email,setEmail,{mail:true,max:254})}{action('開啟 Google 身分驗證',beginEmailLink,!email.trim())}</>}
     {emailLinkPhase==='google'&&<>{action('確認 Google 授權並寄送驗證碼',requestEmailProof)}</>}
     {emailLinkPhase==='mail'&&<><Text>驗證信箱：{email.trim()}</Text>{field('信箱驗證碼',proof,setProof,{secret:true,max:43})}{field('設定 Email 密碼',password,setPassword,{secret:true})}{action('確認新增 Email 登入',activateEmailLink,!proof.trim()||!password)}</>}
     {action('取消 Email 帳號連結',cancelEmailLink,false,true)}
    </>}
   </>}
   {nativeAuthConfig.google&&!showPasswordChange&&profile.profile.providers.includes('EMAIL')&&profile.profile.providers.includes('GOOGLE')&&<>
    {!showUnlinkGoogle&&!showUnlinkEmail&&action('解除 Google 登入方式',()=>{setPassword('');setShowUnlinkGoogle(true);setDevicePage(null);setConfirmDevice(null);},false,true)}
    {showUnlinkGoogle&&<>
     <Text style={styles.caption}>移除 Google 後，只能使用 Email 登入。原帳號及收藏不變，所有舊登入會被撤銷。請確認你仍可使用 Email 和密碼。</Text>
     {field('保留的 Email 密碼',password,setPassword,{secret:true})}
     {action('確認解除 Google 並登出所有裝置',unlinkGoogle,!password)}
     {action('取消解除連結',()=>{setShowUnlinkGoogle(false);setPassword('');},false,true)}
    </>}
   </>}
   {nativeAuthConfig.google&&!showPasswordChange&&profile.profile.providers.includes('EMAIL')&&profile.profile.providers.includes('GOOGLE')&&!showUnlinkGoogle&&<>
    {!showUnlinkEmail&&action('解除 Email 登入方式',()=>{setShowUnlinkEmail(true);setPassword('');setDevicePage(null);setConfirmDevice(null);},false,true)}
    {showUnlinkEmail&&<>
     <Text style={styles.caption}>移除 Email 後，原 Email 登入及密碼將失效。請確認你仍可使用原 Google 帳號；原帳號及收藏不變，所有舊登入將被撤銷。</Text>
     {!emailUnlinkPending&&action('驗證保留的 Google 身分',beginEmailUnlink)}
     {emailUnlinkPending&&action('確認解除 Email 並登出所有裝置',finishEmailUnlink)}
     {action('取消解除 Email 連結',cancelEmailUnlink,false,true)}
    </>}
   </>}
   {profile.profile.providers.includes('EMAIL')&&!showLink&&!showEmailLink&&!showUnlinkGoogle&&!showUnlinkEmail&&<>
    {!showPasswordChange&&action('修改 Email 密碼',()=>{clearPasswordFields();setShowPasswordChange(true);setDevicePage(null);setConfirmDevice(null);},false,true)}
    {showPasswordChange&&<>
     <Text style={styles.caption}>新密碼須為 15–128 個 Unicode 字元，最多 512 UTF-8 bytes，不得使用常見弱密碼或與原密碼相同。變更成功後所有裝置都必須重新登入。</Text>
     {field('目前 Email 密碼',password,setPassword,{secret:true,max:256})}
     {field('新密碼',newPassword,setNewPassword,{secret:true,max:256})}
     {field('確認新密碼',confirmPassword,setConfirmPassword,{secret:true,max:256})}
     {!!confirmPassword&&newPassword!==confirmPassword&&<Text style={styles.caption}>兩次新密碼不一致。</Text>}
     {action('確認修改密碼並登出所有裝置',changePassword,!passwordReady)}
     {action('取消修改密碼',()=>{clearPasswordFields();setShowPasswordChange(false);},false,true)}
    </>}
   </>}
   {!showPasswordChange&&!showLink&&!showEmailLink&&!showUnlinkGoogle&&!showUnlinkEmail&&<><Text style={styles.label}>登入裝置</Text>
   {action('重新整理裝置清單',()=>loadDevices(),false,true)}
   {devicePage&&<>
    {devicePage.items.length===0&&<Text>本頁沒有裝置。</Text>}
    {devicePage.items.map(d=><View key={d.familyId} style={styles.field}>
     <Text style={styles.label}>{d.deviceLabel||'未命名裝置'}{d.current?'（目前裝置）':''}</Text>
     <Text style={styles.caption}>最後更新：{new Date(d.lastRefreshAt).toLocaleString()}</Text>
     <Text style={styles.caption}>有效期限：{new Date(d.expiresAt).toLocaleString()}</Text>
     {!d.current&&action('遠端登出此裝置',()=>setConfirmDevice(d),false,true)}
    </View>)}
    {devicePage.nextCursor&&action('下一頁',()=>loadDevices(devicePage.nextCursor),false,true)}
    {action('關閉裝置清單',()=>{setDevicePage(null);setConfirmDevice(null);},false,true)}
   </>}
   {confirmDevice&&<View style={styles.field}>
    <Text>確定登出「{confirmDevice.deviceLabel||'未命名裝置'}」？該裝置將需要重新登入。</Text>
    {action('確認遠端登出',revokeDevice)}{action('取消',()=>setConfirmDevice(null),false,true)}
   </View>}
   </>}{action('登出',logout)}</>}
  {stage==='anonymous'&&<>
   {mode!=='reset'&&mode!=='google'&&field('Email',email,setEmail,{mail:true,max:254})}
   {mode==='login'&&<>{field('密碼',password,setPassword,{secret:true})}{action('登入',signIn,!email.trim()||!password)}{nativeAuthConfig.google&&action('使用 Google 登入',()=>changeMode('google'),false,true)}{action('持有邀請碼，啟用帳號',()=>changeMode('invite'),false,true)}{action('忘記密碼',()=>changeMode('forgot'),false,true)}{action('已有密碼重設碼',()=>changeMode('reset'),false,true)}</>}
   {mode==='google'&&<>
    <Text style={styles.caption}>已有 Google 帳號可直接登入；首次註冊須持有管理員發出的私人邀請碼。</Text>
    {!googlePending&&<>{field('私人邀請碼（首次註冊必填）',invite,setInvite,{secret:true,max:43})}{action('開啟 Google 授權',startGoogle)}</>}
    {googlePending&&<>{action('完成 Google 登入',completeGoogle)}{action('取消 Google 登入',cancelGoogle,false,true)}</>}
   </>}
   {mode==='invite'&&<>{field('私人邀請碼',invite,setInvite,{secret:true,max:43})}{action('寄送信箱驗證碼',requestInvite,!email.trim()||!invite.trim())}{field('信箱驗證碼',proof,setProof,{secret:true,max:43})}{field('使用者名稱',username,setUsername,{max:40})}{field('設定密碼',password,setPassword,{secret:true})}{action('啟用受邀帳號',activate,!email.trim()||!invite.trim()||!proof.trim()||!username.trim()||!password)}</>}
   {mode==='forgot'&&action('要求寄送重設碼',forgot,!email.trim())}
   {mode==='reset'&&<>{field('密碼重設碼',proof,setProof,{secret:true,max:43})}{field('新密碼',password,setPassword,{secret:true})}{action('重設密碼',reset,!proof.trim()||!password)}</>}
   {mode!=='login'&&!googlePending&&action('返回登入',()=>changeMode('login'),false,true)}
  </>}
  {busy&&<Text style={styles.caption}>處理中…</Text>}
  {!!message&&<Text accessibilityLiveRegion="polite" style={styles.message}>{message}</Text>}
 </ScrollView>;
}
const styles=StyleSheet.create({
 content:{padding:24,gap:12,backgroundColor:'#f8fafc',flexGrow:1},title:{fontSize:24,fontWeight:'700',color:'#0f172a'},caption:{fontSize:13,color:'#475569'},label:{fontWeight:'600',color:'#334155'},field:{gap:6},input:{backgroundColor:'white',borderWidth:1,borderColor:'#cbd5e1',borderRadius:10,padding:12},button:{padding:14,borderRadius:10,alignItems:'center',backgroundColor:'#1d4ed8'},secondary:{backgroundColor:'#e2e8f0'},disabled:{opacity:0.45},buttonText:{color:'white',fontWeight:'600'},secondaryText:{color:'#0f172a',fontWeight:'600'},message:{color:'#1e40af'}
});

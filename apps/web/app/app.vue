<script setup>
const phase=ref('checking'),profile=ref(null),csrf=ref(''),email=ref(''),password=ref(''),message=ref(''),busy=ref(false);
const mode=ref('login'),invite=ref(''),proof=ref(''),username=ref(''),confirmPassword=ref('');
function clearEnrollment(){invite.value='';proof.value='';username.value='';password.value='';confirmPassword.value='';}
function chooseMode(next){if(busy.value)return;clearEnrollment();message.value='';mode.value=next;}
let mounted=false;
async function call(path,body,token=''){
 const response=await fetch('/api/web/'+path,{
  method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
  headers:{'X-Smart-Collection-Web':'1',...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-CSRF-Token':token}:{})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})
 });
 const data=await response.json();
 return {status:response.status,data};
}
function signedOut(){profile.value=null;csrf.value='';clearEnrollment();mode.value='login';phase.value='anonymous';}
function accept(data){
 if(!data?.profile||typeof data.csrfToken!=='string')throw Error('invalid_response');
 clearEnrollment();profile.value=data.profile;csrf.value=data.csrfToken;phase.value='signedIn';
}
async function run(task){
 if(busy.value)return;
 busy.value=true;message.value='';
 try{await task();}
 catch{if(mounted){clearEnrollment();profile.value=null;csrf.value='';phase.value='recovery';message.value='目前無法確認登入狀態，請重新檢查。';}}
 finally{if(mounted)busy.value=false;}
}
const check=()=>run(async()=>{
 phase.value='checking';profile.value=null;csrf.value='';
 const result=await call('session');
 if(!mounted)return;
 if(result.status===200)accept(result.data);
 else if(result.status===401)signedOut();
 else{phase.value='recovery';message.value=result.status===404?'Web 登入預覽尚未啟用。':'目前無法確認登入狀態。';}
});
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
 const body={email:email.value.trim(),invitationToken:invite.value.trim(),verificationToken:proof.value.trim(),username:username.value.trim(),password:password.value};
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
 else message.value=result.status===404?'Google 登入預覽尚未啟用。':'無法開始 Google 登入，請稍後重試。';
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
const logout=()=>run(async()=>{
 const result=await call('logout',{},csrf.value);
 if(!mounted)return;
 if(result.status===200&&result.data.signedOut===true){
  signedOut();message.value=result.data.remoteRevoked?'已登出。':'本機 Web Session 已失效，無法確認遠端撤銷。';
 }else if(result.status===401)signedOut();
 else{phase.value='recovery';profile.value=null;csrf.value='';message.value='無法確認登出結果，請重新檢查。';}
});
onMounted(()=>{
 mounted=true;
 const url=new URL(window.location.href),returned=url.searchParams.get('google');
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
onBeforeUnmount(()=>{mounted=false;clearEnrollment();csrf.value='';profile.value=null;});
</script>

<template>
 <main class="shell">
  <section class="card">
   <header><p class="eyebrow">AI SMART COLLECTION</p><h1>智慧收藏</h1><p class="muted">私人受邀帳號 · Web 登入預覽</p></header>
   <p v-if="phase==='checking'" role="status">正在確認登入狀態…</p>
   <form v-if="phase==='anonymous' && mode==='login'" @submit.prevent="login">
    <label for="email">Email</label><input id="email" v-model="email" type="email" autocomplete="username" required maxlength="254" :disabled="busy">
    <label for="password">密碼</label><input id="password" v-model="password" type="password" autocomplete="current-password" required maxlength="512" :disabled="busy">
    <button type="submit" :disabled="busy || !email.trim() || !password">{{ busy?'登入中…':'登入' }}</button>
    <p class="muted">僅已獲邀並啟用的帳號可登入；沒有公開註冊。</p>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('google')">使用 Google 登入</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('invite')">使用私人邀請</button>
    <button type="button" class="secondary" :disabled="busy" @click="chooseMode('forgot')">忘記密碼</button>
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
    <label for="invite-email">受邀 Email</label><input id="invite-email" v-model="email" type="email" autocomplete="email" required maxlength="254" :disabled="busy">
    <label for="invite-code">私人邀請碼</label><input id="invite-code" v-model="invite" type="password" autocomplete="off" required maxlength="43" :disabled="busy">
    <button type="button" :disabled="busy || !email.trim() || !invite.trim()" @click="requestInvite">寄送驗證信</button>
    <label for="invite-proof">郵件驗證碼</label><input id="invite-proof" v-model="proof" type="password" autocomplete="off" required maxlength="43" :disabled="busy">
    <label for="invite-name">使用者名稱</label><input id="invite-name" v-model="username" required maxlength="40" :disabled="busy">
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
    <p class="muted">收藏管理將於後續階段加入。</p>
    <button :disabled="busy" @click="logout">登出</button>
    <button class="secondary" :disabled="busy" @click="check">重新確認登入狀態</button>
   </section>
   <button v-if="phase==='recovery'" :disabled="busy" @click="check">重新檢查登入狀態</button>
   <p v-if="message" role="status" class="message">{{ message }}</p>
  </section>
 </main>
</template>

<style>
*{box-sizing:border-box}body{margin:0;background:#f1f5f9;color:#0f172a;font-family:system-ui,sans-serif}.shell{min-height:100vh;display:grid;place-items:center;padding:24px}.card{width:min(100%,420px);background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:28px;box-shadow:0 12px 32px #0f172a0c}.eyebrow{font-size:12px;font-weight:700;letter-spacing:.1em;color:#1d4ed8}h1{font-size:28px;margin:8px 0}.muted{color:#475569;font-size:14px;line-height:1.6}form{display:grid;gap:10px;margin-top:24px}label{font-weight:600}input,button{width:100%;font:inherit;border-radius:8px;padding:12px}input{border:1px solid #94a3b8}button{border:0;background:#1d4ed8;color:white;font-weight:600;margin-top:8px;cursor:pointer}button.secondary{background:#e2e8f0;color:#0f172a}button:disabled{opacity:.5;cursor:default}.message{line-height:1.6;overflow-wrap:anywhere}
</style>

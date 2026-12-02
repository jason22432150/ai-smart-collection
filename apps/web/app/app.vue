<script setup>
const phase=ref('checking'),profile=ref(null),csrf=ref(''),email=ref(''),password=ref(''),message=ref(''),busy=ref(false);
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
function signedOut(){profile.value=null;csrf.value='';phase.value='anonymous';}
function accept(data){
 if(!data?.profile||typeof data.csrfToken!=='string')throw Error('invalid_response');
 profile.value=data.profile;csrf.value=data.csrfToken;phase.value='signedIn';
}
async function run(task){
 if(busy.value)return;
 busy.value=true;message.value='';
 try{await task();}
 catch{if(mounted){profile.value=null;csrf.value='';phase.value='recovery';message.value='目前無法確認登入狀態，請重新檢查。';}}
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
const logout=()=>run(async()=>{
 const result=await call('logout',{},csrf.value);
 if(!mounted)return;
 if(result.status===200&&result.data.signedOut===true){
  signedOut();message.value=result.data.remoteRevoked?'已登出。':'本機 Web Session 已失效，無法確認遠端撤銷。';
 }else if(result.status===401)signedOut();
 else{phase.value='recovery';profile.value=null;csrf.value='';message.value='無法確認登出結果，請重新檢查。';}
});
onMounted(()=>{mounted=true;void check();});
onBeforeUnmount(()=>{mounted=false;password.value='';csrf.value='';profile.value=null;});
</script>

<template>
 <main class="shell">
  <section class="card">
   <header><p class="eyebrow">AI SMART COLLECTION</p><h1>智慧收藏</h1><p class="muted">私人受邀帳號 · Web 登入預覽</p></header>
   <p v-if="phase==='checking'" role="status">正在確認登入狀態…</p>
   <form v-if="phase==='anonymous'" @submit.prevent="login">
    <label for="email">Email</label><input id="email" v-model="email" type="email" autocomplete="username" required maxlength="254" :disabled="busy">
    <label for="password">密碼</label><input id="password" v-model="password" type="password" autocomplete="current-password" required maxlength="512" :disabled="busy">
    <button type="submit" :disabled="busy || !email.trim() || !password">{{ busy?'登入中…':'登入' }}</button>
    <p class="muted">僅已獲邀並啟用的帳號可登入；尚未提供 Web 註冊及 Google 登入。</p>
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

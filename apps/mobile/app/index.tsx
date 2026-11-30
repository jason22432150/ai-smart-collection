import { useCallback, useEffect, useState } from 'react';
import { AppState, FlatList, Linking, Pressable, SafeAreaView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { getApiUrl, getForegroundAutoSyncEnabled, listBookmarks, PendingBookmark, queueBookmark, setApiUrl, setForegroundAutoSyncEnabled, syncQueued } from '../src/storage';
import AuthPreviewScreen from '../src/auth-preview-screen';
import {authPreviewEnabled} from '../src/auth-preview';
export default function HomeScreen(){return authPreviewEnabled?<AuthPreviewScreen/>:<DemoHomeScreen/>;}
const TOKEN_KEY='m0-demo-api-token';
function DemoHomeScreen() {
 const [url,setUrl]=useState('');
 const [apiUrl,setApiUrlField]=useState('');
 const [demoToken,setDemoToken]=useState('');
 const [items,setItems]=useState<PendingBookmark[]>([]);
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const [foregroundAutoSync,setForegroundAutoSync]=useState(false);
 const refresh=useCallback(async()=>{try{setItems(await listBookmarks());}catch(e){setMessage(String(e));}},[]);
 useEffect(()=>{
  getApiUrl().then(setApiUrlField).catch(e=>setMessage(String(e)));
  SecureStore.getItemAsync(TOKEN_KEY).then(x=>setDemoToken(x??'')).catch(e=>setMessage(String(e)));
  getForegroundAutoSyncEnabled().then(setForegroundAutoSync).catch(e=>setMessage(String(e)));
  refresh();
 },[refresh]);
 useEffect(()=>{
  let mounted=true;
  let foreground=AppState.currentState!=='background';
  const autoAttempt=async()=>{
   if(!mounted||!foreground||!foregroundAutoSync)return;
   try{
    // Use only persisted settings: an unsaved API URL or token is never uploaded.
    const [savedUrl,savedToken]=await Promise.all([getApiUrl(),SecureStore.getItemAsync(TOKEN_KEY)]);
    if(!mounted||!foreground||!savedUrl||!savedToken)return;
    const result=await syncQueued(savedUrl,savedToken);
    if(!mounted)return;
    if(result.done||result.failed)await refresh();
    if(result.done)setMessage('前景自動同步完成：'+result.done+' 筆');
   }catch{
    // Auto mode is best-effort; queued bookmarks remain on disk for retry.
    // The manual Sync button reports errors to the user.
   }
  };
  const sub=AppState.addEventListener('change',state=>{
   foreground=state==='active';
   if(foreground){void refresh();void autoAttempt();}
  });
  // No background timers or background upload claims; while open, retry once/min.
  const timer=setInterval(()=>{if(foreground)void autoAttempt();},60000);
  void autoAttempt();
  return()=>{mounted=false;clearInterval(timer);sub.remove();};
 },[refresh,foregroundAutoSync]);
 const toggleAutoSync=async(enabled:boolean)=>{
  try{
   await setForegroundAutoSyncEnabled(enabled);
   setForegroundAutoSync(enabled);
   setMessage(enabled?'已啟用前景自動同步，僅使用已儲存的 API 設定':'已關閉前景自動同步');
  }catch(e){setMessage('無法儲存同步偏好：'+String(e));}
 };
 const save=async()=>{
  try{await queueBookmark(url);setUrl('');setMessage('已在手機保存，待同步');await refresh();}
  catch(e){setMessage('收藏失敗：'+String(e));}
 };
 const saveSettings=async()=>{
  try{
   await setApiUrl(apiUrl);
   await SecureStore.setItemAsync(TOKEN_KEY,demoToken);
   setMessage('已儲存本機開發設定');
  }catch(e){setMessage(String(e));}
 };
 const sync=async()=>{
  setBusy(true);
  try{
   const r=await syncQueued(apiUrl,demoToken);
   setMessage('同步完成：'+r.done+' 筆，失敗 '+r.failed+' 筆');
   await refresh();
  }catch(e){setMessage(String(e));}
  finally{setBusy(false);}
 };
 return <SafeAreaView style={styles.root}><FlatList
  data={items} keyExtractor={r=>r.id} contentContainerStyle={styles.content}
  ListHeaderComponent={<View style={styles.section}>
   <Text style={styles.title}>智慧收藏 M0</Text>
   <Text style={styles.caption}>分享網址先儲存在手機。可手動同步，或自願開啟前景自動重試。尚未提供正式登入／AI。</Text>
   <Text style={styles.label}>手動新增網址</Text>
   <TextInput autoCapitalize="none" autoCorrect={false} value={url} onChangeText={setUrl} placeholder="https://example.com/article" style={styles.input}/>
   <Pressable style={styles.button} onPress={save} accessibilityRole="button"><Text style={styles.buttonText}>保存到手機</Text></Pressable>
   <Text style={styles.label}>API URL（真機建議 HTTPS）</Text>
   <TextInput autoCapitalize="none" autoCorrect={false} value={apiUrl} onChangeText={setApiUrlField} placeholder="https://your-api.example" style={styles.input}/>
   <Text style={styles.label}>僅供本機 PoC 使用的 Demo Token</Text>
   <TextInput secureTextEntry autoCapitalize="none" autoCorrect={false} value={demoToken} onChangeText={setDemoToken} placeholder="手動輸入本機 Token" style={styles.input}/>
   <Pressable style={styles.secondaryButton} onPress={saveSettings} accessibilityRole="button"><Text>儲存連線設定</Text></Pressable>
   <View style={styles.toggleRow}>
    <View style={styles.toggleDescription}>
     <Text style={styles.label}>前景自動重試同步（預設關閉）</Text>
     <Text style={styles.caption}>啟用後，開啟 App、返回前景及前景每 60 秒重試。收藏網址會傳送到已儲存的 API；關閉 App 時不保證背景同步。</Text>
    </View>
    <Switch accessibilityLabel="前景自動重試同步" value={foregroundAutoSync} onValueChange={toggleAutoSync}/>
   </View>
   <Pressable style={styles.button} onPress={sync} disabled={busy} accessibilityRole="button"><Text style={styles.buttonText}>{busy?'同步中…':'同步所有待傳收藏'}</Text></Pressable>
   {!!message&&<Text style={styles.message}>{message}</Text>}
   <Text style={styles.subtitle}>我的收藏（本機）</Text>
  </View>}
  renderItem={({item})=><View style={styles.card}>
   <Text numberOfLines={2} style={styles.url}>{item.originalUrl}</Text>
   <Text style={styles.caption}>{item.state==='SYNCED'?'已同步雲端':'已存本機，待同步'}</Text>
   {!!item.errorMessage&&<Text style={styles.error}>上次同步失敗：{item.errorMessage}</Text>}
   <Pressable onPress={()=>Linking.openURL(item.originalUrl).catch(e=>setMessage(String(e)))} accessibilityRole="button">
    <Text style={styles.link}>開啟原始連結</Text>
   </Pressable>
  </View>}
  ListEmptyComponent={<Text style={styles.caption}>目前尚無收藏，可從其他 App 分享網址進來。</Text>}
  /></SafeAreaView>;
}
const styles=StyleSheet.create({
 root:{flex:1,backgroundColor:'#f8fafc'},content:{padding:20,gap:10},section:{gap:12},
 title:{fontSize:26,fontWeight:'700',color:'#0f172a'},subtitle:{fontSize:19,fontWeight:'700',marginTop:16},
 caption:{color:'#64748b',fontSize:13},label:{fontWeight:'600',color:'#334155'},
 input:{borderWidth:1,borderColor:'#cbd5e1',borderRadius:10,padding:12,backgroundColor:'white'},
 button:{backgroundColor:'#1d4ed8',padding:14,borderRadius:10,alignItems:'center'},
 buttonText:{color:'white',fontWeight:'600'},
 secondaryButton:{backgroundColor:'#e2e8f0',padding:14,borderRadius:10,alignItems:'center'},
 toggleRow:{flexDirection:'row',alignItems:'center',gap:12},toggleDescription:{flex:1},
 message:{color:'#1e40af'},card:{borderColor:'#e2e8f0',borderWidth:1,backgroundColor:'white',padding:15,borderRadius:12,gap:8},
 url:{fontSize:14,color:'#0f172a'},error:{color:'#b91c1c',fontSize:12},link:{color:'#1d4ed8',fontWeight:'600'}
});

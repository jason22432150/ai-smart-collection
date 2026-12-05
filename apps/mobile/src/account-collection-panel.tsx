import {useCallback,useRef,useState} from 'react';
import {useFocusEffect} from 'expo-router';
import {Linking,Platform,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import type {SessionView,createSessionManager} from './auth-client';
import type {AccountBookmark} from './account-store';
import type {createNativeAccountCollection} from './account-collection';
import AccountSourcePanel from './account-source-panel';
import {nativeAuthConfig} from './auth-preview';
import {normalizeSharedUrl} from './share-utils';
import {bookmarkStatus,createCollectionReadGate,currentDownloadContinuation,downloadMessage,sameAccountSession} from './account-view';
import type {DownloadContinuation} from './account-sync';
type Props={
 session:SessionView;
 manager:ReturnType<typeof createSessionManager>;
 collection:ReturnType<typeof createNativeAccountCollection>;
 busy:boolean;
 run:(task:()=>Promise<void>,onError?:(e:unknown)=>void)=>Promise<void>;
 onSession:(expected:SessionView,next:SessionView)=>boolean;
 continuation:DownloadContinuation|null;
 onDownload:(expected:SessionView,next:SessionView,continuation:DownloadContinuation|null)=>boolean;
 onRecovery:()=>void;
 onMessage:(message:string)=>void;
};
export default function AccountCollectionPanel({session,manager,collection,busy,run,onSession,continuation,onDownload,onRecovery,onMessage}:Props){
 const [url,setUrl]=useState(''),[items,setItems]=useState<AccountBookmark[]>([]);
 const [loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false);
 const [limit,setLimit]=useState(20);
 const [sourceId,setSourceId]=useState<string|null>(null);
 const sourceEnabled=Platform.OS==='android'&&nativeAuthConfig.kind==='private';
 const [transfer,setTransfer]=useState<'upload'|'download'|null>(null);
 const gate=useRef(createCollectionReadGate()).current;
 const mounted=useRef(false);
 const active=()=>mounted.current&&sameAccountSession(session,manager.snapshot());
 async function reload(){
  const ticket=gate.begin();setSourceId(null);setLoading(true);setLoaded(false);setItems([]);
  try{
   const rows=await collection.list(session);
   if(mounted.current&&gate.accepts(ticket,session,manager.snapshot())){setItems(rows);setLoaded(true);}
   else if(mounted.current&&gate.current(ticket)&&!sameAccountSession(session,manager.snapshot()))onRecovery();
  }catch{
   if(mounted.current&&gate.accepts(ticket,session,manager.snapshot())){setItems([]);setLoaded(false);onMessage('無法讀取本機收藏，請重新整理。');}
   else if(mounted.current&&gate.current(ticket)&&!sameAccountSession(session,manager.snapshot()))onRecovery();
  }finally{if(mounted.current&&gate.accepts(ticket,session,manager.snapshot()))setLoading(false);}
 }
 useFocusEffect(useCallback(()=>{
  mounted.current=true;setSourceId(null);setTransfer(null);setUrl('');setItems([]);setLoaded(false);void reload();
  return()=>{mounted.current=false;gate.cancel();};
 },[session.userId,session.sessionId,manager,collection]));
 function failed(){
  if(!mounted.current)return;
  if(!active()){gate.cancel();setSourceId(null);setItems([]);setUrl('');onRecovery();}
 }
 const save=()=>void run(async()=>{
  if(!active()){failed();return;}
  const ticket=gate.begin(),value=url.trim();
  try{normalizeSharedUrl(value);}catch{onMessage('請輸入有效的 HTTP 或 HTTPS 網址。');return;}
  await collection.queue(session,value);
  if(!mounted.current||!gate.current(ticket))return;
  if(!active()){failed();return;}
  setUrl('');onMessage('網址已保存於手機（如已存在則保留原收藏）。尚未同步的收藏可稍後傳送。');
  await reload();
 },failed);
 const sync=()=>void run(async()=>{
  if(!active()){failed();return;}
  const ticket=gate.begin();
  setTransfer('upload');
  const result=await collection.sync(session).finally(()=>{if(mounted.current&&gate.current(ticket))setTransfer(null);});
  if(!mounted.current||!gate.current(ticket))return;
  if(!result.session||result.session.userId!==session.userId||!sameAccountSession(result.session,manager.snapshot())){failed();return;}
  const text='本批同步：成功 '+result.done+' 筆，失敗 '+result.failed+' 筆。'+(result.stopped?'同步已暫停，未完成收藏仍保留於手機。':'每批最多 20 筆。');
  if(!sameAccountSession(session,result.session)){
   gate.cancel();setItems([]);setUrl('');
   if(!onSession(session,result.session)){onRecovery();return;}
   onMessage(text);return;
  }
  onMessage(text);await reload();
 },failed);
 const download=(resume:boolean)=>void run(async()=>{
  if(!active()){failed();return;}
  const cursor=resume?currentDownloadContinuation(session,continuation):null;
  if(resume&&!cursor){onMessage('續接已失效，請從第一頁重新下載。');return;}
  const ticket=gate.begin();
  setTransfer('download');
  try{
   const result=await collection.download(session,cursor);
   if(!mounted.current||!gate.current(ticket))return;
   if(!result.session||!sameAccountSession(result.session,manager.snapshot())||result.session.userId!==session.userId){failed();return;}
   if(!onDownload(session,result.session,result.continuation)){onRecovery();return;}
   onMessage(downloadMessage(result));
   if(!sameAccountSession(session,result.session)){gate.cancel();setItems([]);setUrl('');return;}
   await reload();
  }catch{
   if(!mounted.current||!gate.current(ticket))return;
   if(!active()){failed();return;}
   onMessage('下載未完成；已寫入的收藏仍保留。請重新下載或重試原續接。');
   await reload();
  }finally{if(mounted.current)setTransfer(null);}
 },failed);
 const open=(item:AccountBookmark)=>void run(async()=>{
  if(!active()){failed();return;}
  await manager.accountLocal(session,async()=>{
   const value=item.originalUrl.trim();normalizeSharedUrl(value);
   if(active())await Linking.openURL(value);
  });
 },failed);
 function button(label:string,fn:()=>void,disabled=false,secondary=false){
  const off=busy||loading||disabled;
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:off}} disabled={off} onPress={fn} style={[styles.button,secondary&&styles.secondary,off&&styles.disabled]}><Text style={secondary?styles.secondaryText:styles.buttonText}>{label}</Text></Pressable>;
 }
 const queued=items.filter(r=>r.state==='QUEUED').length;
 return <View style={styles.panel}>
  <Text style={styles.heading}>我的本機收藏</Text>
  <Text style={styles.caption}>此帳號在本機保存及已下載的收藏。上傳、下載需手動操作；不會刪除尚未上傳的收藏。</Text>
  <TextInput accessibilityLabel="手動新增網址" placeholder="https://example.com/article" autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={2048} editable={!busy&&!loading} value={url} onChangeText={setUrl} style={styles.input}/>
  {button('保存到手機',save,!url.trim())}
  {button('重新整理本機收藏',()=>void run(reload,failed),false,true)}
  {button('上傳待同步收藏（最多 20 筆）',sync,!loaded||queued===0)}
  {button('從伺服器下載收藏（每批最多 500 筆）',()=>download(false))}
  {currentDownloadContinuation(session,continuation)&&button('繼續下載較舊收藏',()=>download(true),false,true)}
  {currentDownloadContinuation(session,continuation)&&<Text style={styles.caption}>尚有可續接的收藏；也可從第一頁重新下載，不會重複保存。</Text>}
  {transfer&&<Text accessibilityLiveRegion="polite" style={styles.caption}>{transfer==='upload'?'正在上傳收藏…':'正在下載並合併收藏…'}</Text>}
  {loading?<Text style={styles.caption}>讀取中…</Text>:loaded?<Text style={styles.caption}>共 {items.length} 筆，待同步 {queued} 筆</Text>:<Text style={styles.caption}>尚未成功讀取收藏。</Text>}
  {loaded&&!loading&&items.length===0&&<Text style={styles.caption}>此裝置尚無本機收藏。</Text>}
  {loaded&&!loading&&items.slice(0,limit).map(item=><View key={item.id} style={styles.item}>
   <Text numberOfLines={3} style={styles.link}>{item.originalUrl}</Text>
   <Text style={styles.caption}>{bookmarkStatus(item)}</Text>
   {button('開啟原始網址',()=>open(item),false,true)}
   {sourceEnabled&&item.state==='SYNCED'&&item.remoteId!==null&&button('文章與版本',()=>setSourceId(item.remoteId),false,true)}
   {sourceEnabled&&item.state==='QUEUED'&&<Text style={styles.caption}>上傳後即可查詢文章版本。</Text>}
   {sourceEnabled&&item.remoteId!==null&&sourceId===item.remoteId&&<AccountSourcePanel key={item.remoteId+':'+session.sessionId} bookmarkId={item.remoteId} session={session} manager={manager} busy={busy} run={run} onRecovery={onRecovery} onClose={()=>setSourceId(null)}/>}
  </View>)}
  {loaded&&!loading&&items.length>limit&&button('顯示更多收藏',()=>setLimit(v=>v+20),false,true)}
 </View>;
}
const styles=StyleSheet.create({
 panel:{gap:10,padding:12,borderWidth:1,borderColor:'#cbd5e1',borderRadius:12},
 heading:{fontSize:19,fontWeight:'700',color:'#0f172a'},caption:{fontSize:13,color:'#475569'},
 input:{backgroundColor:'white',borderWidth:1,borderColor:'#cbd5e1',borderRadius:10,padding:12},
 button:{padding:12,borderRadius:10,alignItems:'center',backgroundColor:'#1d4ed8'},
 secondary:{backgroundColor:'#e2e8f0'},disabled:{opacity:0.45},
 buttonText:{color:'white',fontWeight:'600'},secondaryText:{color:'#0f172a',fontWeight:'600'},
 item:{gap:8,padding:10,backgroundColor:'white',borderRadius:10},link:{color:'#0f172a'}
});

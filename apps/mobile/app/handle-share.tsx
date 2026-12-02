import { useEffect, useMemo, useRef, useState } from 'react';
import { useIncomingShare } from 'expo-sharing';
import { router } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { queueBookmark } from '../src/storage';
import { extractSharedWebUrls } from '../src/share-utils';
import {authPreviewEnabled} from '../src/auth-preview';
import {getRuntime} from '../src/auth-runtime';
import {prepareShare,reviewShare,saveReviewedShare,shareReviewMatches} from '../src/account-share';
import type {ShareReview} from '../src/account-share';
export default function HandleShare(){
 if(authPreviewEnabled)return <AccountHandleShare/>;
 return <DemoHandleShare/>;
}
function AccountHandleShare(){
 const {sharedPayloads,clearSharedPayloads,isResolving}=useIncomingShare();
 const payload=useMemo(()=>prepareShare(sharedPayloads),[sharedPayloads]);
 const latest=useRef(payload.payloadKey);latest.current=payload.payloadKey;
 const mounted=useRef(false),running=useRef(false);
 const [review,setReview]=useState<ShareReview|null>(null);
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const [savedKey,setSavedKey]=useState<string|null>(null);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  setReview(null);
  if(sharedPayloads.length>0){setSavedKey(null);setMessage('');}
 },[payload.payloadKey]);
 async function run(task:()=>Promise<void>){
  if(running.current)return;
  running.current=true;setBusy(true);setMessage('');
  try{await task();}catch{if(mounted.current)setMessage('操作未完成；未清除分享內容。若已有部分收藏寫入，重試不會重複保存。');}
  finally{running.current=false;if(mounted.current)setBusy(false);}
 }
 const identify=()=>void run(async()=>{
  const key=payload.payloadKey;
  const rt=getRuntime();
  // Warm, confirmed session works offline. Cold restore explicitly checks server.
  const session=rt.manager.snapshot()??await rt.manager.restore();
  if(!mounted.current||latest.current!==key)return;
  if(!session){setReview(null);setMessage('尚未登入。請先回首頁登入，再從來源 App 分享。');return;}
  // Verify exact session and expiry without fetching anything else.
  const confirmed=await rt.manager.accountLocal(session,async(_origin,v)=>v);
  if(!mounted.current||latest.current!==key)return;
  setReview(reviewShare(payload,confirmed));
 });
 const save=()=>void run(async()=>{
  const rt=getRuntime(),target=review;
  if(!target||!shareReviewMatches(target,latest.current,rt.manager.snapshot())){
   setReview(null);setMessage('帳號或分享內容已變更，請重新確認。');return;
  }
  await saveReviewedShare(target,latest.current,rt.manager.snapshot(),rt.collection.queueMany);
  if(!mounted.current||latest.current!==target.payloadKey)return;
  setSavedKey(target.payloadKey);setReview(null);
  // Never clear a newer payload or claim upload success.
  clearSharedPayloads();
  setMessage('已保存於原確認帳號的手機佇列，尚未同步。');
 });
 const visibleReview=review&&review.payloadKey===payload.payloadKey?review:null;
 const saved=savedKey!==null&&(savedKey===payload.payloadKey||sharedPayloads.length===0);
 function button(label:string,fn:()=>void,disabled=false){
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:busy||disabled}} disabled={busy||disabled} style={[styles.button,(busy||disabled)&&styles.disabled]} onPress={fn}><Text style={styles.buttonText}>{label}</Text></Pressable>;
 }
 return <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
  <Text style={styles.title}>智慧收藏 · 分享保存</Text>
  {isResolving?<ActivityIndicator/>:<>
   {!saved&&<Text style={styles.info}>{payload.urls.length===0?'沒有可保存的 HTTP/HTTPS 網址。圖片及附件尚未支援。':payload.supported?'請先確認保存帳號；不會自動上傳。':'一次最多保存 20 個網址，請分批分享。'}</Text>}
   {!saved&&payload.urls.slice(0,20).map(url=><Text key={url} numberOfLines={2} style={styles.info}>{url}</Text>)}
   {!saved&&payload.supported&&!visibleReview&&button('確認目前登入帳號',identify)}
   {!saved&&visibleReview&&<>
    <Text style={styles.info}>保存至：{visibleReview.session.profile.username}（{visibleReview.session.profile.email??'Google 帳號'}）</Text>
    {button('確認保存到此帳號',save)}
    {button('取消帳號確認',()=>setReview(null))}
   </>}
  </>}
  {!!message&&<Text accessibilityLiveRegion="polite" style={styles.info}>{message}</Text>}
  {button('回到首頁',()=>router.replace('/'))}
 </ScrollView>;
}
function DemoHandleShare() {
 const { sharedPayloads, clearSharedPayloads, isResolving }=useIncomingShare();
 const [message,setMessage]=useState('正在辨識分享內容…');
 const processingKey=useRef<string|null>(null);
 const urls=useMemo(()=>extractSharedWebUrls(sharedPayloads),[sharedPayloads]);
 useEffect(()=>{
  if(!sharedPayloads.length)return;
  const key=JSON.stringify(sharedPayloads);
  if(processingKey.current===key)return;
  processingKey.current=key;
  let cancelled=false;
  (async()=>{
   try {
    if(!urls.length){setMessage('收到分享，但尚無可保存的網址；圖片與附件留待後續版本。');return;}
    for(const url of urls)await queueBookmark(url);
    if(cancelled)return;
    clearSharedPayloads();
    setMessage('已存入手機待同步佇列，可回首頁同步。');
   }catch(e){if(!cancelled)setMessage('無法儲存：'+String(e));}
  })();
  return ()=>{cancelled=true};
 },[sharedPayloads,urls,clearSharedPayloads]);
 return <View style={styles.container}>
  <Text style={styles.title}>智慧收藏</Text>
  {isResolving?<ActivityIndicator/>:<Text style={styles.info}>{message}</Text>}
  <Pressable accessibilityRole="button" style={styles.button} onPress={()=>router.replace('/')}>
   <Text style={styles.buttonText}>回到收藏列表</Text>
  </Pressable>
 </View>;
}
const styles=StyleSheet.create({
 container:{flex:1,padding:24,justifyContent:'center',gap:16,backgroundColor:'#f8fafc'},
 title:{fontSize:26,fontWeight:'700',color:'#0f172a'},
 info:{fontSize:16,color:'#334155'},
 button:{backgroundColor:'#1d4ed8',padding:14,borderRadius:10,alignItems:'center'},
 disabled:{opacity:0.45},
 buttonText:{color:'white',fontWeight:'600'}
});

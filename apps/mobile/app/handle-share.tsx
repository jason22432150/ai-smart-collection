import { useEffect, useMemo, useState } from 'react';
import { useIncomingShare } from 'expo-sharing';
import { router } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { queueBookmark } from '../src/storage';
function firstUrl(text: string): string | null {
 const match=text.match(/https?:\/\/[^\s<>'"]+/i);
 return match?.[0]??null;
}
export default function HandleShare() {
 const { sharedPayloads, clearSharedPayloads, isResolving }=useIncomingShare();
 const [message,setMessage]=useState('正在辨識分享內容…');
 const urls=useMemo(()=>sharedPayloads.map(p=>firstUrl(p.value??'')).filter((x):x is string=>!!x),[sharedPayloads]);
 useEffect(()=>{
  if(!sharedPayloads.length)return;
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
 buttonText:{color:'white',fontWeight:'600'}
});

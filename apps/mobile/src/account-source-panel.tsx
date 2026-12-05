import {useEffect,useRef,useState} from 'react';
import {Alert,AppState,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {randomUUID} from 'expo-crypto';
import {AuthClientError,validSourceAiModel} from './auth-client';
import type {SessionView,SourceTask,SourceOperation,SourceVersion,SourceArticle,SourceAnalysis,SourceAiJob,createSessionManager} from './auth-client';
import {sameAccountSession} from './account-view';
const labels={AWAITING_POLICY:'等待授權',POLICY_REVIEW:'權限審查中',FETCH_LEASE:'擷取文章中',RETRY_WAIT:'等待重新擷取',VALIDATED:'傳輸驗證完成（未保存）',CAPTURED:'文章保存完成',POLICY_DENIED:'權限不足',FAILED:'擷取失敗',CANCELLED:'任務取消'};
const categories:Record<string,string>={TECHNOLOGY:'科技',SCIENCE:'科學',BUSINESS:'商業',HEALTH:'健康',EDUCATION:'教育',CULTURE:'文化',LIFESTYLE:'生活',OTHER:'其他'};
const jobLabels={AWAITING_APPROVAL:'等待授權',APPROVED:'已授權',RUNNING:'AI 分析中',COMPLETED:'分析完成',FAILED:'分析失敗',EXPIRED:'任務已過期',REVOKED:'授權已撤銷'};
const activeJobs=['AWAITING_APPROVAL','APPROVED','RUNNING'];
const activeStatuses=['AWAITING_POLICY','POLICY_REVIEW','FETCH_LEASE','RETRY_WAIT'];
type Props={bookmarkId:string;session:SessionView;manager:ReturnType<typeof createSessionManager>;busy:boolean;run:(work:()=>Promise<void>,onError?:(e:unknown)=>void)=>Promise<void>;onRecovery:()=>void;onClose:()=>void};
export default function AccountSourcePanel({bookmarkId,session,manager,busy,run,onRecovery,onClose}:Props){
 const [versions,setVersions]=useState<readonly SourceVersion[]>([]),[cursor,setCursor]=useState<string|null>(null),[loaded,setLoaded]=useState(false);
 const [article,setArticle]=useState<SourceArticle|null>(null),[task,setTask]=useState<SourceTask|null>(null),[notice,setNotice]=useState('');
 const [analyses,setAnalyses]=useState<readonly SourceAnalysis[]>([]),[analysisId,setAnalysisId]=useState<string|null>(null),[analysisLoaded,setAnalysisLoaded]=useState(false);
 const [aiJob,setAiJob]=useState<SourceAiJob|null>(null),[aiModel,setAiModel]=useState(''),[aiConsent,setAiConsent]=useState(false),[aiStorageConsent,setAiStorageConsent]=useState(false);
 const aiPending=useRef<{snapshotId:string;model:string;requestId:string}|null>(null);
 const aiExpiry=useRef<ReturnType<typeof setTimeout>|null>(null),articleIdentity=useRef<string|null>(null);
 const mounted=useRef(false),epoch=useRef(0),expiry=useRef<ReturnType<typeof setTimeout>|null>(null);
 const pending=useRef<{requestId:string;operation:SourceOperation}|null>(null);
 const live=(ticket:number)=>mounted.current&&epoch.current===ticket&&AppState.currentState==='active'&&sameAccountSession(session,manager.snapshot());
 function clearAnalyses(){if(aiExpiry.current!==null)clearTimeout(aiExpiry.current);aiExpiry.current=null;setAnalyses([]);setAnalysisId(null);setAnalysisLoaded(false);}
 function clearArticle(){setAiConsent(false);setAiStorageConsent(false);clearAnalyses();articleIdentity.current=null;if(expiry.current!==null)clearTimeout(expiry.current);expiry.current=null;setArticle(null);}
 useEffect(()=>{
  mounted.current=true;
  const sub=AppState.addEventListener('change',state=>{
   if(state!=='active'){epoch.current++;clearArticle();setVersions([]);setCursor(null);setLoaded(false);setTask(null);pending.current=null;setAiJob(null);setAiModel('');aiPending.current=null;setNotice('已離開前景，請重新載入。');}
  });
  return()=>{mounted.current=false;epoch.current++;if(expiry.current!==null)clearTimeout(expiry.current);if(aiExpiry.current!==null)clearTimeout(aiExpiry.current);articleIdentity.current=null;sub.remove();pending.current=null;aiPending.current=null;};
 },[bookmarkId,session.sessionId,session.userId]);
 function failure(e:unknown,ticket:number){
  if(!mounted.current||ticket!==epoch.current)return;
  clearArticle();
  if(!sameAccountSession(session,manager.snapshot())){onRecovery();return;}
  if(e instanceof AuthClientError&&e.kind==='not_found'){setVersions([]);setCursor(null);setLoaded(false);setNotice('文章或任務不存在、已過期、權限已變更，或服務尚未啟用。');}
  else if(e instanceof AuthClientError&&e.kind==='invalid')setNotice('請重新確認登入狀態，再開啟文章面板；舊任務不會自動重送。');
  else setNotice('目前無法確認操作結果，請手動重試。');
 }
 function perform(work:(ticket:number)=>Promise<void>){
  const ticket=epoch.current;
  if(!live(ticket))return;
  void run(async()=>{try{await work(ticket);}catch(e){failure(e,ticket);}});
 }
 async function load(ticket:number,after:string|null){
  clearArticle();setNotice('');
  const page=await manager.listSourceSnapshots(session,bookmarkId,after);
  if(!live(ticket))return;
  const previous=after===null?[]:versions,seen=new Set(previous.map(v=>v.snapshotId));
  if(page.data.some(v=>seen.has(v.snapshotId))){setVersions([]);setCursor(null);setLoaded(false);setNotice('版本清單已變更，請重新載入。');return;}
  setVersions([...previous,...page.data]);setCursor(page.nextCursor);setLoaded(true);
 }
 const read=(version:SourceVersion)=>perform(async ticket=>{
  clearArticle();setNotice('');
  const data=await manager.readSourceSnapshot(session,bookmarkId,version.snapshotId);
  if(!live(ticket))return;
  const remaining=Date.parse(data.retentionUntil)-Date.now();
  if(remaining<=0){setNotice('文章已過期。');return;}
  articleIdentity.current=data.snapshotId;setArticle(data);expiry.current=setTimeout(()=>{if(live(ticket)){clearArticle();setNotice('閱讀權限需重新確認，請再次開啟文章。');}},Math.min(remaining,60000));
 });
 async function readAnalyses(ticket:number,selected:SourceArticle){
  const snapshotId=selected.snapshotId;
  clearAnalyses();setNotice('');
  const data=await manager.listSourceAnalyses(session,bookmarkId,snapshotId);
  if(!live(ticket)||articleIdentity.current!==snapshotId)return;
  const remaining=Math.min(Date.parse(selected.retentionUntil),...data.map(v=>Date.parse(v.retentionUntil)))-Date.now();
  if(!Number.isFinite(remaining)||remaining<=0){setNotice('分析結果已過期，請重新讀取文章。');return;}
  setAnalyses(data);setAnalysisId(data[0]?.analysisId??null);setAnalysisLoaded(true);
  aiExpiry.current=setTimeout(()=>{if(live(ticket)){clearAnalyses();setNotice('分析閱讀權限需重新確認。');}},Math.min(remaining,60000));
 }
 const loadAnalyses=()=>perform(async ticket=>{if(article)await readAnalyses(ticket,article);});
 const submitAi=()=>perform(async ticket=>{
  const selected=article,model=aiModel.trim();
  if(!selected||selected.coverage!=='PARTIAL'||articleIdentity.current!==selected.snapshotId||!validSourceAiModel(model)||!aiConsent||!aiStorageConsent)return;
  if(aiJob&&activeJobs.includes(aiJob.status)&&Date.parse(aiJob.expiresAt)>Date.now())return;
  if(aiPending.current&&(aiPending.current.snapshotId!==selected.snapshotId||aiPending.current.model!==model)){setNotice('前次提交結果不明，請使用原文章版本及模型重試。');return;}
  if(!aiPending.current)aiPending.current={snapshotId:selected.snapshotId,model,requestId:randomUUID()};
  const receipt=await manager.createSourceAiJob(session,bookmarkId,selected.snapshotId,aiPending.current.requestId,model,aiConsent,aiStorageConsent);
  if(!live(ticket))return;
  aiPending.current=null;setAiJob(receipt);setAiConsent(false);setAiStorageConsent(false);setNotice('已提交 AI 分析任務，仍需獨立授權與模型服務。');
  if(receipt.status==='COMPLETED'&&articleIdentity.current===selected.snapshotId)await readAnalyses(ticket,selected);
 });
 const refreshAi=()=>perform(async ticket=>{
  if(!aiJob)return;
  const updated=await manager.getSourceAiJob(session,aiJob);
  if(!live(ticket))return;
  setAiJob(updated);
  if(updated.status==='COMPLETED'){
   if(article&&articleIdentity.current===updated.snapshotId)await readAnalyses(ticket,article);
   else setNotice('分析已完成，請重新閱讀原文章版本並載入 AI 分析。');
  }
 });
 const submit=(operation:SourceOperation)=>{
  const ticket=epoch.current;
  if(busy||!live(ticket)||task&&activeStatuses.includes(task.status)&&Date.parse(task.expiresAt)>Date.now())return;
  Alert.alert(operation==='INITIAL_CAPTURE'?'擷取文章':'重新擷取','提交任務不代表已取得讀取或保存權限。',[{text:'取消',style:'cancel'},{text:'確認',onPress:()=>{
   if(!live(ticket))return;
   perform(async current=>{
    clearArticle();
    if(!pending.current||pending.current.operation!==operation)pending.current={requestId:randomUUID(),operation};
    const receipt=await manager.createSourceTask(session,bookmarkId,pending.current.requestId,operation);
    if(!live(current))return;
    pending.current=null;setTask(receipt);setNotice('已提交任務，等待授權及擷取服務處理。');
   });
  }}]);
 };
 const status=()=>perform(async ticket=>{
  if(!task)return;
  clearArticle();
  if(Date.parse(task.expiresAt)<=Date.now()){setTask(null);setNotice('任務已過期，可重新確認版本。');return;}
  const updated=await manager.getSourceTask(session,bookmarkId,task);
  if(!live(ticket))return;
  setTask(updated);
  if(updated.status==='CAPTURED')await load(ticket,null);
 });
 function button(label:string,action:()=>void,disabled=false){
  const off=busy||disabled;
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:off}} disabled={off} style={[styles.button,off&&styles.disabled]} onPress={action}><Text style={styles.buttonText}>{label}</Text></Pressable>;
 }
 const waiting=!!task&&activeStatuses.includes(task.status)&&Date.parse(task.expiresAt)>Date.now();
 return <View style={styles.panel}>
  <Text style={styles.title}>文章與版本</Text>
  <Text style={styles.caption}>私人文章 · 僅顯示有保存權限的內容。尚未同步的收藏需先上傳。</Text>
  {button('擷取文章',()=>submit('INITIAL_CAPTURE'),waiting)}
  {button('重新擷取',()=>submit('REFRESH_SOURCE'),waiting)}
  {!!task&&<View style={styles.version}><Text style={styles.label}>任務：{labels[task.status]}</Text><Text style={styles.caption}>期限：{new Date(task.expiresAt).toLocaleString('zh-TW')}</Text>{task.attemptCount!==undefined&&<Text>嘗試次數：{task.attemptCount} / 3</Text>}{button('查詢擷取進度',status)}</View>}
  {button('重新載入文章版本',()=>perform(ticket=>load(ticket,null)))}
  {loaded&&!versions.length&&<Text style={styles.caption}>目前沒有可讀取的文章版本。</Text>}
  {versions.map(v=><View key={v.snapshotId} style={styles.version}><Text style={styles.label}>{new Date(v.capturedAt).toLocaleString('zh-TW')}</Text><Text style={styles.caption}>保存期限：{new Date(v.retentionUntil).toLocaleString('zh-TW')} · {v.coverage==='PARTIAL'?'部分正文':'僅摘要資料'}</Text>{button('閱讀此版本',()=>read(v))}</View>)}
  {cursor!==null&&button('載入更多文章版本',()=>perform(ticket=>load(ticket,cursor)))}
  {article&&<View style={styles.version}><Text style={styles.title}>{article.metadata.title||'文章正文'}</Text>{!!article.metadata.author&&<Text>{article.metadata.author}</Text>}{!!article.metadata.description&&<Text>{article.metadata.description}</Text>}<Text style={styles.caption}>來源內容未經信任驗證 · {article.truncated?'內容已截短':'僅呈現已保存內容'}</Text><Text style={styles.body}>{article.articleText||'此版本沒有正文。'}</Text><Text style={styles.title}>AI 分析</Text><Text style={styles.caption}>分析任務須經獨立授權；目前僅接受本機 OpenAI-compatible 模型，正式模型服務尚未啟用。</Text>{article.coverage==='PARTIAL'&&<View style={styles.version}><Text style={styles.label}>模型識別名稱</Text><TextInput accessibilityLabel="模型識別名稱" style={styles.input} value={aiModel} onChangeText={v=>{setAiModel(v);setAiConsent(false);setAiStorageConsent(false);}} autoCapitalize="none" autoCorrect={false} maxLength={128} editable={!busy} placeholder="管理者提供的模型名稱"/>{button((aiConsent?'✓ ':'□ ')+'同意將此版本正文提供指定本機模型分析',()=>setAiConsent(v=>!v))}{button((aiStorageConsent?'✓ ':'□ ')+'同意保存此次 AI 分析結果（受保存權與期限限制）',()=>setAiStorageConsent(v=>!v))}{button('提交 AI 分析',submitAi,!validSourceAiModel(aiModel.trim())||!aiConsent||!aiStorageConsent||!!aiJob&&activeJobs.includes(aiJob.status)&&Date.parse(aiJob.expiresAt)>Date.now())}</View>}{aiPending.current&&<Text style={styles.caption}>前次提交尚未確認；請使用相同文章及模型重新提交。</Text>}{button('載入 AI 分析',loadAnalyses)}{analysisLoaded&&!analyses.length&&<Text style={styles.caption}>此文章版本沒有可讀取的 AI 分析。</Text>}{analyses.map(a=><View key={a.analysisId} style={styles.version}>{button((a.analysisId===analysisId?'目前版本：':'切換版本：')+a.provider+' / '+a.model+' · '+new Date(a.createdAt).toLocaleString('zh-TW'),()=>setAnalysisId(a.analysisId))}{a.analysisId===analysisId&&<View style={styles.version}><Text style={styles.caption}>AI 生成，未經獨立事實查證 · 部分來源內容 · Prompt v{a.promptVersion}</Text><Text style={styles.caption}>保存期限：{new Date(a.retentionUntil).toLocaleString('zh-TW')}</Text><Text style={styles.label}>智慧摘要</Text><Text style={styles.body}>{a.result.summary}</Text><Text style={styles.label}>文章重點</Text>{a.result.keyPoints.map((p,i)=><View key={i}><Text style={styles.body}>{i+1}. {p.text}</Text><Text style={styles.caption}>原文引句：{p.evidence}</Text></View>)}<Text>分類：{categories[a.result.category]}</Text><Text>標籤：{a.result.tags.join('、')||'無'}</Text></View>}</View>)}{analyses.length>0&&button('關閉 AI 分析',clearAnalyses)}{button('關閉正文',clearArticle)}</View>}
  {aiJob&&<View style={styles.version}><Text style={styles.label}>AI 任務：{jobLabels[aiJob.status]}</Text><Text style={styles.caption}>{aiJob.provider} / {aiJob.model} · 期限：{new Date(aiJob.expiresAt).toLocaleString('zh-TW')}</Text>{button('查詢 AI 分析進度',refreshAi)}</View>}
  {!!notice&&<Text accessibilityLiveRegion="polite" style={styles.caption}>{notice}</Text>}
  {button('關閉文章與版本',onClose)}
 </View>;
}
const styles=StyleSheet.create({input:{borderWidth:1,borderColor:'#cbd5e1',borderRadius:8,padding:10,color:'#0f172a'},panel:{gap:10,padding:12,borderWidth:1,borderColor:'#cbd5e1',borderRadius:12},title:{fontSize:20,fontWeight:'700',color:'#0f172a'},caption:{fontSize:13,color:'#475569'},label:{fontWeight:'600',color:'#334155'},version:{padding:12,gap:8,backgroundColor:'white',borderRadius:10},button:{padding:12,borderRadius:10,backgroundColor:'#e2e8f0',alignItems:'center'},disabled:{opacity:0.45},buttonText:{color:'#0f172a',fontWeight:'600'},body:{fontSize:16,lineHeight:26,color:'#0f172a'}});

import { emptyPlan } from '../domain/plan';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Link, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Picker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { manifest, findDeck } from '../content';
import { BACKUP_LIMIT, encodeBackup, previewBackup, previewSingle, type BackupEntry, type Payload } from '../domain/backup';
import { emptyProgress } from '../domain/flashcards';
import { emptyRecitations } from '../domain/recitations';
import { progressStore } from '../storage/database';
import { GUEST_SCOPE } from '../storage/progressStore';
import { useLearning } from '../sync/LearningProvider';
import { useAuth } from '../auth/AuthProvider';
import { readLegacy, request } from '../api/client';
export default function Backup(){
 const params=useLocalSearchParams<{deckKey?:string}>();const learning=useLearning();const auth=useAuth();const [key,setKey]=useState(findDeck(params.deckKey).deckKey);const deck=findDeck(key);
 const [text,setText]=useState(''),[code,setCode]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [preview,setPreview]=useState<BackupEntry[]|null>(null);const [local,setLocal]=useState<Awaited<ReturnType<typeof progressStore.backups>>>([]);
 const [remote,setRemote]=useState<{id:number;revision:number;createdAt:string;reason:string}[]>([]);
 const id=`${learning.scope}|${key}`;const current=useRef(id);current.current=id;
 useEffect(()=>{setPreview(null);setLocal([]);setRemote([]);setNotice('');setError('');setText('');setCode('');},[id]);
 const locked=busy||learning.loading||learning.saving;
 function b(label:string,action:()=>void,selected=false,off=false){return <Pressable key={label} accessibilityRole="button" disabled={locked||off} accessibilityState={{selected,disabled:locked||off}} onPress={action} style={[s.button,selected&&s.selected,(locked||off)&&s.dim]}><Text style={[s.buttonText,selected&&s.white]}>{label}</Text></Pressable>;}
 async function run(fn:(target:string)=>Promise<void>){const target=id;setBusy(true);setError('');try{await fn(target);}catch(e){if(current.current===target)setError(String(e));}finally{if(current.current===target)setBusy(false);else setBusy(false);}}
 function validateAll(value=text){try{const entries=previewBackup(value,manifest);setPreview(entries);setNotice(`校验通过：${entries.length} 套教材。将备份并替换这些教材，其余教材不受影响。`);setError('');}catch(e){setPreview(null);setError(String(e));}}
 function validateSingle(value=text){try{const p=previewSingle(value,deck);setPreview([p.entry]);setNotice(`${deck.title}：${p.notice}。替换前保留备份与导入原文。`);setError('');}catch(e){setPreview(null);setError(String(e));}}
 function confirm(entries:BackupEntry[],reason='restore',source=text){const target=id;Alert.alert('确认替换这些教材进度？',entries.map(e=>findDeck(e.deckKey).title).join('、')+'。替换前会保存本机备份，之后按正常版本控制同步。',[
  {text:'取消',style:'cancel'},{text:'备份并替换',onPress:()=>{if(current.current!==target)return;void run(async guard=>{await progressStore.replaceMany<Payload>(learning.scope,entries,reason,source);if(current.current===guard){setPreview(null);setNotice('已保存本机，联网后自动同步。');}});}},
 ]);}
 async function exportFile(){await run(async target=>{const rows=await progressStore.readMany<Payload>(learning.scope,manifest.map(d=>d.deckKey));const data=encodeBackup(rows.map(r=>({deckKey:r.deckKey,payload:r.payload})),manifest);if(current.current!==target)return;
  const file=new File(Paths.cache,`review-progress-${Date.now()}.json`);file.create();file.write(data);if(!await Sharing.isAvailableAsync())throw new Error('此设备暂不支持文件分享。');await Sharing.shareAsync(file.uri,{mimeType:'application/json',UTI:'public.json',dialogTitle:'保存 Review 全部进度'});
 });}
 async function pick(){await run(async target=>{const result=await Picker.getDocumentAsync({type:['application/json','text/plain'],copyToCacheDirectory:true});if(result.canceled||current.current!==target)return;const asset=result.assets[0];const file=new File(asset.uri);if((asset.size??file.size)>BACKUP_LIMIT)throw new Error('备份文件超过 2 MiB。');const value=await file.text();if(current.current!==target)return;setText(value);if(JSON.parse(value).app==='review-mobile-backup')validateAll(value);else validateSingle(value);});}
 async function legacy(all:boolean){await run(async target=>{
  const entries:BackupEntry[]=[];const messages:string[]=[];const raw:Record<string,unknown>={};
  for(const d of all?manifest.filter(d=>d.kind!=='plan'):[deck]){try{const data=await readLegacy(auth.base,code,d.deckKey);raw[d.deckKey]=data;const p=previewSingle(JSON.stringify(data),d);entries.push(p.entry);messages.push(`${d.title}：${p.notice}`);}catch(e){messages.push(`${d.title}：${String(e)}`);}if(current.current!==target)return;}
  setText(JSON.stringify({legacySources:raw}));setPreview(entries.length?entries:null);setNotice(messages.join('\n')+'\n仅预览，不会自动写入。确认后仅替换读取成功的教材。');
 });}
 async function guest(){await run(async target=>{const rows=await progressStore.readMany<Payload>(GUEST_SCOPE,manifest.map(d=>d.deckKey));const entries=rows.filter(r=>r.localRevision>0).map(r=>({deckKey:r.deckKey,payload:r.payload}));if(current.current!==target)return;if(!entries.length){setNotice('暂无访客学习记录。');return;}setPreview(entries);setText(encodeBackup(entries,manifest));setNotice(`访客空间有 ${entries.length} 套教材的记录，确认后备份并替换当前账号对应教材。`);});}
 async function cloud(){await run(async target=>{if(!auth.session)return;const value=await request<{backups:typeof remote}>(auth.base,`/progress/backups?deckKey=${encodeURIComponent(key)}`,undefined,auth.session.token);if(current.current===target){setRemote(value.backups);setNotice(value.backups.length?'已读取云端备份列表。':'暂无云端备份。');}});}
 return <SafeAreaView style={s.safe}><ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
 <Link href="/" style={s.link}>‹ 返回教材首页</Link><Text style={s.title}>进度与备份</Text><Text style={s.body}>{auth.session?'当前账号':'访客空间'}。文件只包含学习进度；请将导出文件保存到你自己的位置。</Text>
 <View style={s.card}><Text style={s.heading}>全部教材</Text>{b('导出全部进度为文件',()=>{void exportFile();})}{b('选择备份文件并预览',()=>{void pick();})}{auth.session&&b('预览访客进度迁入',()=>{void guest();})}</View>
 <View style={s.card}><Text style={s.heading}>教材与旧进度迁移</Text><View style={s.controls}>{manifest.map(d=>b(d.title,()=>setKey(d.deckKey),d.deckKey===key))}</View>
 <TextInput accessibilityLabel="导入进度文本" multiline value={text} onChangeText={v=>{setText(v);setPreview(null);}} autoCapitalize="none" autoCorrect={false} style={s.textarea}/>
 <View style={s.controls}>{b('校验全教材备份',()=>validateAll(),false,!text.trim())}{b('按所选教材校验网页导出',()=>validateSingle(),false,!text.trim())}</View>
 <TextInput accessibilityLabel="旧同步码" placeholder="旧网页同步码" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} style={s.input}/>
 <View style={s.controls}>{b('读取当前教材并预览',()=>{void legacy(false);},false,!code.trim()||!auth.base||deck.kind==='plan')}{b('逐套读取全部旧进度',()=>{void legacy(true);},false,!code.trim()||!auth.base)}</View>
 <Text style={s.note}>词卡与古诗文需要先在旧网页逐套上传进度；期中计划通过网页导出文件迁入，不使用旧同步码。读取失败的教材会保留原记录，未知条目的原文保存在本机。</Text>
 </View>
 {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}{!!notice&&<Text accessibilityLiveRegion="polite" style={s.body}>{notice}</Text>}
 {preview&&<View style={s.card}><Text style={s.heading}>待确认：{preview.map(e=>findDeck(e.deckKey).title).join('、')}</Text>{b('确认备份并替换预览进度',()=>confirm(preview))}</View>}
 <View style={s.card}><Text style={s.heading}>{deck.title} · 备份与恢复</Text><View style={s.controls}>
 {b('查看本机最近备份',()=>{void run(async target=>{const rows=await progressStore.backups(learning.scope,key);if(current.current===target){setLocal(rows);setNotice(rows.length?'已读取本机备份。':'暂无本机备份。');}});})}
 {b('查看云端最近备份',()=>{void cloud();},false,!auth.session)}
 {b('查看上次导入原文',()=>{void run(async target=>{const rows=await progressStore.sources(learning.scope,key);if(current.current===target){setText(rows[0]?.source_text??'');setPreview(null);setNotice(rows.length?'原文已显示在导入文本中。':'暂无导入原文。');}});})}
 {b('重置所选教材',()=>confirm([{deckKey:key,payload:deck.kind==='plan'?emptyPlan():deck.kind==='recitations'?emptyRecitations():emptyProgress()}],'reset',''))}
 </View>
 {local.map(item=><View key={item.id} style={s.card}><Text style={s.note}>本机 {new Date(item.created_at).toLocaleString()} · {item.reason}</Text>{b(`预览本机备份 #${item.id}`,()=>{try{const entries=previewBackup(encodeBackup([{deckKey:key,payload:JSON.parse(item.payload_json)}],manifest),manifest);setText(encodeBackup(entries,manifest));setPreview(entries);setNotice('已预览本机备份，请确认后恢复。');}catch(e){setError(String(e));}})}</View>)}
 {remote.map(item=><View key={item.id} style={s.card}><Text style={s.note}>云端版本 {item.revision} · {new Date(item.createdAt).toLocaleString()} · {item.reason}</Text>{b(`预览云端备份 #${item.id}`,()=>{void run(async target=>{const value=await request<{deckKey:string;payload:Payload}>(auth.base,`/progress/backups/${item.id}`,undefined,auth.session?.token);if(value.deckKey!==key)throw new Error('云端备份教材不匹配。');const serialized=encodeBackup([value],manifest);if(current.current===target){setText(serialized);setPreview(previewBackup(serialized,manifest));setNotice('已预览云端备份，请确认后恢复。');}});})}</View>)}
 </View></ScrollView></SafeAreaView>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:'#f6f3ec'},page:{padding:24,paddingBottom:60,gap:20,maxWidth:1100,width:'100%',alignSelf:'center'},title:{fontSize:30,color:'#28392d',fontWeight:'700'},heading:{fontSize:21,color:'#28392d',fontWeight:'600'},body:{fontSize:17,lineHeight:28,color:'#485247'},note:{fontSize:15,lineHeight:24,color:'#77766b'},link:{fontSize:17,color:'#35664b',paddingVertical:14},card:{padding:22,borderRadius:16,backgroundColor:'#fffdf8',borderWidth:1,borderColor:'#e4ddcf',gap:16},controls:{flexDirection:'row',flexWrap:'wrap',gap:10},button:{minHeight:48,padding:14,borderRadius:10,backgroundColor:'#eee9df',justifyContent:'center'},buttonText:{fontSize:17,color:'#28392d'},selected:{backgroundColor:'#35664b'},white:{color:'white'},dim:{opacity:.5},input:{minHeight:54,padding:14,borderWidth:1,borderColor:'#bcc4b5',borderRadius:10,fontSize:18,color:'#28392d'},textarea:{minHeight:150,maxHeight:300,padding:14,borderWidth:1,borderColor:'#bcc4b5',borderRadius:10,fontSize:16,color:'#28392d',textAlignVertical:'top'},error:{fontSize:17,color:'#a13228'}});

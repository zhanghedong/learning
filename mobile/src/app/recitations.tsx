import { stableJSON } from '../domain/json';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Link, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Speech from 'expo-speech';
import { createCore, emptyRecitations, firstChars, maskedKeywords, RECITATION_KEY, type RecitationState, type Piece } from '../domain/recitations';
import type { CoreUI, Question } from '../content/recitationCore';
import { useLearning } from '../sync/LearningProvider';
import { SyncPanel } from '../components/SyncPanel';
const stages=['未学习','刚学过','有印象','已掌握'];
function clone<T>(value:T):T{return JSON.parse(JSON.stringify(value));}
type Core=ReturnType<typeof createCore>;
export default function Recitations(){
 const learning=useLearning<RecitationState>(RECITATION_KEY);const {width,height}=useWindowDimensions();
 const [session,setSession]=useState<Partial<CoreUI>>({});const [answer,setAnswer]=useState('');const [note,setNote]=useState('');const [error,setError]=useState('');
 const [directory,setDirectory]=useState(false);
 const [chunkIndex,setChunkIndex]=useState(0);const [mask,setMask]=useState(0);const [revealed,setRevealed]=useState(false);
 const identity=learning.scope;const current=useRef(identity);current.current=identity;
 const before=useRef<{scope:string;payload:string;local:number}|null>(null);
 useFocusEffect(useCallback(()=>()=>{void Speech.stop();},[]));
 const row=learning.record;const state=row?.payload??emptyRecitations();
 const core=createCore(clone(state),clone(session));
 const piece=core.model.pieceMap.get(state.pref.pieceId??'')??core.model.pieces[0];
 const view=state.pref.view;const step=state.pieces[piece.id]?.step??0;const stats=core.progressStats();
 const disabled=learning.loading||learning.saving;
 useEffect(()=>{
  if(!row)return;const p=stableJSON(row.payload),old=before.current;
  if(!old||old.scope!==identity||(old.local===row.localRevision&&old.payload!==p)||row.reason!=='update') {setSession({});setAnswer('');setNote('');setChunkIndex(0);setMask(0);setRevealed(false);}
  before.current={scope:identity,payload:p,local:row.localRevision};
 },[row,identity]);
 async function mutate(action:(c:Core)=>void){
  if(disabled)return;const target=identity;let next:Core|undefined;
  try{await learning.edit(latest=>{next=createCore(clone(latest),clone(session));action(next);return next.state;});if(current.current!==target||!next)return;setSession(next.ui);setAnswer('');setError('');}
  catch(e){if(current.current===target)setError(String(e));}
 }
 function button(title:string,action:()=>void,selected=false,off=false){return <Pressable key={title} accessibilityRole="button" accessibilityState={{selected,disabled:disabled||off}} disabled={disabled||off} onPress={action} style={[s.button,selected&&s.selected,(disabled||off)&&s.dim]}><Text style={[s.buttonText,selected&&s.white]}>{title}</Text></Pressable>;}
 function open(p:Piece){setDirectory(false);setChunkIndex(0);setNote('');setMask(0);setRevealed(false);void mutate(c=>{c.getPieceState(p.id).started=true;c.state.pref={view:'learn',pieceId:p.id};c.ui.quiz=null;c.ui.round=null;});}
 function changeView(v:string){void Speech.stop();setNote('');void mutate(c=>{c.state.pref.view=v;c.ui.quiz=null;c.ui.round=null;c.ui.reviewFeedback=null;});}
 function changeStep(n:number){setNote('');setRevealed(false);void mutate(c=>{c.getPieceState(piece.id).step=n;if(n>=2)c.exposePiece(piece);c.ui.quiz=n===3?c.makeQuiz(piece):null;});}
 function startRound(filter='all'){void mutate(c=>{c.state.pref.view='review';c.ui.reviewFilter=filter;c.startRound();});}
 function read(){void Speech.stop().then(()=>Speech.speak(piece.content,{language:'zh-CN',rate:.85,onError:e=>setError(e.message)})).catch(e=>setError(String(e)));}
 function markedText(p:Piece){
  const spans=[...p.vocabs].sort((a,b)=>a.localIndex-b.localIndex);const parts:React.ReactNode[]=[];let offset=0;
  for(const v of spans){if(v.localIndex<offset)continue;parts.push(p.content.slice(offset,v.localIndex));parts.push(<Text key={v.id} accessibilityRole="button" onPress={()=>setNote(`${v.word}：${v.explanation}\n${v.context}`)} style={s.highlight}>{p.content.slice(v.localIndex,v.localIndex+v.word.length)}</Text>);offset=v.localIndex+v.word.length;}
  parts.push(p.content.slice(offset));return <Text style={s.prose}>{parts}</Text>;
 }
 function quizView(){
  const quiz=core.ui.quiz??core.makeQuiz(piece);const question=quiz.questions[quiz.index];
  if(!question)return <View style={s.card}><Text style={s.heading}>首次检测完成</Text><Text style={s.body}>答对 {quiz.results.filter(r=>r.correct).length} / {quiz.questions.length} 题。答错项会优先进入轮次复习。</Text>{button('完成首次学习',()=>{void mutate(c=>{const p=c.getPieceState(piece.id);p.started=true;p.learned=true;p.step=3;c.exposePiece(piece);c.state.pref.view='overview';c.ui.quiz=null;});})}</View>;
  const submit=(value:string)=>{void mutate(c=>{if(!c.ui.quiz)c.ui.quiz=c.makeQuiz(piece);c.answerQuiz(value);});};
  return <View style={s.card}><Text style={s.note}>首次检测 · {quiz.index+1} / {quiz.questions.length}</Text><Text style={s.heading}>{question.prompt}</Text>{!!question.context&&<Text style={s.body}>{question.context}</Text>}
   {question.type==='mcq'?question.options?.map(o=>button(o,()=>submit(o),false,!!quiz.feedback)):<><TextInput accessibilityLabel="填写重点词" value={answer} onChangeText={setAnswer} editable={!disabled&&!quiz.feedback} autoCorrect={false} autoCapitalize="none" style={s.input}/>{button('核对答案',()=>submit(answer),false,!answer.trim()||!!quiz.feedback)}</>}
   {quiz.feedback&&<><Text accessibilityLiveRegion="polite" style={s.body}>{quiz.feedback.correct?'回答正确':'再记住这一项'}：{question.answer}</Text>{button('下一题',()=>{void mutate(c=>{if(!c.ui.quiz)c.ui.quiz=quiz;c.ui.quiz.index++;c.ui.quiz.feedback=null;});})}</>}
  </View>;
 }
 function roundView(){
  const round=core.ui.round;if(!round)return <View style={s.card}><Text style={s.heading}>按轮次巩固</Text>{!core.eligibleReviewItems('all').length&&<Text style={s.body}>当前没有待复习项：请先完成一篇的首次学习，已掌握条目会自动退出队列。</Text>}<Text style={s.body}>每轮最多选 10 项；薄弱项优先。无提示答对且跨轮次才升级；答错项本轮稍后再现。</Text>{button('开始新一轮',()=>startRound())}{button('只复习当前篇目',()=>startRound(piece.id))}<Text style={s.note}>未完成的题目队列只在本次页面会话保留，已保存的阶段和轮次号不会丢失。</Text></View>;
  if(round.complete||round.index>=round.queue.length){const got=round.results.filter(r=>r.correct).length;return <View style={s.card}><Text style={s.heading}>第 {round.id} 轮完成</Text><Text style={s.body}>完成 {round.results.length} 次作答 · 正确 {got} 次 · 新掌握 {round.results.filter(r=>r.mastered).length} 项</Text>{button('开始下一轮',()=>startRound(core.ui.reviewFilter))}{button('返回篇目',()=>changeView('overview'))}</View>;}
  const q=core.reviewQuestion(round.queue[round.index]);const feedback=core.ui.reviewFeedback;
  function submit(value:string,hint=false,correct?:boolean){void mutate(c=>c.answerReview(value,hint||!!c.ui.round?.revealed,correct));}
  const reveal=()=>{setSession(v=>({...v,round:{...round,revealed:true}}));};
  return <View style={s.card}><Text style={s.note}>第 {round.id} 轮 · {round.index+1} / {round.queue.length} · {q.label}</Text><Text style={s.heading}>{core.model.pieceMap.get(q.item!.pieceId)?.title}</Text>
   {q.kind==='recall'?<><Text style={s.body}>背出这一段，再按实际情况作答。</Text><Text style={s.prose}>{core.peekItemRecord(q.item!.id).stage===1?firstChars(q.answer):'原文已遮挡，请从头背出这一段。'}</Text>
    {(round.revealed||feedback)?<Text style={s.prose}>{q.answer}</Text>:button('查看提示与原文',reveal)}
    {!feedback&&<View style={s.controls}>{button('完整想起',()=>submit('good',false,true))}{button('提示后想起',()=>submit('hint',true,true))}{button('没想起',()=>submit('bad',false,false))}</View>}
   </>:<><Text style={s.heading}>{q.prompt}</Text>{!!q.context&&<Text style={s.body}>{q.context}</Text>}
    {q.kind==='mcq'?q.options?.map(o=>button(o,()=>submit(o),false,!!feedback)):<><TextInput accessibilityLabel="根据解释填写词语" value={answer} onChangeText={setAnswer} editable={!disabled&&!feedback} autoCorrect={false} autoCapitalize="none" style={s.input}/>{button('核对答案',()=>submit(answer),false,!answer.trim()||!!feedback)}</>}
   </>}
   {feedback&&<><Text accessibilityLiveRegion="polite" style={s.body}>{feedback.correct?(feedback.usedHint?'提示后想起，本次不升级':`正确 · ${stages[feedback.newStage]}`):'答错项会在本轮稍后再出现'}。{q.answer}</Text>{button('下一题',()=>{void mutate(c=>c.nextReviewQuestion());})}</>}
  </View>;
 }
 return <SafeAreaView style={s.safe}><ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
  <Link href="/" style={s.link}>‹ 返回教材首页</Link><Text style={s.title}>八上语文必背古诗文</Text><SyncPanel deckKey={RECITATION_KEY}/>
  <View style={s.controls}>{[['overview','篇目'],['learn','学习'],['review','轮次复习'],['full','全文']].map(([v,t])=>button(t,()=>changeView(v),view===v))}<Link href="/backup" style={s.link}>导入、导出与备份</Link></View>
  {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  <View style={[s.layout,width>=850&&width>height&&s.wide]}>
   <View style={[s.sidebar,width>=850&&width>height&&s.sideWide]}><Text style={s.heading}>篇目目录</Text><Text style={s.note}>已学 {stats.learnedPieces}/{stats.totalPieces} 篇 · 重点词掌握 {stats.vocabMastered}/{stats.totalVocab} · 背诵段掌握 {stats.chunksMastered}/{stats.totalChunks}</Text>
    {button(directory?'收起目录':'选择篇目',()=>setDirectory(v=>!v))}
    {(directory||view==='overview'||(width>=850&&width>height))&&core.model.lessons.map(l=><View key={l.id} style={s.group}><Text style={s.note}>{l.title}</Text><View style={s.controls}>{l.pieces.map(p=>button(`${p.title} · ${core.pieceStatus(p).label}`,()=>open(p),piece.id===p.id&&view!=='overview'))}</View></View>)}
   </View>
   <View style={s.main}>
    {view==='overview'?<View style={s.card}><Text style={s.heading}>理解、记忆，再跨轮次巩固</Text><Text style={s.body}>先读导学与重点词，分段撤掉提示，再完成首次检测。完成首次学习后，这篇的重点词和背诵段进入轮次复习。</Text>{button('继续学习',()=>{const next=state.pref.pieceId&&!state.pieces[state.pref.pieceId]?.learned?piece:core.model.pieces.find(p=>!state.pieces[p.id]?.learned)??piece;open(next);})}{button('开始轮次复习',()=>startRound())}</View>
    :view==='review'?roundView():<>
     <View style={s.card}><Text style={s.title}>{piece.title}</Text><Text style={s.note}>{piece.author} · {piece.groupTitle}</Text>{button('朗读全文',read)}{button('停止朗读',()=>{void Speech.stop();})}</View>
     {view==='full'?<View style={s.card}>{markedText(piece)}<Text style={s.note}>点击标出的重点词查看解释。</Text>{piece.vocabs.map(v=><Text key={v.id} style={s.body}>{v.word}：{v.explanation}</Text>)}</View>:<>
      <View style={s.controls}>{['背景导学','原文与重点词','分段记忆','首次检测'].map((label,i)=>button(label,()=>changeStep(i),step===i))}</View>
      {step===0?<View style={s.card}>{Object.entries(core.guideFor(piece)).map(([k,text])=><View key={k} style={s.group}><Text style={s.heading}>{{background:'背景',overview:'内容',thread:'行文线索',memory:'记忆建议'}[k]}</Text><Text style={s.body}>{text}</Text></View>)}{button('进入原文与重点词',()=>changeStep(1))}</View>
      :step===1?<View style={s.card}>{markedText(piece)}<Text style={s.note}>点击重点词查看注释，也可从下方选择。</Text><View style={s.controls}>{piece.vocabs.map(v=>button(v.word,()=>setNote(`${v.word}：${v.explanation}\n${v.context}`)))}</View>{button('进入分段记忆',()=>changeStep(2))}</View>
      :step===2?<View style={s.card}>
       <View style={s.controls}>{piece.chunks.map((c,i)=>button(`第 ${i+1} 段 · ${stages[core.peekItemRecord(c.id).stage]}`,()=>{setChunkIndex(i);setRevealed(false);},chunkIndex===i))}</View>
       <View style={s.controls}>{['完整原文','遮重点词','首字提示','完全遮挡'].map((m,i)=>button(m,()=>{setMask(i);setRevealed(false);},mask===i))}</View>
       {(()=>{const chunk=piece.chunks[Math.min(chunkIndex,piece.chunks.length-1)];return <><Text style={s.prose}>{revealed||mask===0?chunk.content:mask===1?maskedKeywords(piece,chunk.start,chunk.end):mask===2?firstChars(chunk.content):'请先背出这一段，再查看原文核对。'}</Text>{mask===3&&button(revealed?'隐藏原文':'查看原文',()=>setRevealed(v=>!v))}<View style={s.controls}>{[['good','完全想起'],['hint','提示后想起'],['bad','没想起']].map(([rate,label])=>button(label,()=>{void mutate(c=>{const r=c.getItemRecord(chunk.id);r.stage=Math.max(1,r.stage);r.lastSelf=rate;if(rate==='bad')r.wrong++;});},core.peekItemRecord(chunk.id).lastSelf===rate))}</View><Text style={s.note}>自评只记录薄弱项，不会直接判定掌握。</Text>{chunkIndex<piece.chunks.length-1?button('下一段',()=>{setChunkIndex(i=>i+1);setRevealed(false);}):button('进入首次检测',()=>changeStep(3))}</>;})()}
      </View>:quizView()}
     </>}
    </>}
    {!!note&&<View style={s.card}><Text accessibilityLiveRegion="polite" style={s.body}>{note}</Text>{button('收起注释',()=>setNote(''))}</View>}
   </View>
  </View>
 </ScrollView></SafeAreaView>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:'#f6f3ec'},page:{padding:24,paddingBottom:60,gap:20,maxWidth:1300,width:'100%',alignSelf:'center'},title:{fontSize:30,fontWeight:'700',color:'#28392d'},heading:{fontSize:21,fontWeight:'600',color:'#28392d'},body:{fontSize:18,lineHeight:30,color:'#485247'},note:{fontSize:15,lineHeight:24,color:'#77766b'},prose:{fontSize:24,lineHeight:43,color:'#28392d'},highlight:{color:'#8e4e25',textDecorationLine:'underline',fontWeight:'600'},link:{color:'#35664b',fontSize:17,paddingVertical:14,minHeight:48},controls:{flexDirection:'row',flexWrap:'wrap',gap:10},button:{minHeight:48,padding:14,backgroundColor:'#eee9df',borderRadius:10,justifyContent:'center'},buttonText:{fontSize:17,color:'#28392d'},selected:{backgroundColor:'#35664b'},white:{color:'white'},dim:{opacity:.5},layout:{gap:24},wide:{flexDirection:'row',alignItems:'flex-start'},sidebar:{gap:16},sideWide:{width:285},main:{flex:1,gap:20},card:{backgroundColor:'#fffdf8',padding:24,borderRadius:18,borderWidth:1,borderColor:'#e4ddcf',gap:18},group:{gap:10},input:{minHeight:54,padding:14,fontSize:20,borderWidth:1,borderColor:'#b7bfac',borderRadius:10,color:'#28392d'},error:{fontSize:17,color:'#a13228'}});

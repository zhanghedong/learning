import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Link } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SyncPanel } from '../components/SyncPanel';
import { useLearning } from '../sync/LearningProvider';
import { PLAN_KEY, planData, planDays, completedPlan, emptyPlan, localDate, type PlanProgress } from '../domain/plan';
const colors:Record<string,string>={'语文':'#a34230','数学':'#2447a6','英语':'#6a3fa0','物理':'#0e7a6e','道法':'#92600e','历史':'#7a5230','地生':'#4c7a2a','全科':'#aa352f'};
export default function Plan(){
 const learning=useLearning<PlanProgress>(PLAN_KEY);const currentScope=useRef(learning.scope);currentScope.current=learning.scope;const {width}=useWindowDimensions();
 const [today,setToday]=useState(localDate());
 const [date,setDate]=useState(()=>planDays.some(d=>d.date===localDate())?localDate():planDays[0].date);
 const [details,setDetails]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const timer=setInterval(()=>setToday(localDate()),60_000);const sub=AppState.addEventListener('change',s=>{if(s==='active')setToday(localDate());});return()=>{clearInterval(timer);sub.remove();};},[]);
 const phase=planData.phases.find(p=>p.days.some(d=>d.date===date))!;const day=planDays.find(d=>d.date===date)!;
 const state=learning.record?.payload??emptyPlan();const done=completedPlan(state);const daily=day.tasks.filter(t=>state.checks[t.id]).length;
 const minutes=day.tasks.reduce((n,t)=>n+t.minutes,0);const locked=learning.loading||learning.saving;
 async function toggle(id:string){setError('');try{await learning.edit(current=>{const checks={...current.checks};if(checks[id])delete checks[id];else checks[id]=true;return {version:1,checks};});}catch(e){setError(e instanceof Error?e.message:'保存失败，请重试。');}}
 function reset(){const scope=learning.scope;Alert.alert('清空期中计划勾选？','会保存当前勾选的备份，再清空全部 17 天的勾选。联网后同步到账号。',[
  {text:'取消',style:'cancel'},{text:'备份并清空',style:'destructive',onPress:()=>{if(scope!==currentScope.current)return;void learning.edit(()=>emptyPlan(),'reset').catch(e=>setError(String(e)));}},
 ]);}
 return <SafeAreaView style={s.safe}><ScrollView contentContainerStyle={s.page}>
 <Link href="/" style={s.link}>‹ 返回学习首页</Link><Text style={s.title}>期中冲刺计划</Text>
 <Text style={s.body}>2026/10/22 – 11/7 · 17 天 · 三个阶段</Text><SyncPanel deckKey={PLAN_KEY}/>
 <View style={s.card}><Text style={s.heading}>已完成 {done} / {planData.total} 项</Text>
 <View accessibilityRole="progressbar" accessibilityValue={{min:0,max:planData.total,now:done}} accessibilityLabel="计划完成进度" style={s.track}><View style={[s.fill,{width:`${done/planData.total*100}%`}]}/></View>
 <View style={s.row}><Pressable accessibilityRole="button" disabled={!planDays.some(d=>d.date===today)} onPress={()=>setDate(today)} style={s.button}><Text style={s.buttonText}>查看今天</Text></Pressable>
 <Pressable accessibilityRole="button" onPress={()=>setDetails(!details)} style={s.button}><Text style={s.buttonText}>{details?'收起目标与规则':'目标与每日规则'}</Text></Pressable></View></View>
 {details&&<View style={s.card}><Text style={s.body}>{planData.summary}</Text><View style={s.row}>{planData.goals.map(g=><View key={g[0]} style={s.goal}><Text style={s.note}>{g[0]}</Text><Text style={s.heading}>{g[1]}</Text><Text style={s.note}>{g[2]}</Text></View>)}</View>
 <Text style={s.heading}>分从哪里来</Text>{planData.allocation.map(([text,score])=><Text key={text} style={s.body}>{text} · {score}</Text>)}<Text style={s.heading}>每天都要守的规矩</Text>{planData.rules.map((r,i)=><Text key={r} style={s.body}>{i+1}. {r}</Text>)}</View>}
 <View style={s.row}>{planData.phases.map(p=><Pressable accessibilityRole="button" accessibilityState={{selected:p===phase}} key={p.tag} onPress={()=>setDate(p.days[0].date)} style={[s.button,p===phase&&s.selected]}><Text style={[s.buttonText,p===phase&&s.white]}>{p.tag} · {p.name}</Text></Pressable>)}</View>
 <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={s.dates}>{phase.days.map(d=>{const n=d.tasks.filter(t=>state.checks[t.id]).length;return <Pressable key={d.date} accessibilityRole="button" accessibilityLabel={`查看${d.date}任务`} accessibilityState={{selected:d.date===date}} onPress={()=>setDate(d.date)} style={[s.date,d.date===date&&s.selected]}><Text style={[s.buttonText,d.date===date&&s.white]}>{d.date.slice(5).replace('-','/')} {d.label}{d.date===today?' · 今天':''}</Text><Text style={[s.note,d.date===date&&s.white]}>{n}/{d.tasks.length} 项</Text></Pressable>;})}</ScrollView>
 <View style={s.card}><Text style={s.heading}>{phase.tag} · {phase.name}</Text><Text style={s.note}>{phase.note}</Text></View>
 <View style={s.card}><Text style={s.heading}>{day.date.slice(5).replace('-','/')} {day.label}{day.date===today?' · 今天':''}</Text><Text style={s.body}>第 {planDays.indexOf(day)+1} 天 · 共 {minutes} 分钟 · 已完成 {daily}/{day.tasks.length} 项</Text>
 {day.tasks.map(task=><Pressable key={task.id} accessibilityRole="checkbox" accessibilityLabel={`${task.subject}：${task.text}`} accessibilityState={{checked:!!state.checks[task.id],disabled:locked}} disabled={locked} onPress={()=>{void toggle(task.id);}} style={[s.task,width<600&&s.narrow]}>
 <Text style={[s.check,state.checks[task.id]&&s.checked]}>{state.checks[task.id]?'✓':'○'}</Text><View style={s.taskBody}><Text style={[s.subject,{color:colors[task.subject]??'#28392d'}]}>{task.subject}{task.minutes?` · ${task.minutes} 分钟`:''}</Text><Text style={[s.body,state.checks[task.id]&&s.done]}>{task.text}</Text></View></Pressable>)}
 {!!error&&<Text accessibilityRole="alert" style={s.error}>{error}</Text>}</View>
 <View style={s.row}>{planDays.indexOf(day)>0&&<Pressable accessibilityRole="button" onPress={()=>setDate(planDays[planDays.indexOf(day)-1].date)} style={s.button}><Text style={s.buttonText}>前一天</Text></Pressable>}{planDays.indexOf(day)<planDays.length-1&&<Pressable accessibilityRole="button" onPress={()=>setDate(planDays[planDays.indexOf(day)+1].date)} style={s.button}><Text style={s.buttonText}>后一天</Text></Pressable>}</View>
 <View style={s.card}><Text style={s.heading}>考场上的四条</Text>{planData.examRules.map((r,i)=><Text key={r} style={s.body}>{i+1}. {r}</Text>)}<Text style={s.note}>{planData.foot}</Text></View>
 <Link href={{pathname:'/backup',params:{deckKey:PLAN_KEY}}} style={s.link}>计划备份、恢复与网页勾选迁入</Link>
 <Text style={s.note}>旧网页中的勾选需先导出文件，再在备份中心选择“期中冲刺计划”导入。App 不会自动读取浏览器记录。</Text>
 <Pressable accessibilityRole="button" disabled={locked||done===0} onPress={reset} style={s.button}><Text style={s.error}>清空全部勾选</Text></Pressable>
 </ScrollView></SafeAreaView>;
}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:'#f6f8fb'},page:{padding:24,paddingBottom:60,maxWidth:1100,width:'100%',alignSelf:'center',gap:18},title:{fontSize:32,fontWeight:'700',color:'#1a2030'},heading:{fontSize:22,fontWeight:'600',color:'#1a2030'},body:{fontSize:17,lineHeight:28,color:'#303a4c'},note:{fontSize:15,lineHeight:24,color:'#5d6678'},link:{fontSize:17,color:'#2447a6',paddingVertical:12,minHeight:44},card:{padding:22,gap:16,borderRadius:16,backgroundColor:'#fff',borderWidth:1,borderColor:'#dce2ec'},row:{flexDirection:'row',flexWrap:'wrap',gap:12},button:{minHeight:48,justifyContent:'center',padding:14,backgroundColor:'#e7edfb',borderRadius:10},buttonText:{fontSize:17,color:'#2447a6'},selected:{backgroundColor:'#2447a6'},white:{color:'#fff'},dates:{gap:10,paddingVertical:4},date:{padding:14,gap:5,borderRadius:10,backgroundColor:'#e7edfb',minHeight:70},task:{flexDirection:'row',gap:14,paddingVertical:16,borderTopWidth:1,borderTopColor:'#dce2ec',minHeight:64},narrow:{gap:10},taskBody:{flex:1,gap:5},subject:{fontSize:15,fontWeight:'600'},check:{fontSize:28,color:'#7a8498',width:34},checked:{color:'#2447a6'},done:{color:'#8a93a4',textDecorationLine:'line-through'},track:{height:10,backgroundColor:'#dce2ec',borderRadius:5,overflow:'hidden'},fill:{height:10,backgroundColor:'#2447a6'},goal:{flexGrow:1,padding:12,gap:6,backgroundColor:'#f6f8fb',borderRadius:10},error:{fontSize:17,color:'#a13228',lineHeight:26}});

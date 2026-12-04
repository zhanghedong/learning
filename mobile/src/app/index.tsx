import { completedPlan, type PlanProgress } from '../domain/plan';
import { Link } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { manifest } from '../content';
import { createCore, type RecitationState } from '../domain/recitations';
import { counts, type Progress } from '../domain/flashcards';
import { useLearning } from '../sync/LearningProvider';
import { SyncPanel } from '../components/SyncPanel';
export default function Home() {
  const auth = useAuth();
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page}>
    <Text style={styles.eyebrow}>REVIEW · 每天学一点</Text>
    <Link href="./account" style={styles.link}>{auth.session ? `我的账号 · ${auth.session.user.email ?? auth.session.user.phone}` : '账号 · 登录 / 注册'}</Link>
    <Text style={styles.title}>学习，从这里开始</Text>
    <Text style={styles.lead}>选一本教材，接着上次的位置继续学习。联网时自动同步，离线也可以学习。</Text>
    <View style={styles.card}>
      <Text style={styles.heading}>新版今日复习（Pad 优先 · 间隔排程）</Text>
      <Text style={styles.body}>支持小学到高中及课外教材整包下载、离线复习队列与单卡级幂等同步。</Text>
      <Link href="./today" style={styles.start}>进入今日复习 →</Link>
    </View>
    {manifest.map(deck => <DeckCard key={deck.deckKey} deck={deck} />)}
    <Link href="./backup" style={styles.link}>全部进度 · 导出、恢复与旧数据迁移</Link>
    <Link href="./diagnostics" style={styles.link}>设备保存与朗读检查</Link>
  </ScrollView></SafeAreaView>;
}
function DeckCard({deck}:{deck:typeof manifest[number]}) {
 const learning=useLearning<Progress|RecitationState|PlanProgress>(deck.deckKey);const state=learning.record?.payload;
 const summary=deck.kind==='recitations' ? (state ? createCore(state as RecitationState).progressStats() : null) : null;
 const marks=deck.kind==='flashcards'&&state ? counts(state as Progress):{got:0,review:0};
 return <View style={styles.card}><Text style={styles.heading}>{deck.title}</Text>
 <Text style={styles.body}>{deck.kind==='plan' ? `17 天 · ${deck.total} 项任务；已完成 ${state?completedPlan(state as PlanProgress):0} 项` : deck.kind==='recitations' ? `26 篇 · 205 重点词 · 107 背诵段；已学 ${summary?.learnedPieces??0} 篇` : `${deck.units.length} 个单元 · ${deck.total} 条；已掌握 ${marks.got} · 需复习 ${marks.review}`}</Text>
 <SyncPanel deckKey={deck.deckKey} compact/>
 <Link accessibilityLabel={`进入${deck.title}学习`} href={{pathname:deck.kind==='plan'?'/plan':deck.kind==='recitations'?'/recitations':'/study',params:{deckKey:deck.deckKey}}} style={styles.start}>进入学习 →</Link></View>;
}
const styles = StyleSheet.create({
 safe: { flex: 1, backgroundColor: '#f6f3ec' }, page: { padding: 28, paddingVertical: 40, maxWidth: 1000, width: '100%', alignSelf: 'center', gap: 20 },
 eyebrow: { color: '#7c6550', fontSize: 14, fontWeight: '600', letterSpacing: 2 }, link: { color: '#35664b', fontSize: 17, paddingVertical: 12, minHeight: 44 },
 title: { color: '#28392d', fontSize: 36, fontWeight: '700' }, lead: { color: '#66685e', fontSize: 18, lineHeight: 28 },
 card: { backgroundColor: '#fffdf8', borderRadius: 20, borderWidth: 1, borderColor: '#e4ddcf', padding: 28, gap: 20 },
 heading: { color: '#28392d', fontSize: 26, fontWeight: '600' }, body: { color: '#555e54', fontSize: 18, lineHeight: 28 },
 start: { backgroundColor: '#35664b', color: '#fff', padding: 18, fontSize: 20, borderRadius: 12, overflow: 'hidden', textAlign: 'center' },
 note: { color: '#77766b', fontSize: 15, lineHeight: 24 },
});

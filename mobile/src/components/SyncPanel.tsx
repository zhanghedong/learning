import { PLAN_KEY, completedPlan, type PlanProgress } from '../domain/plan';
import { useRef } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { useAuth } from '../auth/AuthProvider';
import { useLearning } from '../sync/LearningProvider';
import { createCore, RECITATION_KEY, type RecitationState } from '../domain/recitations';
import { counts, type Progress } from '../domain/flashcards';

export function SyncPanel({deckKey,compact=false}:{deckKey?:string;compact?:boolean} = {}) {
  const auth = useAuth(); const learning = useLearning<Progress|RecitationState|PlanProgress>(deckKey); const row = learning.record;
  const pending = !!row && row.localRevision > row.syncedRevision;
  const status = learning.loading ? '正在读取进度…' : learning.saving ? '正在保存到本机…' : !auth.session ? '访客模式 · 仅保存在本机'
    : auth.session.user.mustChangePassword ? '请先修改初始密码，再同步'
    : row?.conflict ? '存在同步冲突 · 两份进度均已保留' : learning.syncing ? '正在与服务器同步…'
    : pending ? '已保存到本机 · 待同步' : row?.serverRevision ? '已同步到账号' : '尚无云端学习记录';
  const conflict = row?.conflict;
  const currentScope = useRef(learning.scope); currentScope.current = learning.scope;
  function summary(payload: Progress|RecitationState|PlanProgress|null) { if(!payload)return '无记录'; if(deckKey===PLAN_KEY)return `已完成 ${completedPlan(payload as PlanProgress)} 项任务`; if(deckKey===RECITATION_KEY){const s=createCore(payload as RecitationState).progressStats();return `已学 ${s.learnedPieces} 篇 · 掌握 ${s.vocabMastered+s.chunksMastered} 项`;}const c=counts(payload as Progress);return `已掌握 ${c.got}，需复习 ${c.review}`;}
  function confirm(choice: 'local' | 'server') {
    Alert.alert(choice === 'local' ? '用本机版本替换服务器进度？' : '使用服务器版本？', '替换前会保存备份；同一条目不会自动合并。', [
      { text: '取消', style: 'cancel' }, { text: '确认', onPress: () => { if (currentScope.current === learning.scope) void learning.resolve(choice); } },
    ]);
  }
  if(compact&&!conflict&&!learning.error&&!learning.syncError) return <Text accessibilityLiveRegion="polite" style={styles.note}>{status}</Text>;
  return <View style={styles.panel}>
    <Text accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
    {!!row?.syncedAt && <Text style={styles.note}>上次成功同步：{new Date(row.syncedAt).toLocaleString()}</Text>}
    {!!learning.error && <Text accessibilityRole="alert" style={styles.error}>本地保存异常：{learning.error}</Text>}
    {!!learning.error && <Pressable accessibilityRole="button" onPress={learning.sync} style={styles.action}><Text style={styles.link}>重新读取本机进度</Text></Pressable>}
    {!!learning.syncError && <Text accessibilityRole="alert" style={styles.error}>同步未完成：{learning.syncError} 本机数据已保留。</Text>}
    {!auth.session ? <Link href="/account" style={styles.link}>登录账号，启用云端保存</Link> :
      <Pressable accessibilityRole="button" disabled={learning.syncing || learning.loading || auth.session.user.mustChangePassword} onPress={learning.sync} style={styles.action}>
        <Text style={styles.link}>立即同步 / 重新检查</Text>
      </Pressable>}
    {conflict && <View style={styles.conflict}>
      <Text style={styles.status}>请选择要继续使用的进度</Text>
      <Text style={styles.note}>本机：{summary(row!.payload)} · {new Date(row!.updatedAt).toLocaleString()}</Text>
      <Text style={styles.note}>服务器：{summary(conflict.payload)} · {conflict.updatedAt ? new Date(conflict.updatedAt).toLocaleString() : '无记录'}</Text>
      <Pressable accessibilityRole="button" onPress={() => confirm('server')} style={styles.action}><Text style={styles.link}>使用服务器版本（备份本机记录）</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={() => confirm('local')} style={styles.action}><Text style={styles.link}>用本机版本替换服务器（保留备份）</Text></Pressable>
    </View>}
  </View>;
}
const styles = StyleSheet.create({
  panel: { padding: 18, backgroundColor: '#edf1e7', borderRadius: 14, gap: 8 },
  status: { fontSize: 17, color: '#28392d', fontWeight: '600' }, note: { fontSize: 15, lineHeight: 23, color: '#555e54' },
  link: { color: '#35664b', fontSize: 16, paddingVertical: 10 }, action: { minHeight: 44, justifyContent: 'center' },
  conflict: { borderTopWidth: 1, borderTopColor: '#bac7b2', paddingTop: 14, gap: 8 }, error: { color: '#a13228', fontSize: 16, lineHeight: 24 },
});

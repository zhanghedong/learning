import { stableJSON } from '../domain/json';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Link, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Speech from 'expo-speech';
import { findDeck } from '../content';
import { buildDeck, counts, markWord, parseProgress, previewImport, resetScope, scopeWords, speakable, type Mark, type Pref, type Word } from '../domain/flashcards';
import { useLearning } from '../sync/LearningProvider';
import { SyncPanel } from '../components/SyncPanel';
import { progressStore } from '../storage/database';
import { useAuth } from '../auth/AuthProvider';
import { readLegacy } from '../api/client';

export default function Study() {
  const { deckKey } = useLocalSearchParams<{deckKey?: string}>(); const deck = findDeck(deckKey);
  const learning = useLearning(deck.deckKey); const auth = useAuth(); const { width, height } = useWindowDimensions();
  const learningIdentity = `${learning.scope}|${deck.deckKey}`;
  const row = learning.record; const state = row?.payload;
  const [queue, setQueue] = useState<Word[]>([]); const [cursor, setCursor] = useState(0); const [phase, setPhase] = useState('learn');
  const [queueScope, setQueueScope] = useState(learningIdentity);
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => { setFocused(false); void Speech.stop(); }; }, []));
  const [flipped, setFlipped] = useState(false); const [speechError, setSpeechError] = useState('');
  const [importOpen, setImportOpen] = useState(false); const [importText, setImportText] = useState(''); const [legacyCode, setLegacyCode] = useState('');
  const [reading, setReading] = useState(false); const [ioError, setIoError] = useState('');
  const [preview, setPreview] = useState<ReturnType<typeof previewImport> | null>(null);
  const [backups, setBackups] = useState<Awaited<ReturnType<typeof progressStore.backups>>>([]);
  const previous = useRef<{ scope: string; revision: number; filter: string; status: string; conflict: boolean } | null>(null);
  const currentScope = useRef(learningIdentity); currentScope.current = learningIdentity;
  useEffect(() => {
    if (!row) return;
    const filter = JSON.stringify([row.payload.pref.unit, row.payload.pref.lesson, row.payload.pref.peekAll]);
    const status = stableJSON(row.payload.status); const before = previous.current;
    if (!before || before.scope !== learningIdentity || before.filter !== filter
      || (before.revision === row.localRevision && before.status !== status)
      || (before.revision !== row.localRevision && row.reason !== 'update') || (before.conflict && !row.conflict)) {
      const model = buildDeck(deck, row.payload); setQueue(model.words); setQueueScope(learningIdentity); setCursor(model.index); setPhase(model.phase); setFlipped(false);
    }
    previous.current = { scope: learningIdentity, revision: row.localRevision, filter, status, conflict: !!row.conflict };
  }, [row, learningIdentity, deck]);
  useEffect(() => { setImportOpen(false); setImportText(''); setLegacyCode(''); setPreview(null); setBackups([]); setIoError(''); }, [learningIdentity]);
  const word = queueScope === learningIdentity ? queue[cursor] : undefined;
  async function say(en: string) {
    try { await Speech.stop(); Speech.speak(speakable(en), { language: deck.subject === 'chinese' ? 'zh-CN' : 'en-US', rate: .9, onError: e => setSpeechError(e.message) }); }
    catch (e) { setSpeechError(String(e)); }
  }
  useEffect(() => {
    void Speech.stop();
    const englishVisible = state?.pref.dir === 1 ? !flipped : flipped;
    if (focused && word && state?.pref.sound && englishVisible) void say(word.en);
    return () => { void Speech.stop(); };
  }, [word?.key, state?.pref.dir, state?.pref.sound, flipped, focused]);
  const disabled = learning.loading || learning.saving || queueScope !== learningIdentity;
  function button(title: string, action: () => void, selected = false, extraDisabled = false) {
    return <Pressable key={title} accessibilityRole="button" accessibilityState={{ selected, disabled: disabled || extraDisabled }} disabled={disabled || extraDisabled} onPress={action}
      style={({ pressed }) => [styles.button, selected && styles.selected, (disabled || extraDisabled || pressed) && styles.dim]}><Text style={[styles.buttonText, selected && styles.selectedText]}>{title}</Text></Pressable>;
  }
  async function prefs(patch: Partial<Pref>) { await learning.edit(s => ({ ...s, pref: { ...s.pref, ...patch } })).then(() => setFlipped(false)).catch(() => {}); }
  async function navigate(offset: number) {
    if (!word || !state) return; const target = learningIdentity; const next = Math.min(Math.max(0, cursor + offset), queue.length - 1);
    await learning.edit(s => ({ ...s, pref: { ...s.pref, lastKey: queue[next].key, lastIdx: next } })).then(() => { if (currentScope.current !== target) return; setCursor(next); setFlipped(false); }).catch(() => {});
  }
  async function mark(value: Mark) {
    if (!word || !state) return; const target = learningIdentity;
    let after = markWord(deck, state, word, value, queue, cursor);
    await learning.edit(latest => { after = markWord(deck, latest, word, value, queue, cursor); return after; }).then(() => {
      if (currentScope.current !== target) return;
      if (cursor < queue.length - 1) setCursor(cursor + 1);
      else if (phase !== 'all') { const model = buildDeck(deck, after); setQueue(model.words); setCursor(model.index); setPhase(model.phase); }
      setFlipped(false);
    }).catch(() => {});
  }
  function reset() { Alert.alert('重置当前学习范围？', '会先备份本机进度，再清除当前范围的标记。联网时此操作也会同步到账号。', [{ text: '取消', style: 'cancel' },
    { text: '备份并重置', style: 'destructive', onPress: () => { void learning.edit(s => resetScope(deck, s), 'reset').catch(() => {}); } }]); }
  function validate() { try { setPreview(previewImport(deck, importText)); setIoError(''); } catch (e) { setPreview(null); setIoError(String(e)); } }
  async function importNow() {
    if (!preview) return;
    await learning.edit(() => preview.state, 'import', importText).then(() => { setPreview(null); setImportOpen(false); }).catch(() => {});
  }
  async function loadLegacy() {
    const target = learningIdentity; setReading(true); setIoError('');
    try { const value = await readLegacy(auth.base, legacyCode, deck.deckKey); if (currentScope.current !== target) return;
      const text = JSON.stringify(value); setImportText(text); setPreview(previewImport(deck, text)); }
    catch (e) { if (currentScope.current === target) setIoError(String(e)); }
    finally { setReading(false); }
  }
  async function showBackups() { const target = learningIdentity; const result = await progressStore.backups(learning.scope, deck.deckKey); if (target === currentScope.current) setBackups(result); }
  async function showSource() { const target = learningIdentity; const result = await progressStore.sources(learning.scope, deck.deckKey); if (target !== currentScope.current) return;
    if (!result.length) { setIoError('暂无导入原文。'); return; } setImportText(result[0].source_text); setPreview(null); setImportOpen(true); }
  const scope = state ? scopeWords(deck, state.pref) : []; const summary = state ? counts(state, scope) : { got: 0, review: 0 };
  const english = state?.pref.dir === 1 ? !flipped : flipped;
  const wide = width >= 850 && width > height;
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <Link href="/" style={styles.link}>‹ 返回教材首页</Link>
    <Text style={styles.title}>{deck.title}</Text>
    <SyncPanel deckKey={deck.deckKey} />
    <View style={[styles.layout, wide && styles.wide]}>
      <View style={[styles.sidebar, wide && styles.sideWide]}>
        <Text style={styles.heading}>学习范围</Text>
        <View style={styles.controls}>{button('全部单元', () => { void prefs({ unit: -1, lesson: -1, lastKey: undefined, lastIdx: 0 }); }, state?.pref.unit === -1)}
          {deck.units.map((unit, i) => button(unit.unit, () => { void prefs({ unit: i, lesson: -1, lastKey: undefined, lastIdx: 0 }); }, state?.pref.unit === i))}</View>
        {state && state.pref.unit >= 0 && <View style={styles.controls}>
          {button(deck.subject === 'chinese' ? '全部课文' : '全部课组', () => { void prefs({ lesson: -1, lastKey: undefined, lastIdx: 0 }); }, state.pref.lesson === -1)}
          {deck.units[state.pref.unit].lessons.map((l, i) => button(l.lesson, () => { void prefs({ lesson: i, lastKey: undefined, lastIdx: 0 }); }, state.pref.lesson === i))}
        </View>}
        <Text style={styles.body}>共 {scope.length} 条 · 已掌握 {summary.got} · 需复习 {summary.review}</Text>
        <Text style={styles.note}>先学未学条目，再复习需复习条目。查看答案不会改变掌握状态。</Text>
      </View>
      <View style={styles.main}>
        <View style={styles.controls}>
          {button(deck.subject === 'chinese' ? (state?.pref.dir === 1 ? '看字词' : '看拼音') : (state?.pref.dir === 1 ? '英译汉' : '汉译英'), () => { void prefs({ dir: state?.pref.dir ? 0 : 1 }); }, state?.pref.dir === 1)}
          {button(state?.pref.peekAll ? '查看全部：开' : '查看全部：关', () => { void prefs({ peekAll: !state?.pref.peekAll, lastKey: undefined, lastIdx: 0 }); }, state?.pref.peekAll)}
          {button(state?.pref.sound ? '自动朗读：开' : '自动朗读：关', () => { void prefs({ sound: !state?.pref.sound }); }, state?.pref.sound)}
        </View>
        <Text style={styles.note}>{learning.loading ? '读取中…' : `${({ learn: '新学', review: '复习', all: '全部', done: '完成' } as Record<string, string>)[phase]} · ${queue.length ? cursor + 1 : 0} / ${queue.length}`}</Text>
        {word && !learning.loading ? <>
          <Pressable accessibilityRole="button" accessibilityLabel={`${english ? word.en : word.cn}，点击翻面`} onPress={() => setFlipped(v => !v)} style={styles.wordCard}>
            <Text style={styles.note}>{word.unit} · {word.lesson}</Text>
            <Text selectable={false} style={english ? styles.english : styles.chinese}>{english ? word.en : word.cn}</Text>
            {english && <Text style={styles.body}>{word.cn}{word.pos ? ` · ${word.pos}` : ''}{word.phonetic ? ` ${word.phonetic}` : ''}</Text>}
            <Text style={styles.note}>点击翻面 · {state?.status[word.key] === 'got' ? '已掌握' : state?.status[word.key] === 'review' ? '需复习' : '未学'}</Text>
          </Pressable>
          <View style={styles.controls}>{button('上一张', () => { void navigate(-1); }, false, cursor === 0)}{button('翻面', () => setFlipped(v => !v))}{button('下一张', () => { void navigate(1); }, false, cursor === queue.length - 1)}{button(deck.subject === 'chinese' ? '朗读字词' : '朗读英语', () => { void say(word.en); })}</View>
          <View style={styles.controls}>{button('需复习', () => { void mark('review'); }, state?.status[word.key] === 'review')}{button('已掌握', () => { void mark('got'); }, state?.status[word.key] === 'got')}</View>
        </> : !learning.loading && <View style={styles.wordCard}><Text style={styles.heading}>{scope.length ? '本范围全部掌握！' : '这个范围还没有词。'}</Text><Text style={styles.body}>可以查看全部，或从其他单元继续学习。</Text></View>}
        {!!speechError && <Text style={styles.error}>朗读失败：{speechError}</Text>}
      </View>
    </View>
    <View style={styles.card}><Text style={styles.heading}>进度与备份</Text>
      <View style={styles.controls}>{button('导入网页进度', () => { setImportOpen(v => !v); setIoError(''); })}
        {button('导出当前进度', () => { if (state) void Share.share({ message: JSON.stringify({ app: deck.app, version: 1, deckKey: deck.deckKey, exportedAt: new Date().toISOString(), status: state.status, pref: state.pref }, null, 2) }); })}
        {button('查看本机备份', () => { void showBackups().catch(e => setIoError(String(e))); })}
        {button('查看上次导入原文', () => { void showSource().catch(e => setIoError(String(e))); })}
        {button('重置当前范围', reset)}
      </View>
      {!!ioError && <Text accessibilityRole="alert" style={styles.error}>{ioError}</Text>}
      {importOpen && <View style={styles.import}>
        <Text style={styles.body}>粘贴这套教材的网页导出文本，或使用旧同步码读取。先校验，再确认替换；原文会保留在本机。</Text>
        <TextInput key="import-text" accessibilityLabel="网页进度文本" multiline value={importText} secureTextEntry={false} onChangeText={text => { setImportText(text); setPreview(null); }} autoCapitalize="none" autoCorrect={false} style={styles.textarea} />
        {button('校验导入文本', validate, false, !importText.trim())}
        {preview && <><Text style={styles.body}>有效记录：已掌握 {preview.got} · 需复习 {preview.review}；未知 {preview.unknown} · 无效 {preview.invalid}。将替换当前教材进度，原记录先备份。</Text>{button('确认替换并导入', () => { void importNow(); })}</>}
        <TextInput key="legacy-code" accessibilityLabel="旧同步码" placeholder="旧同步码（如 ABCD-2345）" value={legacyCode} onChangeText={setLegacyCode} secureTextEntry={false} autoCapitalize="characters" autoCorrect={false} style={styles.input} />
        {button(reading ? '读取中…' : '读取旧同步码并预览', () => { void loadLegacy(); }, false, reading || !auth.base || !legacyCode.trim())}
      </View>}
      {backups.map(backup => <View key={backup.id} style={styles.backup}><Text style={styles.note}>{new Date(backup.created_at).toLocaleString()} · {backup.reason}</Text>
        {button('恢复这份备份', () => Alert.alert('恢复备份？', '当前进度将先备份，恢复结果会按正常版本控制同步。', [{ text: '取消', style: 'cancel' }, { text: '确认恢复', onPress: () => {
          try { const payload = parseProgress(deck, JSON.parse(backup.payload_json)); void learning.edit(() => payload, 'restore').catch(() => {}); } catch (e) { setIoError(String(e)); }
        } }]))}</View>)}
    </View>
  </ScrollView></SafeAreaView>;
}
const styles = StyleSheet.create({
 safe: { flex: 1, backgroundColor: '#f6f3ec' }, page: { padding: 24, paddingBottom: 50, gap: 20, width: '100%', maxWidth: 1250, alignSelf: 'center' },
 link: { color: '#35664b', fontSize: 17, paddingVertical: 12 }, title: { fontSize: 30, fontWeight: '700', color: '#28392d' }, heading: { fontSize: 21, fontWeight: '600', color: '#28392d' },
 layout: { gap: 24 }, wide: { flexDirection: 'row', alignItems: 'flex-start' }, sidebar: { gap: 16 }, sideWide: { width: 260 }, main: { flex: 1, gap: 16 },
 controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }, button: { minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 10, backgroundColor: '#eee9df', justifyContent: 'center' },
 selected: { backgroundColor: '#35664b' }, selectedText: { color: '#fff' }, buttonText: { color: '#28392d', fontSize: 17 }, dim: { opacity: .5 },
 body: { color: '#555e54', fontSize: 17, lineHeight: 27 }, note: { color: '#77766b', fontSize: 15, lineHeight: 23 }, error: { color: '#a13228', fontSize: 16, lineHeight: 24 },
 wordCard: { minHeight: 260, backgroundColor: '#fffdf8', borderWidth: 1, borderColor: '#e4ddcf', borderRadius: 20, padding: 28, alignItems: 'center', justifyContent: 'center', gap: 24 },
 english: { color: '#35664b', fontSize: 42, fontWeight: '600', textAlign: 'center' }, chinese: { color: '#28392d', fontSize: 32, lineHeight: 45, textAlign: 'center' },
 card: { backgroundColor: '#fffdf8', borderWidth: 1, borderColor: '#e4ddcf', borderRadius: 18, padding: 22, gap: 16 }, import: { gap: 16 },
 textarea: { minHeight: 160, maxHeight: 280, borderWidth: 1, borderColor: '#c5c8bc', borderRadius: 10, padding: 14, fontSize: 16, color: '#28392d', textAlignVertical: 'top' },
 input: { minHeight: 52, borderWidth: 1, borderColor: '#c5c8bc', borderRadius: 10, padding: 14, fontSize: 17, color: '#28392d' },
 backup: { borderTopWidth: 1, borderTopColor: '#e4ddcf', paddingTop: 12, gap: 10 },
});

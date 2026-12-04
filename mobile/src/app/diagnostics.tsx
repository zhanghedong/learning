import { useEffect, useState } from 'react';
import { Link } from 'expo-router';
import { useAuth } from '../auth/AuthProvider';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Speech from 'expo-speech';
import { incrementProbe, readProbe } from '../storage/database';

export default function Home() {
  const auth = useAuth();
  const { width, height } = useWindowDimensions();
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [speech, setSpeech] = useState('点击按钮，确认设备可以朗读英语。');

  useEffect(() => {
    let active = true;
    readProbe().then((value) => { if (active) setCount(value); })
      .catch((e) => { if (active) setError(String(e)); });
    return () => { active = false; void Speech.stop(); };
  }, []);

  async function save() {
    setBusy(true);
    setError('');
    try { setCount(await incrementProbe()); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  async function speak() {
    try {
      await Speech.stop();
      Speech.speak('Hello. Welcome to Review.', {
        language: 'en-US',
        rate: 0.85,
        onStart: () => setSpeech('正在朗读，请听设备声音。'),
        onDone: () => setSpeech('朗读请求已完成，请确认是否听到声音。'),
        onError: (e) => setSpeech(`朗读失败：${e.message}`),
      });
    } catch (e) { setSpeech(`朗读失败：${String(e)}`); }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text style={styles.eyebrow}>REVIEW · iPAD</Text>
        <Link href="./account" style={styles.account}>{auth.session ? `我的账号 · ${auth.session.user.email ?? auth.session.user.phone}` : '账号 · 登录 / 注册'}</Link>
        <Text style={styles.title}>学习，从这里开始</Text>
        <Text style={styles.lead}>P0 环境验证。先确认本地保存与英语朗读，教材将在下一阶段加入。</Text>
        <View style={[styles.panels, width >= 850 && width > height && styles.wide]}>
          <View style={styles.card}>
            <Text style={styles.heading}>本地保存</Text>
            <Text style={styles.value}>{count === null ? '—' : count}</Text>
            <Text style={styles.body}>已保存的验证次数。点击后关闭应用，再打开应保持这个数字。</Text>
            <Pressable accessibilityRole="button" disabled={busy} onPress={save}
              style={({ pressed }) => [styles.button, (pressed || busy) && styles.dim]}>
              <Text style={styles.buttonText}>{busy ? '保存中…' : '保存一次验证记录'}</Text>
            </Pressable>
            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
          </View>
          <View style={styles.card}>
            <Text style={styles.heading}>英语朗读</Text>
            <Text style={styles.word}>Hello</Text>
            <Text style={styles.body}>{speech}</Text>
            <Pressable accessibilityRole="button" onPress={speak}
              style={({ pressed }) => [styles.button, pressed && styles.dim]}>
              <Text style={styles.buttonText}>朗读英语</Text>
            </Pressable>
            <Text style={styles.note}>若无声，请检查设备音量、静音设置及系统语音资源。</Text>
          </View>
        </View>
        <Text style={styles.footer}>当前为本地验证记录 · 教材与账号进度同步待接入</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f6f3ec' },
  page: { flexGrow: 1, padding: 32, paddingVertical: 48, maxWidth: 1180, width: '100%', alignSelf: 'center' },
  eyebrow: { color: '#7c6550', fontSize: 14, fontWeight: '600', letterSpacing: 2 },
  title: { color: '#28392d', fontSize: 36, fontWeight: '700', marginTop: 16 },
  lead: { color: '#66685e', fontSize: 18, lineHeight: 28, marginTop: 14, marginBottom: 32 },
  panels: { gap: 20 },
  wide: { flexDirection: 'row' },
  card: { flex: 1, backgroundColor: '#fffdf8', borderRadius: 20, padding: 28, borderWidth: 1, borderColor: '#e4ddcf', gap: 16 },
  heading: { color: '#28392d', fontSize: 23, fontWeight: '600' },
  value: { color: '#35664b', fontSize: 56, fontWeight: '600' },
  word: { color: '#35664b', fontSize: 48, fontWeight: '600', marginVertical: 5 },
  body: { color: '#555e54', fontSize: 18, lineHeight: 28 },
  button: { minHeight: 52, borderRadius: 12, backgroundColor: '#35664b', padding: 16, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: 'white', fontSize: 18, fontWeight: '600' },
  dim: { opacity: 0.65 },
  error: { color: '#a13228', fontSize: 16 },
  note: { color: '#77766b', fontSize: 15, lineHeight: 23 },
  account: { color: '#35664b', fontSize: 17, paddingVertical: 14, minHeight: 44 },
  footer: { color: '#77766b', fontSize: 15, marginTop: 28 },
});

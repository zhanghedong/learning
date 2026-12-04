import { useEffect, useRef, useState } from 'react';
import { Link } from 'expo-router';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { useLearning } from '../sync/LearningProvider';
import { SyncPanel } from '../components/SyncPanel';
import { counts } from '../domain/flashcards';
import { firstDeck } from '../content';
import { progressStore } from '../storage/database';
import { GUEST_SCOPE } from '../storage/progressStore';

type Mode = 'login' | 'register' | 'reset';
export default function Account() {
  const auth = useAuth();
  const learning = useLearning();
  const currentScope = useRef(learning.scope); currentScope.current = learning.scope;
  const [server, setServer] = useState(auth.base);
  const [mode, setMode] = useState<Mode>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [oldPassword, setOldPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; identifier: string; purpose: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => { setServer(auth.base); }, [auth.base]);
  useEffect(() => { if (!cooldown) return; const id = setTimeout(() => setCooldown(v => Math.max(0, v - 1)), 1000); return () => clearTimeout(id); }, [cooldown]);
  useEffect(() => { setPassword(''); setOldPassword(''); setCode(''); setChallenge(null); }, [mode, auth.session?.user.id]);
  const disabled = !auth.ready || auth.busy;
  const user = auth.session?.user;
  const purpose = user ? 'bind' : mode === 'register' ? 'register' : 'reset';
  const matchingChallenge = challenge?.identifier === identifier.trim() && challenge.purpose === purpose;

  function button(title: string, action: () => void, extraDisabled = false) {
    return <Pressable accessibilityRole="button" disabled={disabled || extraDisabled} onPress={action}
      style={({ pressed }) => [styles.button, (disabled || extraDisabled || pressed) && styles.dim]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>;
  }
  async function sendCode() {
    const target = identifier.trim();
    const id = await auth.challenge(target, purpose);
    if (id) { setChallenge({ id, identifier: target, purpose }); setCooldown(60); }
  }
  async function submit() {
    if (mode === 'login') await auth.login(identifier, password);
    else if (matchingChallenge && challenge) {
      if (mode === 'register') await auth.register(identifier, password, challenge.id, code);
      else await auth.resetPassword(identifier, password, challenge.id, code);
    }
    setPassword(''); setCode('');
  }

  return <SafeAreaView style={styles.safe}>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
        <Link href="/" style={styles.link}>‹ 返回学习首页</Link>
        <Text style={styles.title}>我的账号</Text>
        <Text style={styles.body}>登录后自动保存学习进度到账号；离线记录保留在本机，恢复网络后补传。</Text>
        {!auth.ready && <Text style={styles.body}>正在读取账号…</Text>}
        {!!auth.error && <Text accessibilityRole="alert" style={styles.error}>{auth.error}</Text>}
        {!!auth.notice && <Text accessibilityLiveRegion="polite" style={styles.success}>{auth.notice}</Text>}
        <SyncPanel />
        <View style={styles.card}>
          <Text style={styles.heading}>服务器连接</Text>
          <TextInput key="server" secureTextEntry={false} accessibilityLabel="服务器地址" value={server} onChangeText={setServer} editable={!disabled && !user}
            placeholder="https://review.example.com" autoCapitalize="none" autoCorrect={false} keyboardType="url" style={styles.input} />
          {!user && button('连接服务器', () => { void auth.configure(server); }, !server.trim())}
          {user && <Text style={styles.body}>{auth.verified ? '账号连接已验证' : '登录状态待联网验证；本地账号信息仅供查看'}</Text>}
          {!!auth.base && button('重新检查连接', () => { void auth.refresh(); })}
        </View>
        {user ? <>
          <View style={styles.card}>
            <Text style={styles.heading}>当前账号</Text>
            {!!user.email && <Text selectable style={styles.body}>邮箱：{user.email}</Text>}
            {!!user.phone && <Text selectable style={styles.body}>手机号：{user.phone}</Text>}
            {user.mustChangePassword && <Text style={styles.error}>这是初始密码，请先修改密码。</Text>}
            {button('退出登录', () => { const target=learning.scope; void progressStore.pendingCount(target).then(n=>{
              if(currentScope.current!==target)return;
              if(n) Alert.alert('还有未同步的进度', '可以取消并先同步；也可以保留本机记录后退出，下次登录同一账号继续上传。', [
                {text:'取消',style:'cancel'},{text:'保留本机并退出',onPress:()=>{if(currentScope.current===target)void auth.logout(true);}},
              ]); else void auth.logout();
            }).catch(e=>Alert.alert('读取失败',String(e))); })}
            <Link href="/backup" style={styles.link}>访客进度迁入 · 全部教材备份与恢复</Link>
            <Text style={styles.note}>退出需连接服务器撤销会话；网络失败时请重试。</Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.heading}>修改密码</Text>
            <TextInput key="old-password" accessibilityLabel="原密码" placeholder="原密码" value={oldPassword} onChangeText={setOldPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!disabled} style={styles.input} />
            <TextInput key="new-password" accessibilityLabel="新密码" placeholder="新密码（至少 10 个字符）" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!disabled} style={styles.input} />
            {button('修改密码并重新登录', () => { void auth.changePassword(oldPassword, password).then(() => { setPassword(''); setOldPassword(''); }); }, !oldPassword || [...password].length < 10)}
          </View>
          {!user.email && !user.mustChangePassword && auth.capabilities?.emailRegistration && <View style={styles.card}>
            <Text style={styles.heading}>绑定邮箱</Text>
            <Text style={styles.body}>验证邮箱后，可用它登录和找回密码。</Text>
            <TextInput key="bind-email" secureTextEntry={false} accessibilityLabel="绑定邮箱" placeholder="邮箱" value={identifier} onChangeText={setIdentifier} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" editable={!disabled} style={styles.input} />
            {button(cooldown ? `${cooldown} 秒后重发` : '发送邮箱验证码', () => { void sendCode(); }, !!cooldown || !identifier.trim())}
            <TextInput key="bind-code" secureTextEntry={false} accessibilityLabel="邮箱验证码" placeholder="6 位验证码" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} editable={!disabled} style={styles.input} />
            {button('验证并绑定', () => { if (challenge) void auth.bind(identifier, challenge.id, code); }, !matchingChallenge || code.length !== 6)}
          </View>}
        </> : <View style={styles.card}>
          <View style={styles.tabs}>
            {(['login', ...(auth.capabilities?.emailRegistration ? ['register'] : []), ...(auth.capabilities?.emailRecovery ? ['reset'] : [])] as Mode[]).map(item =>
              <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: mode === item }} disabled={disabled} onPress={() => setMode(item)} style={styles.tab}>
                <Text style={[styles.link, mode === item && styles.selected]}>{item === 'login' ? '登录' : item === 'register' ? '邮箱注册' : '找回密码'}</Text>
              </Pressable>)}
          </View>
          <TextInput key="login-identifier" secureTextEntry={false} accessibilityLabel={mode === 'login' ? '手机号或邮箱' : '邮箱'} placeholder={mode === 'login' ? '手机号（+86…）或邮箱' : '邮箱'}
            value={identifier} onChangeText={setIdentifier} editable={!disabled} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" style={styles.input} />
          {mode !== 'login' && <>
            {button(cooldown ? `${cooldown} 秒后重发` : '发送验证码', () => { void sendCode(); }, !!cooldown || !identifier.trim() || !auth.base)}
            <TextInput key="verify-code" secureTextEntry={false} accessibilityLabel="验证码" placeholder="6 位验证码" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} editable={!disabled} style={styles.input} />
          </>}
          <TextInput key="login-password" accessibilityLabel={mode === 'login' ? '密码' : '设置密码'} placeholder={mode === 'login' ? '密码' : '设置密码（至少 10 个字符）'}
            value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!disabled} style={styles.input} />
          {button(auth.busy ? '处理中…' : mode === 'login' ? '登录' : mode === 'register' ? '注册账号' : '重置密码', () => { void submit(); },
            !auth.base || !identifier.trim() || [...password].length < 10 || (mode !== 'login' && (!matchingChallenge || code.length !== 6)))}
          {!auth.capabilities?.emailRegistration && <Text style={styles.note}>连接服务器后显示可用的注册方式；未启用注册时，请使用已有账号。</Text>}
          <Text style={styles.note}>手机号使用国际格式（中国号码以 +86 开头）。手机号自助注册与短信找回暂未开放。</Text>
        </View>}
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  flex: { flex: 1 }, safe: { flex: 1, backgroundColor: '#f6f3ec' },
  page: { padding: 24, gap: 20, maxWidth: 720, width: '100%', alignSelf: 'center' },
  title: { fontSize: 32, fontWeight: '700', color: '#28392d' }, heading: { fontSize: 22, fontWeight: '600', color: '#28392d' },
  body: { fontSize: 17, lineHeight: 26, color: '#555e54' }, note: { fontSize: 15, lineHeight: 23, color: '#77766b' },
  card: { backgroundColor: '#fffdf8', borderRadius: 18, padding: 22, gap: 16, borderWidth: 1, borderColor: '#e4ddcf' },
  input: { minHeight: 52, fontSize: 17, color: '#28392d', borderWidth: 1, borderColor: '#c5c8bc', borderRadius: 10, padding: 14, backgroundColor: '#fff' },
  button: { minHeight: 52, borderRadius: 12, backgroundColor: '#35664b', padding: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' }, dim: { opacity: .55 },
  link: { fontSize: 17, color: '#35664b', paddingVertical: 12 }, tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  tab: { minHeight: 44 }, selected: { fontWeight: '700', textDecorationLine: 'underline' },
  error: { color: '#a13228', fontSize: 16, lineHeight: 24 }, success: { color: '#35664b', fontSize: 16, lineHeight: 24 },
});

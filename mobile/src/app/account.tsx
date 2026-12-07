import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { FlatIcon } from '../components/FlatIcon';
import { TactilePressable } from '../components/TactilePressable';
import { useTheme } from '../theme/ThemeProvider';
import { radii, spacing } from '../theme/tokens';

type Mode = 'login' | 'register' | 'reset';

export default function Account() {
  const router = useRouter();
  const auth = useAuth();
  const { themeMode, theme } = useTheme();
  const isDark = themeMode === 'dark';
  const goHome = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };
  const [mode, setMode] = useState<Mode>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [oldPassword, setOldPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<{ id: string; identifier: string; purpose: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (!cooldown) return;
    const id = setTimeout(() => setCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    setPassword('');
    setOldPassword('');
    setCode('');
    setChallenge(null);
  }, [mode, auth.session?.user.id]);

  const disabled = !auth.ready || auth.busy;
  const user = auth.session?.user;
  const purpose = user ? 'bind' : mode === 'register' ? 'register' : 'reset';
  const matchingChallenge = challenge?.identifier === identifier.trim() && challenge.purpose === purpose;

  async function sendCode() {
    const target = identifier.trim();
    const id = await auth.challenge(target, purpose);
    if (id) {
      setChallenge({ id, identifier: target, purpose });
      setCooldown(60);
    }
  }

  async function submit() {
    if (mode === 'login') {
      await auth.login(identifier, password);
    } else if (matchingChallenge && challenge) {
      if (mode === 'register') await auth.register(identifier, password, challenge.id, code);
      else await auth.resetPassword(identifier, password, challenge.id, code);
    }
    setPassword('');
    setCode('');
  }

  const cardSurfaceStyle = [
    styles.card,
    { backgroundColor: theme.bgSurface },
    isDark && { borderWidth: 1, borderColor: theme.border, shadowOpacity: 0 },
  ];
  const inputSurfaceStyle = [
    styles.input,
    { borderColor: theme.borderStrong, backgroundColor: theme.bgPaper, color: theme.textPrimary },
  ];
  const btnSoftSurfaceStyle = [
    styles.btnSoft,
    { backgroundColor: theme.bgSubtle, borderColor: theme.border },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
          <View style={styles.topRow}>
            <TactilePressable
              accessibilityLabel="返回"
              style={[
                styles.backIconBtn,
                { backgroundColor: theme.bgSurface },
                isDark && { borderWidth: 1, borderColor: theme.border, shadowOpacity: 0 },
              ]}
              onPress={goHome}
            >
              <FlatIcon name="back" size={22} color={theme.textPrimary} />
            </TactilePressable>
            <Text style={[styles.title, { color: theme.textPrimary }]}>账号</Text>
          </View>

          <Text style={[styles.sub, { color: theme.textSecondary }]}>登录后将自动在后台同步教材、复习进度、个人词本与积分，无需手动配置服务器或点击同步。</Text>

          <View style={[styles.serverPill, { backgroundColor: theme.bgSubtle, borderColor: theme.border }]}>
            <Text style={[styles.serverPillText, { color: theme.textSecondary }]}>
              {auth.base.startsWith('http://127.0.0.1') ? '本地开发服务' : '线上服务'} · {auth.base}
            </Text>
          </View>

          {!auth.ready && <Text style={[styles.sub, { color: theme.textSecondary }]}>正在读取本地账号…</Text>}
          {!!auth.error && (
            <View style={[styles.banner, { backgroundColor: theme.stateForgotBg }]}>
              <Text style={{ color: theme.stateForgot, fontSize: 13.5 }}>{auth.error}</Text>
            </View>
          )}
          {!!auth.notice && (
            <View style={[styles.banner, { backgroundColor: theme.stateGoodBg }]}>
              <Text style={{ color: theme.stateGood, fontSize: 13.5 }}>{auth.notice}</Text>
            </View>
          )}

          {user ? (
            <>
              <View style={cardSurfaceStyle}>
                <Text style={[styles.heading, { color: theme.textPrimary }]}>当前账号</Text>
                {!!user.phone && <Text selectable style={[styles.body, { color: theme.textPrimary }]}>手机号：{user.phone}</Text>}
                {!!user.email && <Text selectable style={[styles.body, { color: theme.textPrimary }]}>邮箱：{user.email}</Text>}
                <Text style={[styles.body, { color: theme.textPrimary }]}>角色：{user.role === 'parent' ? '家长 (parent)' : '学生 (student)'}</Text>
                {user.mustChangePassword && (
                  <Text style={{ color: theme.stateForgot, fontSize: 13.5 }}>这是初始密码，请先在下方修改密码。</Text>
                )}
                <View style={styles.actionRow}>
                  <TactilePressable style={[styles.btnPrimary, styles.actionBtn, { backgroundColor: theme.subjectChinese }]} onPress={goHome}>
                    <Text style={styles.btnPrimaryText}>回到今日复习</Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[...btnSoftSurfaceStyle, styles.actionBtn, disabled && styles.dim]}
                    disabled={disabled}
                    onPress={() => void auth.logout(true)}
                  >
                    <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>退出登录</Text>
                  </TactilePressable>
                </View>
              </View>

              <View style={cardSurfaceStyle}>
                <Text style={[styles.heading, { color: theme.textPrimary }]}>修改密码</Text>
                <TextInput
                  accessibilityLabel="原密码"
                  placeholder="原密码"
                  placeholderTextColor={theme.textMuted}
                  value={oldPassword}
                  onChangeText={setOldPassword}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!disabled}
                  style={inputSurfaceStyle}
                />
                <TextInput
                  accessibilityLabel="新密码"
                  placeholder="新密码（至少 6 个字符）"
                  placeholderTextColor={theme.textMuted}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!disabled}
                  style={inputSurfaceStyle}
                />
                <TactilePressable
                  style={[...btnSoftSurfaceStyle, (!oldPassword || [...password].length < 6 || disabled) && styles.dim]}
                  disabled={!oldPassword || [...password].length < 6 || disabled}
                  onPress={() =>
                    void auth.changePassword(oldPassword, password).then(() => {
                      setPassword('');
                      setOldPassword('');
                    })
                  }
                >
                  <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>修改密码并重新登录</Text>
                </TactilePressable>
              </View>
            </>
          ) : (
            <View style={cardSurfaceStyle}>
              <Text style={[styles.heading, { color: theme.textPrimary }]}>账号登录</Text>
              <TextInput
                accessibilityLabel="手机号或邮箱"
                placeholder="11 位手机号（如 13800138000）或邮箱"
                placeholderTextColor={theme.textMuted}
                value={identifier}
                onChangeText={setIdentifier}
                editable={!disabled}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={inputSurfaceStyle}
              />
              {mode !== 'login' && (
                <>
                  <TactilePressable
                    style={[...btnSoftSurfaceStyle, (!!cooldown || !identifier.trim() || !auth.base || disabled) && styles.dim]}
                    disabled={!!cooldown || !identifier.trim() || !auth.base || disabled}
                    onPress={() => void sendCode()}
                  >
                    <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>{cooldown ? `${cooldown} 秒后重发` : '发送验证码'}</Text>
                  </TactilePressable>
                  <TextInput
                    accessibilityLabel="验证码"
                    placeholder="6 位验证码"
                    placeholderTextColor={theme.textMuted}
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    editable={!disabled}
                    style={inputSurfaceStyle}
                  />
                </>
              )}
              <TextInput
                accessibilityLabel="密码"
                placeholder="密码（至少 6 位）"
                placeholderTextColor={theme.textMuted}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                editable={!disabled}
                style={inputSurfaceStyle}
              />
              <TactilePressable
                style={[
                  styles.btnPrimary,
                  { backgroundColor: theme.subjectChinese },
                  (!auth.base || !identifier.trim() || [...password].length < 6 || disabled) && styles.dim,
                ]}
                disabled={!auth.base || !identifier.trim() || [...password].length < 6 || disabled}
                onPress={() => void submit()}
              >
                <Text style={styles.btnPrimaryText}>{auth.busy ? '登录中…' : '登录并自动同步'}</Text>
              </TactilePressable>
              <Text style={[styles.note, { color: theme.textSecondary }]}>
                默认支持 11 位中国大陆手机号（自动补 +86）或邮箱；家长可在网页后台「账号管理」创建孩子账号。
              </Text>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  page: { padding: 24, maxWidth: 680, width: '100%', alignSelf: 'center', gap: 16 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  backIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1B2226',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  title: { fontSize: 26, fontWeight: '700', letterSpacing: -0.3 },
  sub: { fontSize: 15.5, lineHeight: 23 },
  card: {
    borderRadius: radii.xl,
    padding: spacing.xxl,
    gap: 12,
    shadowColor: '#1B2226',
    shadowOpacity: 0.055,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  heading: { fontSize: 19, fontWeight: '700' },
  body: { fontSize: 16.5, lineHeight: 25 },
  note: { fontSize: 14.5, lineHeight: 22 },
  banner: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: radii.sm },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 14,
    fontSize: 17,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 6,
  },
  actionBtn: {
    flex: 1,
  },
  btnPrimary: {
    height: 48,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  btnSoft: {
    height: 48,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    gap: 6,
  },
  btnSoftText: { fontSize: 16, fontWeight: '600' },
  dim: { opacity: 0.45 },
  serverPill: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  serverPillText: { fontSize: 14.5, fontWeight: '500' },
});

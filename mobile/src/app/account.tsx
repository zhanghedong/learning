import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { FlatIcon } from '../components/FlatIcon';
import { TactilePressable } from '../components/TactilePressable';
import { colors, radii, spacing } from '../theme/tokens';

type Mode = 'login' | 'register' | 'reset';

export default function Account() {
  const router = useRouter();
  const auth = useAuth();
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

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
          <View style={styles.topRow}>
            <TactilePressable style={styles.btnSoft} onPress={goHome}>
              <FlatIcon name="close" size={15} color={colors.textPrimary} />
              <Text style={styles.btnSoftText}>返回今日复习</Text>
            </TactilePressable>
          </View>

          <Text style={styles.title}>账号</Text>
          <Text style={styles.sub}>登录后将自动在后台同步教材、复习进度、个人词本与积分，无需手动配置服务器或点击同步。</Text>

          <View style={styles.serverPill}>
            <Text style={styles.serverPillText}>
              {auth.base.startsWith('http://127.0.0.1') ? '本地开发服务' : '线上服务'} · {auth.base}
            </Text>
          </View>

          {!auth.ready && <Text style={styles.sub}>正在读取本地账号…</Text>}
          {!!auth.error && (
            <View style={[styles.banner, { backgroundColor: colors.stateForgotBg }]}>
              <Text style={{ color: colors.stateForgot, fontSize: 13.5 }}>{auth.error}</Text>
            </View>
          )}
          {!!auth.notice && (
            <View style={[styles.banner, { backgroundColor: colors.stateGoodBg }]}>
              <Text style={{ color: colors.stateGood, fontSize: 13.5 }}>{auth.notice}</Text>
            </View>
          )}

          {user ? (
            <>
              <View style={styles.card}>
                <Text style={styles.heading}>当前账号</Text>
                {!!user.phone && <Text selectable style={styles.body}>手机号：{user.phone}</Text>}
                {!!user.email && <Text selectable style={styles.body}>邮箱：{user.email}</Text>}
                <Text style={styles.body}>角色：{user.role === 'parent' ? '家长 (parent)' : '学生 (student)'}</Text>
                {user.mustChangePassword && (
                  <Text style={{ color: colors.stateForgot, fontSize: 13.5 }}>这是初始密码，请先在下方修改密码。</Text>
                )}
                <View style={{ flexDirection: 'row', gap: 12, marginTop: 6, flexWrap: 'wrap' }}>
                  <TactilePressable style={styles.btnPrimary} onPress={goHome}>
                    <Text style={styles.btnPrimaryText}>回到今日复习</Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[styles.btnSoft, disabled && styles.dim]}
                    disabled={disabled}
                    onPress={() => void auth.logout(true)}
                  >
                    <Text style={styles.btnSoftText}>退出登录</Text>
                  </TactilePressable>
                </View>
              </View>

              <View style={styles.card}>
                <Text style={styles.heading}>修改密码</Text>
                <TextInput
                  accessibilityLabel="原密码"
                  placeholder="原密码"
                  placeholderTextColor={colors.textMuted}
                  value={oldPassword}
                  onChangeText={setOldPassword}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!disabled}
                  style={styles.input}
                />
                <TextInput
                  accessibilityLabel="新密码"
                  placeholder="新密码（至少 6 个字符）"
                  placeholderTextColor={colors.textMuted}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!disabled}
                  style={styles.input}
                />
                <TactilePressable
                  style={[styles.btnSoft, (!oldPassword || [...password].length < 6 || disabled) && styles.dim]}
                  disabled={!oldPassword || [...password].length < 6 || disabled}
                  onPress={() =>
                    void auth.changePassword(oldPassword, password).then(() => {
                      setPassword('');
                      setOldPassword('');
                    })
                  }
                >
                  <Text style={styles.btnSoftText}>修改密码并重新登录</Text>
                </TactilePressable>
              </View>
            </>
          ) : (
            <View style={styles.card}>
              <Text style={styles.heading}>账号登录</Text>
              <TextInput
                accessibilityLabel="手机号或邮箱"
                placeholder="11 位手机号（如 13800138000）或邮箱"
                placeholderTextColor={colors.textMuted}
                value={identifier}
                onChangeText={setIdentifier}
                editable={!disabled}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={styles.input}
              />
              {mode !== 'login' && (
                <>
                  <TactilePressable
                    style={[styles.btnSoft, (!!cooldown || !identifier.trim() || !auth.base || disabled) && styles.dim]}
                    disabled={!!cooldown || !identifier.trim() || !auth.base || disabled}
                    onPress={() => void sendCode()}
                  >
                    <Text style={styles.btnSoftText}>{cooldown ? `${cooldown} 秒后重发` : '发送验证码'}</Text>
                  </TactilePressable>
                  <TextInput
                    accessibilityLabel="验证码"
                    placeholder="6 位验证码"
                    placeholderTextColor={colors.textMuted}
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    editable={!disabled}
                    style={styles.input}
                  />
                </>
              )}
              <TextInput
                accessibilityLabel="密码"
                placeholder="密码（至少 6 位）"
                placeholderTextColor={colors.textMuted}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                editable={!disabled}
                style={styles.input}
              />
              <TactilePressable
                style={[
                  styles.btnPrimary,
                  (!auth.base || !identifier.trim() || [...password].length < 6 || disabled) && styles.dim,
                ]}
                disabled={!auth.base || !identifier.trim() || [...password].length < 6 || disabled}
                onPress={() => void submit()}
              >
                <Text style={styles.btnPrimaryText}>{auth.busy ? '登录中…' : '登录并自动同步'}</Text>
              </TactilePressable>
              <Text style={styles.note}>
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
  safe: { flex: 1, backgroundColor: colors.bgPaper },
  flex: { flex: 1 },
  page: { padding: 28, maxWidth: 680, width: '100%', alignSelf: 'center', gap: 16 },
  topRow: { flexDirection: 'row', alignItems: 'center' },
  title: { fontSize: 29, fontWeight: '700', color: colors.textPrimary },
  sub: { fontSize: 15.5, color: colors.textSecondary, lineHeight: 23 },
  card: {
    backgroundColor: colors.bgSurface,
    borderRadius: radii.xl,
    padding: spacing.xxl,
    gap: 12,
    shadowColor: '#1B2226',
    shadowOpacity: 0.055,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  heading: { fontSize: 19, fontWeight: '700', color: colors.textPrimary },
  body: { fontSize: 16.5, color: colors.textPrimary, lineHeight: 25 },
  note: { fontSize: 14.5, color: colors.textSecondary, lineHeight: 22 },
  banner: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: radii.sm },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgPaper,
    borderRadius: radii.sm,
    paddingHorizontal: 14,
    fontSize: 17,
    color: colors.textPrimary,
  },
  btnPrimary: {
    height: 48,
    borderRadius: radii.md,
    backgroundColor: colors.subjectChinese,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 17, fontWeight: '600' },
  btnSoft: {
    height: 42,
    borderRadius: radii.md,
    backgroundColor: colors.bgSubtle,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    gap: 6,
  },
  btnSoftText: { color: colors.textPrimary, fontSize: 15.5, fontWeight: '500' },
  dim: { opacity: 0.45 },
  serverPill: {
    alignSelf: 'flex-start',
    backgroundColor: colors.bgSubtle,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  serverPillText: { fontSize: 14.5, color: colors.textSecondary, fontWeight: '500' },
});

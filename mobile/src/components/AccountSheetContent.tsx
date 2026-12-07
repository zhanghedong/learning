import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useAuth } from '../auth/AuthProvider';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import { useTheme } from '../theme/ThemeProvider';
import { radii } from '../theme/tokens';

interface AccountSheetContentProps {
  /** Optional callback invoked after login/logout or when closing standalone screen */
  onDone?: () => void;
  /** Whether rendered inside a bottom sheet (subtle paper sub-cards) vs standalone page */
  inSheet?: boolean;
}

export function AccountSheetContent({ onDone, inSheet = false }: AccountSheetContentProps) {
  const auth = useAuth();
  const { themeMode, theme } = useTheme();
  const isDark = themeMode === 'dark';

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [oldPassword, setOldPassword] = useState('');
  const [showChangePwd, setShowChangePwd] = useState(false);

  const user = auth.session?.user;
  const disabled = !auth.ready || auth.busy;

  useEffect(() => {
    setPassword('');
    setOldPassword('');
    setShowChangePwd(Boolean(user?.mustChangePassword));
  }, [user?.id, user?.mustChangePassword]);

  const cardBg = inSheet ? theme.bgPaper : theme.bgSurface;
  const cardStyle = [
    styles.card,
    { backgroundColor: cardBg },
    !inSheet && isDark && { borderWidth: 1, borderColor: theme.border, shadowOpacity: 0 },
  ];
  const inputStyle = [
    styles.input,
    {
      borderColor: theme.border,
      backgroundColor: inSheet ? theme.bgSurface : theme.bgPaper,
      color: theme.textPrimary,
    },
  ];
  const btnSoftStyle = [
    styles.btnSoft,
    { backgroundColor: theme.bgSubtle, borderColor: theme.border },
  ];

  async function handleLogin() {
    await auth.login(identifier, password);
    setPassword('');
  }

  return (
    <View style={{ gap: 14 }}>
      {!auth.ready && (
        <Text style={[styles.sub, { color: theme.textSecondary }]}>正在读取本地账号…</Text>
      )}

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
          {/* Current Account Info (no server URL, no role) */}
          <View style={cardStyle}>
            <View style={{ gap: 10 }}>
              {!!user.phone && (
                <View style={styles.infoRow}>
                  <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>手机号</Text>
                  <Text selectable style={[styles.infoVal, { color: theme.textPrimary }]}>
                    {user.phone}
                  </Text>
                </View>
              )}
              {!!user.email && (
                <View style={styles.infoRow}>
                  <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>邮箱</Text>
                  <Text selectable style={[styles.infoVal, { color: theme.textPrimary }]}>
                    {user.email}
                  </Text>
                </View>
              )}
              <View style={styles.infoRow}>
                <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>云端同步</Text>
                <Text style={[styles.infoVal, { color: theme.stateGood }]}>已开启自动同步</Text>
              </View>
            </View>
            {user.mustChangePassword && (
              <Text style={{ color: theme.stateForgot, fontSize: 13.5 }}>
                当前为初始密码，请先修改密码。
              </Text>
            )}
          </View>

          {/* Collapsible Change Password Entry */}
          <View style={[cardStyle, { paddingVertical: showChangePwd ? 16 : 0, gap: showChangePwd ? 12 : 0 }]}>
            <TactilePressable
              haptic="none"
              onPress={() => setShowChangePwd((v) => !v)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingVertical: showChangePwd ? 2 : 16,
              }}
            >
              <Text style={{ fontSize: 15.5, fontWeight: '600', color: theme.textPrimary }}>修改密码</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={{ fontSize: 13, color: theme.textMuted }}>
                  {showChangePwd ? '收起' : '点击修改'}
                </Text>
                <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
              </View>
            </TactilePressable>

            {showChangePwd && (
              <View style={{ gap: 10, paddingTop: 4 }}>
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
                  style={inputStyle}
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
                  style={inputStyle}
                />
                <View style={styles.actionRow}>
                  <TactilePressable
                    style={[...btnSoftStyle, styles.actionBtn]}
                    onPress={() => {
                      setShowChangePwd(false);
                      setOldPassword('');
                      setPassword('');
                    }}
                  >
                    <Text style={[styles.btnSoftText, { color: theme.textPrimary }]}>取消</Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[
                      styles.btnPrimary,
                      styles.actionBtn,
                      { backgroundColor: theme.subjectChinese },
                      (!oldPassword || [...password].length < 6 || disabled) && styles.dim,
                    ]}
                    disabled={!oldPassword || [...password].length < 6 || disabled}
                    onPress={() =>
                      void auth.changePassword(oldPassword, password).then(() => {
                        setPassword('');
                        setOldPassword('');
                        setShowChangePwd(false);
                      })
                    }
                  >
                    <Text style={styles.btnPrimaryText}>确认修改</Text>
                  </TactilePressable>
                </View>
              </View>
            )}
          </View>

          {/* Logout Action */}
          <View style={styles.actionRow}>
            {!inSheet && onDone && (
              <TactilePressable
                style={[styles.btnPrimary, styles.actionBtn, { backgroundColor: theme.subjectChinese }]}
                onPress={onDone}
              >
                <Text style={styles.btnPrimaryText}>回到今日复习</Text>
              </TactilePressable>
            )}
            <TactilePressable
              style={[...btnSoftStyle, styles.actionBtn, disabled && styles.dim]}
              disabled={disabled}
              onPress={() => void auth.logout(true)}
            >
              <Text style={[styles.btnSoftText, { color: theme.stateForgot }]}>退出登录</Text>
            </TactilePressable>
          </View>
        </>
      ) : (
        <View style={cardStyle}>
          <Text style={[styles.sub, { color: theme.textSecondary }]}>
            登录后自动同步教材、复习进度与积分。
          </Text>
          <TextInput
            accessibilityLabel="手机号或邮箱"
            placeholder="11 位手机号或邮箱"
            placeholderTextColor={theme.textMuted}
            value={identifier}
            onChangeText={setIdentifier}
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            style={inputStyle}
          />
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
            style={inputStyle}
          />
          <TactilePressable
            style={[
              styles.btnPrimary,
              { backgroundColor: theme.subjectChinese },
              (!auth.base || !identifier.trim() || [...password].length < 6 || disabled) && styles.dim,
            ]}
            disabled={!auth.base || !identifier.trim() || [...password].length < 6 || disabled}
            onPress={() => void handleLogin()}
          >
            <Text style={styles.btnPrimaryText}>{auth.busy ? '登录中…' : '登录并自动同步'}</Text>
          </TactilePressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii.lg,
    paddingHorizontal: 18,
    paddingVertical: 16,
    gap: 12,
  },
  sub: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  banner: {
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  infoLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  infoVal: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  actionBtn: {
    flex: 1,
    minWidth: 0,
  },
  btnPrimary: {
    height: 48,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  btnPrimaryText: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '700',
  },
  btnSoft: {
    height: 48,
    borderRadius: radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  btnSoftText: {
    fontSize: 15.5,
    fontWeight: '600',
  },
  dim: {
    opacity: 0.45,
  },
});

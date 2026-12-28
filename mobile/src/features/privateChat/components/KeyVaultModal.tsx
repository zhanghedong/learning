import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { TactilePressable } from '../../../components/TactilePressable';
import { useTheme } from '../../../theme/ThemeProvider';
import { generateRecoveryPassphrase, validatePassphrase } from '../crypto/vault';

export type VaultModalMode = 'create' | 'unlock' | 'rewrap' | 'reset';

type KeyVaultModalProps = {
  visible: boolean;
  mode: VaultModalMode;
  busy: boolean;
  error: string;
  onCreate: (passphrase: string, accountPassword: string) => void;
  onUnlock: (passphrase: string) => void;
  onRewrap: (newPassphrase: string, accountPassword: string) => void;
  onReset: (newPassphrase: string, accountPassword: string) => void;
  onSwitchToReset?: () => void;
  onClose: () => void;
};

export function KeyVaultModal({
  visible,
  mode,
  busy,
  error,
  onCreate,
  onUnlock,
  onRewrap,
  onReset,
  onSwitchToReset,
  onClose,
}: KeyVaultModalProps) {
  const { theme } = useTheme();
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [customMode, setCustomMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState('');
  const [confirmedReset, setConfirmedReset] = useState(false);

  const needsCreatePass = mode === 'create' || mode === 'rewrap' || mode === 'reset';
  const needsAccountPwd = mode === 'create' || mode === 'rewrap' || mode === 'reset';

  // Auto-generate a high-entropy recovery key whenever opening create / rewrap / reset
  useEffect(() => {
    if (!visible) return;
    setLocalError('');
    setAccountPassword('');
    setCopied(false);
    setConfirmedReset(false);
    setCustomMode(false);
    if (needsCreatePass) {
      const gen = generateRecoveryPassphrase();
      setPassphrase(gen);
      setConfirmPassphrase(gen);
    } else {
      setPassphrase('');
      setConfirmPassphrase('');
    }
  }, [visible, mode, needsCreatePass]);

  const title = useMemo(() => {
    switch (mode) {
      case 'create':
        return '保存专属恢复密钥';
      case 'unlock':
        return '解锁加密身份';
      case 'rewrap':
        return '更换恢复密钥';
      case 'reset':
        return '重置身份密钥';
    }
  }, [mode]);

  function handleRegenerate() {
    const gen = generateRecoveryPassphrase();
    setPassphrase(gen);
    setConfirmPassphrase(gen);
    setLocalError('');
    setCopied(false);
  }

  async function handleCopy() {
    if (!passphrase) return;
    await Clipboard.setStringAsync(passphrase);
    setCopied(true);
    setLocalError('');
  }

  async function handlePasteUnlock() {
    const text = (await Clipboard.getStringAsync()).trim();
    if (text) {
      setPassphrase(text);
      setLocalError('');
    }
  }

  function handleSubmit() {
    setLocalError('');
    if (mode === 'unlock') {
      if (!passphrase.trim()) {
        setLocalError('请粘贴或输入恢复密钥。');
        return;
      }
      onUnlock(passphrase.trim());
      return;
    }

    if (!customMode && !copied) {
      setLocalError('请先点击「一键复制恢复密钥」保存后再继续。');
      return;
    }
    const vErr = validatePassphrase(passphrase);
    if (vErr) {
      setLocalError(vErr);
      return;
    }
    if (customMode && passphrase !== confirmPassphrase) {
      setLocalError('两次输入的恢复口令不一致。');
      return;
    }
    if (!accountPassword) {
      setLocalError('请输入竹简登录密码以完成确认。');
      return;
    }
    if (mode === 'reset' && !confirmedReset) {
      setLocalError('请先勾选确认：重置后旧历史记录将无法在本账号新设备上恢复。');
      return;
    }
    if (mode === 'create') onCreate(passphrase, accountPassword);
    else if (mode === 'rewrap') onRewrap(passphrase, accountPassword);
    else onReset(passphrase, accountPassword);
  }

  const displayError = localError || error;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.backdrop}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={Keyboard.dismiss} />
        <View style={[styles.sheet, { backgroundColor: theme.bgSurface }]}>
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            showsVerticalScrollIndicator={false}
          >
            <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>

            {mode === 'create' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                已自动生成高强度恢复密钥（仅用于换机或重装时解锁历史记录，日常无需输入，服务器不可见）。点击复制后存到手机备忘录即可。
              </Text>
            )}
            {mode === 'unlock' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                检测到云端已有您的加密密钥保险箱，请粘贴之前保存的恢复密钥在本机解锁。
              </Text>
            )}
            {mode === 'rewrap' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                已生成新恢复密钥，确认后将保留所有历史消息并用新密钥重新加密云端备份。
              </Text>
            )}
            {mode === 'reset' && (
              <Text style={[styles.desc, { color: theme.stateForgot }]}>
                警告：重置身份将生成全新密钥并撤销本账号其他私聊设备。旧私钥无法找回，本账号新设备将无法解密重置前的历史消息。
              </Text>
            )}

            {needsCreatePass && !customMode && (
              <View style={[styles.keyCard, { backgroundColor: theme.bgPaper, borderColor: theme.border }]}>
                <Text selectable style={[styles.keyText, { color: theme.textPrimary }]}>
                  {passphrase}
                </Text>
                <View style={styles.genRow}>
                  <TactilePressable
                    style={[
                      styles.copyBtn,
                      { backgroundColor: copied ? theme.stateGoodBg : theme.subjectChinese },
                    ]}
                    onPress={() => void handleCopy()}
                    disabled={busy}
                  >
                    <Text
                      style={{
                        color: copied ? theme.stateGood : '#FFFFFF',
                        fontWeight: '700',
                        fontSize: 14,
                      }}
                    >
                      {copied ? '✓ 已复制，可继续确认' : '一键复制恢复密钥'}
                    </Text>
                  </TactilePressable>
                  <TactilePressable
                    style={[styles.smallBtn, { backgroundColor: theme.bgSubtle }]}
                    onPress={handleRegenerate}
                    disabled={busy}
                  >
                    <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 13.5 }}>
                      换一组
                    </Text>
                  </TactilePressable>
                </View>
              </View>
            )}

            {mode === 'unlock' && (
              <>
                <TextInput
                  accessibilityLabel="恢复密钥"
                  value={passphrase}
                  onChangeText={setPassphrase}
                  placeholder="粘贴或输入恢复密钥"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  style={[
                    styles.input,
                    { borderColor: theme.border, backgroundColor: theme.bgPaper, color: theme.textPrimary },
                  ]}
                />
                <TactilePressable
                  style={[styles.smallBtn, { backgroundColor: theme.bgSubtle, alignSelf: 'flex-start' }]}
                  onPress={() => void handlePasteUnlock()}
                  disabled={busy}
                >
                  <Text style={{ color: theme.subjectChinese, fontWeight: '600', fontSize: 13.5 }}>
                    从剪贴板粘贴
                  </Text>
                </TactilePressable>
              </>
            )}

            {needsCreatePass && customMode && (
              <>
                <TextInput
                  accessibilityLabel="自定义恢复口令"
                  value={passphrase}
                  onChangeText={setPassphrase}
                  placeholder="自定义恢复口令（至少 15 个字符）"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  style={[
                    styles.input,
                    { borderColor: theme.border, backgroundColor: theme.bgPaper, color: theme.textPrimary },
                  ]}
                />
                <TextInput
                  accessibilityLabel="确认恢复口令"
                  value={confirmPassphrase}
                  onChangeText={setConfirmPassphrase}
                  placeholder="再次输入恢复口令"
                  placeholderTextColor={theme.textMuted}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  style={[
                    styles.input,
                    { borderColor: theme.border, backgroundColor: theme.bgPaper, color: theme.textPrimary },
                  ]}
                />
              </>
            )}

            {needsAccountPwd && (
              <TextInput
                accessibilityLabel="竹简登录密码"
                value={accountPassword}
                onChangeText={setAccountPassword}
                placeholder="输入竹简登录密码确认身份"
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={() => {
                  Keyboard.dismiss();
                  handleSubmit();
                }}
                editable={!busy}
                style={[
                  styles.input,
                  { borderColor: theme.border, backgroundColor: theme.bgPaper, color: theme.textPrimary },
                ]}
              />
            )}

            {mode === 'reset' && (
              <TactilePressable
                onPress={() => setConfirmedReset((v) => !v)}
                style={styles.checkRow}
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: confirmedReset ? theme.stateForgot : theme.border,
                      backgroundColor: confirmedReset ? theme.stateForgot : 'transparent',
                    },
                  ]}
                />
                <Text style={{ flex: 1, fontSize: 13.5, color: theme.textPrimary }}>
                  我已了解重置后无法恢复旧历史消息，确认生成全新身份密钥
                </Text>
              </TactilePressable>
            )}

            {!!displayError && (
              <Text style={{ color: theme.stateForgot, fontSize: 13.5 }}>{displayError}</Text>
            )}

            <View style={styles.actions}>
              <TactilePressable
                disabled={busy}
                onPress={onClose}
                style={[styles.btn, { backgroundColor: theme.bgSubtle }]}
              >
                <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 15 }}>取消</Text>
              </TactilePressable>
              <TactilePressable
                disabled={busy}
                onPress={handleSubmit}
                style={[
                  styles.btn,
                  { backgroundColor: mode === 'reset' ? theme.stateForgot : theme.subjectChinese },
                  busy && { opacity: 0.5 },
                ]}
              >
                {busy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 15 }}>
                    {needsCreatePass ? '已保存，开启加密' : '解锁'}
                  </Text>
                )}
              </TactilePressable>
            </View>

            {needsCreatePass && (
              <TactilePressable
                onPress={() => {
                  const next = !customMode;
                  setCustomMode(next);
                  setLocalError('');
                  if (next) {
                    setPassphrase('');
                    setConfirmPassphrase('');
                  } else {
                    const gen = generateRecoveryPassphrase();
                    setPassphrase(gen);
                    setConfirmPassphrase(gen);
                    setCopied(false);
                  }
                }}
                style={styles.resetLink}
                disabled={busy}
              >
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                  {customMode ? '改用系统自动生成恢复密钥（推荐）' : '高级选项：手动输入自定义口令'}
                </Text>
              </TactilePressable>
            )}

            {mode === 'unlock' && onSwitchToReset && (
              <TactilePressable onPress={onSwitchToReset} style={styles.resetLink} disabled={busy}>
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                  忘记恢复密钥？查看重置身份选项
                </Text>
              </TactilePressable>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  sheet: { borderRadius: 20, maxHeight: '88%' },
  content: { padding: 22, gap: 12 },
  title: { fontSize: 20, fontWeight: '700' },
  desc: { fontSize: 13.5, lineHeight: 20 },
  keyCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 12,
  },
  keyText: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: 1,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  genRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  copyBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  smallBtn: {
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 1.5 },
  actions: { flexDirection: 'row', gap: 12, marginTop: 6 },
  btn: {
    flex: 1,
    height: 46,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetLink: { alignItems: 'center', paddingVertical: 8 },
});

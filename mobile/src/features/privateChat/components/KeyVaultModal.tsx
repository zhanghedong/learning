import * as Clipboard from 'expo-clipboard';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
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
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState('');
  const [confirmedReset, setConfirmedReset] = useState(false);

  const needsCreatePass = mode === 'create' || mode === 'rewrap' || mode === 'reset';
  const needsAccountPwd = mode === 'create' || mode === 'rewrap' || mode === 'reset';

  const title = useMemo(() => {
    switch (mode) {
      case 'create':
        return '设置独立恢复口令';
      case 'unlock':
        return '解锁加密身份';
      case 'rewrap':
        return '更换恢复口令';
      case 'reset':
        return '重置身份密钥';
    }
  }, [mode]);

  function handleGenerate() {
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
  }

  function handleSubmit() {
    setLocalError('');
    if (mode === 'unlock') {
      if (!passphrase) {
        setLocalError('请输入恢复口令。');
        return;
      }
      onUnlock(passphrase);
      return;
    }

    const vErr = validatePassphrase(passphrase);
    if (vErr) {
      setLocalError(vErr);
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setLocalError('两次输入的恢复口令不一致。');
      return;
    }
    if (!accountPassword) {
      setLocalError('请输入竹简登录密码以完成二次验证。');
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
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgSurface }]}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>

            {mode === 'create' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                恢复口令仅用于本机加解密您的私密密钥保险箱，永不上传服务器。请勿与竹简登录密码或彩蛋暗号相同，并妥善离线保管。
              </Text>
            )}
            {mode === 'unlock' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                检测到云端已有您的加密密钥保险箱，请输入恢复口令在本机解锁。解锁后本机日常无需重复输入。
              </Text>
            )}
            {mode === 'rewrap' && (
              <Text style={[styles.desc, { color: theme.textSecondary }]}>
                将在保留当前身份与历史消息的前提下，用新恢复口令重新加密云端备份。
              </Text>
            )}
            {mode === 'reset' && (
              <Text style={[styles.desc, { color: theme.stateForgot }]}>
                警告：重置身份将生成全新密钥并撤销本账号其他私聊设备。旧私钥无法找回，本账号新设备将无法解密重置前的历史消息。
              </Text>
            )}

            {needsCreatePass && (
              <View style={styles.genRow}>
                <TactilePressable
                  style={[styles.smallBtn, { backgroundColor: theme.bgSubtle }]}
                  onPress={handleGenerate}
                  disabled={busy}
                >
                  <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 13.5 }}>
                    生成高强度随机口令
                  </Text>
                </TactilePressable>
                {!!passphrase && (
                  <TactilePressable
                    style={[styles.smallBtn, { backgroundColor: theme.bgSubtle }]}
                    onPress={() => void handleCopy()}
                    disabled={busy}
                  >
                    <Text style={{ color: theme.subjectChinese, fontWeight: '600', fontSize: 13.5 }}>
                      {copied ? '已复制' : '复制口令'}
                    </Text>
                  </TactilePressable>
                )}
              </View>
            )}

            <TextInput
              accessibilityLabel="恢复口令"
              value={passphrase}
              onChangeText={(t) => {
                setPassphrase(t);
                setCopied(false);
              }}
              placeholder={needsCreatePass ? '恢复口令（至少 15 个字符）' : '请输入恢复口令'}
              placeholderTextColor={theme.textMuted}
              secureTextEntry={mode === 'unlock'}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              style={[
                styles.input,
                { borderColor: theme.border, backgroundColor: theme.bgPaper, color: theme.textPrimary },
              ]}
            />

            {needsCreatePass && (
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
            )}

            {needsAccountPwd && (
              <TextInput
                accessibilityLabel="竹简登录密码"
                value={accountPassword}
                onChangeText={setAccountPassword}
                placeholder="输入竹简登录密码（二次身份验证）"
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
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 15 }}>确认</Text>
                )}
              </TactilePressable>
            </View>

            {mode === 'unlock' && onSwitchToReset && (
              <TactilePressable onPress={onSwitchToReset} style={styles.resetLink} disabled={busy}>
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                  忘记恢复口令？查看重置身份选项
                </Text>
              </TactilePressable>
            )}
          </ScrollView>
        </View>
      </View>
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
  genRow: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  smallBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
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

import React from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { TactilePressable } from '../../../components/TactilePressable';
import { useTheme } from '../../../theme/ThemeProvider';

type KeyVerifyModalProps = {
  visible: boolean;
  safetyNumber: string;
  keyVersionA: number;
  keyVersionB: number;
  alreadyVerified: boolean;
  onConfirm: () => void;
  onRefresh: () => void;
  onExit: () => void;
};

export function KeyVerifyModal({
  visible,
  safetyNumber,
  keyVersionA,
  keyVersionB,
  alreadyVerified,
  onConfirm,
  onRefresh,
  onExit,
}: KeyVerifyModalProps) {
  const { theme } = useTheme();
  const groups = safetyNumber ? safetyNumber.split(' ') : [];

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onExit}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: theme.bgSurface }]}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>
            {alreadyVerified ? '安全码已核对' : '核对双方安全码'}
          </Text>
          <Text style={[styles.desc, { color: theme.textSecondary }]}>
            请与对方通过线下或语音通话核对以下 12 组数字（身份版本 A·v{keyVersionA} / B·v{keyVersionB}）。
            完全一致后再开启发送。
          </Text>

          <View style={[styles.grid, { backgroundColor: theme.bgPaper, borderColor: theme.border }]}>
            {groups.map((g, idx) => (
              <Text key={idx} selectable style={[styles.codeCell, { color: theme.textPrimary }]}>
                {g}
              </Text>
            ))}
          </View>

          <View style={styles.actions}>
            {!alreadyVerified ? (
              <TactilePressable
                onPress={onConfirm}
                style={[styles.primaryBtn, { backgroundColor: theme.subjectChinese }]}
              >
                <Text style={styles.primaryText}>确认完全一致，允许发送</Text>
              </TactilePressable>
            ) : (
              <TactilePressable
                onPress={onExit}
                style={[styles.primaryBtn, { backgroundColor: theme.subjectChinese }]}
              >
                <Text style={styles.primaryText}>完成</Text>
              </TactilePressable>
            )}

            <View style={styles.row}>
              <TactilePressable
                onPress={onRefresh}
                style={[styles.softBtn, { backgroundColor: theme.bgSubtle }]}
              >
                <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>刷新状态</Text>
              </TactilePressable>
              <TactilePressable
                onPress={onExit}
                style={[styles.softBtn, { backgroundColor: theme.bgSubtle }]}
              >
                <Text style={{ color: theme.stateForgot, fontWeight: '600' }}>
                  {alreadyVerified ? '关闭' : '不一致，先退出'}
                </Text>
              </TactilePressable>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.58)',
    justifyContent: 'center',
    padding: 20,
  },
  card: { borderRadius: 20, padding: 22, gap: 14 },
  title: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  desc: { fontSize: 13.5, lineHeight: 20, textAlign: 'center' },
  grid: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 12,
  },
  codeCell: {
    width: '30%',
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: 1.5,
  },
  actions: { gap: 10, marginTop: 4 },
  primaryBtn: {
    height: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: '#FFFFFF', fontSize: 15.5, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 10 },
  softBtn: {
    flex: 1,
    height: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

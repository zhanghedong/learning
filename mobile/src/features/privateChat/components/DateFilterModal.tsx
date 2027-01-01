import { ChevronLeft, ChevronRight, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { TactilePressable } from '../../../components/TactilePressable';
import { useTheme } from '../../../theme/ThemeProvider';
import { buildCalendarMonthCells, toLocalDateKey } from '../utils/dateFilter';

type DateFilterModalProps = {
  visible: boolean;
  selectedDate: string | null;
  dateCounts: Record<string, number>;
  onSelectDate: (dateKey: string) => void;
  onClearFilter: () => void;
  onClose: () => void;
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

export function DateFilterModal({
  visible,
  selectedDate,
  dateCounts,
  onSelectDate,
  onClearFilter,
  onClose,
}: DateFilterModalProps) {
  const { theme } = useTheme();
  const todayKey = useMemo(() => toLocalDateKey(Math.floor(Date.now() / 1000)), [visible]);

  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());

  useEffect(() => {
    if (!visible) return;
    if (selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      const [y, m] = selectedDate.split('-').map(Number);
      setViewYear(y);
      setViewMonth(m - 1);
      return;
    }
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
  }, [visible, selectedDate]);

  const cells = useMemo(() => buildCalendarMonthCells(viewYear, viewMonth), [viewYear, viewMonth]);

  function stepMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.card, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
          <View style={styles.topRow}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>按日期筛选</Text>
            <TactilePressable
              accessibilityLabel="关闭日期筛选"
              onPress={onClose}
              style={[styles.iconBtn, { backgroundColor: theme.bgSubtle }]}
            >
              <X size={16} color={theme.textPrimary} strokeWidth={2.2} />
            </TactilePressable>
          </View>

          <View style={styles.monthBar}>
            <TactilePressable
              accessibilityLabel="上个月"
              onPress={() => stepMonth(-1)}
              style={[styles.monthNavBtn, { backgroundColor: theme.bgPaper }]}
            >
              <ChevronLeft size={18} color={theme.textPrimary} />
            </TactilePressable>
            <Text style={[styles.monthLabel, { color: theme.textPrimary }]}>
              {viewYear}年{viewMonth + 1}月
            </Text>
            <TactilePressable
              accessibilityLabel="下个月"
              onPress={() => stepMonth(1)}
              style={[styles.monthNavBtn, { backgroundColor: theme.bgPaper }]}
            >
              <ChevronRight size={18} color={theme.textPrimary} />
            </TactilePressable>
          </View>

          <View style={styles.weekRow}>
            {WEEKDAYS.map((w) => (
              <View key={w} style={styles.cellWrap}>
                <Text style={[styles.weekText, { color: theme.textMuted }]}>{w}</Text>
              </View>
            ))}
          </View>

          <View style={styles.grid}>
            {cells.map((cell) => {
              if (!cell.dateKey || cell.day === null) {
                return <View key={cell.key} style={styles.cellWrap} />;
              }
              const count = dateCounts[cell.dateKey] ?? 0;
              const isSelected = selectedDate === cell.dateKey;
              const isToday = todayKey === cell.dateKey;
              return (
                <View key={cell.key} style={styles.cellWrap}>
                  <TactilePressable
                    onPress={() => onSelectDate(cell.dateKey!)}
                    style={[
                      styles.dayCell,
                      isSelected && { backgroundColor: theme.subjectChinese },
                      !isSelected && isToday && { borderWidth: 1, borderColor: theme.subjectChinese },
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        {
                          color: isSelected
                            ? '#FFFFFF'
                            : count > 0
                              ? theme.textPrimary
                              : theme.textMuted,
                          fontWeight: isSelected || count > 0 ? '700' : '400',
                        },
                      ]}
                    >
                      {cell.day}
                    </Text>
                    <View
                      style={[
                        styles.dot,
                        {
                          backgroundColor:
                            count > 0
                              ? isSelected
                                ? '#FFFFFF'
                                : theme.subjectChinese
                              : 'transparent',
                        },
                      ]}
                    />
                  </TactilePressable>
                </View>
              );
            })}
          </View>

          <Text style={[styles.hint, { color: theme.textMuted }]}>
            带圆点的日期表示当天有聊天记录
          </Text>

          <View style={styles.footerRow}>
            <TactilePressable
              onPress={() => onSelectDate(todayKey)}
              style={[styles.footerBtn, { backgroundColor: theme.bgPaper }]}
            >
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>
                今天
              </Text>
            </TactilePressable>
            {selectedDate ? (
              <TactilePressable
                onPress={onClearFilter}
                style={[styles.footerBtn, { backgroundColor: theme.subjectChineseBg }]}
              >
                <Text style={{ color: theme.subjectChinese, fontSize: 13.5, fontWeight: '700' }}>
                  取消过滤
                </Text>
              </TactilePressable>
            ) : (
              <TactilePressable
                onPress={onClose}
                style={[styles.footerBtn, { backgroundColor: theme.bgSubtle }]}
              >
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>
                  关闭
                </Text>
              </TactilePressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: 17, fontWeight: '700' },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  monthNavBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthLabel: { fontSize: 15.5, fontWeight: '700' },
  weekRow: {
    flexDirection: 'row',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  cellWrap: {
    width: '14.2857%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 3,
  },
  weekText: { fontSize: 12, fontWeight: '600' },
  dayCell: {
    width: 36,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  dayText: { fontSize: 14 },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  hint: { fontSize: 12, textAlign: 'center' },
  footerRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  footerBtn: {
    flex: 1,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

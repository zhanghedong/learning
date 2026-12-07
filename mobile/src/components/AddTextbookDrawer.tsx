import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { ElasticSegmentedControl } from './ElasticSegmentedControl';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import type { LocalTextbookRow } from '../storage/learningDb';
import { getSubjectPalette, radii, type ThemeColors } from '../theme/tokens';

export type PickerStageFilter = 'all' | 'primary' | 'junior' | 'senior' | 'extra';

const STAGE_LABELS: Record<PickerStageFilter, string> = {
  all: '全部',
  primary: '小学',
  junior: '初中',
  senior: '高中',
  extra: '课外',
};

const STAGE_ORDER: PickerStageFilter[] = ['all', 'primary', 'junior', 'senior', 'extra'];
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

interface AddTextbookDrawerProps {
  visible: boolean;
  isLandscapePad: boolean;
  theme: ThemeColors;
  books: LocalTextbookRow[];
  enabledIds: Set<string>;
  subjectColorKeyMap: Map<string, string>;
  bookProgressMap: Map<string, { total: number; learned: number }>;
  onToggleBook: (bookId: string) => void;
  onClose: () => void;
}

/**
 * Textbook Picker Drawer:
 * - Stationary fade backdrop + bottom sheet spring (right drawer on landscape iPad).
 * - Fixed top stage segmented control + 1:1 finger-tracking horizontal stage pager.
 * - Check/uncheck textbooks to add/remove them from the user's Library list.
 */
export function AddTextbookDrawer({
  visible,
  isLandscapePad,
  theme,
  books,
  enabledIds,
  subjectColorKeyMap,
  bookProgressMap,
  onToggleBook,
  onClose,
}: AddTextbookDrawerProps) {
  const { height: screenH, width: screenW } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const [stageFilter, setStageFilter] = useState<PickerStageFilter>('all');
  const [pagerWidth, setPagerWidth] = useState(0);
  const pagerRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  const closingRef = useRef(false);
  const wasVisibleRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const sheetTravel = Math.max(screenH * 0.88, 540);
  const rightTravel = Math.min(560, Math.max(screenW * 0.6, 360));

  const backdropOpacity = useSharedValue(0);
  const translateY = useSharedValue(sheetTravel);
  const translateX = useSharedValue(rightTravel);

  const finishClose = useCallback(() => {
    closingRef.current = false;
    wasVisibleRef.current = false;
    setMounted(false);
    onCloseRef.current();
  }, []);

  const animateClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    wasVisibleRef.current = false;

    backdropOpacity.set(
      withTiming(0, { duration: 190, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
    );
    if (isLandscapePad) {
      translateX.set(
        withTiming(
          rightTravel,
          { duration: 220, easing: EASE_OUT, reduceMotion: ReduceMotion.System },
          (finished) => {
            if (finished) runOnJS(finishClose)();
          },
        ),
      );
    } else {
      translateY.set(
        withTiming(
          sheetTravel,
          { duration: 230, easing: EASE_OUT, reduceMotion: ReduceMotion.System },
          (finished) => {
            if (finished) runOnJS(finishClose)();
          },
        ),
      );
    }
  }, [backdropOpacity, finishClose, isLandscapePad, rightTravel, sheetTravel, translateX, translateY]);

  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      wasVisibleRef.current = true;
      closingRef.current = false;
      setMounted(true);
      backdropOpacity.set(0);
      if (isLandscapePad) {
        translateX.set(rightTravel);
        translateY.set(0);
      } else {
        translateY.set(sheetTravel);
        translateX.set(0);
      }

      backdropOpacity.set(
        withTiming(1, { duration: 180, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
      );
      if (isLandscapePad) {
        translateX.set(
          withSpring(0, { duration: 320, dampingRatio: 0.94, reduceMotion: ReduceMotion.System }),
        );
      } else {
        translateY.set(
          withSpring(0, { duration: 340, dampingRatio: 0.92, reduceMotion: ReduceMotion.System }),
        );
      }
    } else if (!visible && wasVisibleRef.current && !closingRef.current) {
      animateClose();
    }
  }, [visible, isLandscapePad, rightTravel, sheetTravel, backdropOpacity, translateX, translateY, animateClose]);

  const handleSelectStage = useCallback(
    (nextStage: PickerStageFilter) => {
      setStageFilter(nextStage);
      const idx = STAGE_ORDER.indexOf(nextStage);
      if (idx >= 0 && pagerWidth > 0) {
        pagerRef.current?.scrollTo({ x: idx * pagerWidth, animated: true });
      }
    },
    [pagerWidth],
  );

  const handlePagerMomentumEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (pagerWidth <= 0) return;
      const idx = Math.max(0, Math.min(STAGE_ORDER.length - 1, Math.round(e.nativeEvent.contentOffset.x / pagerWidth)));
      const nextStage = STAGE_ORDER[idx];
      if (nextStage && nextStage !== stageFilter) {
        setStageFilter(nextStage);
      }
    },
    [pagerWidth, stageFilter],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_evt, gesture) => {
          if (isLandscapePad) return false;
          return gesture.dy > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.2;
        },
        onPanResponderMove: (_evt, gesture) => {
          if (isLandscapePad) return;
          const dy = Math.max(0, gesture.dy);
          translateY.set(dy);
          backdropOpacity.set(Math.max(0.15, 1 - dy / (sheetTravel * 0.85)));
        },
        onPanResponderRelease: (_evt, gesture) => {
          if (isLandscapePad) return;
          if (gesture.dy > 95 || gesture.vy > 0.65) {
            animateClose();
          } else {
            translateY.set(
              withSpring(0, { duration: 280, dampingRatio: 0.9, reduceMotion: ReduceMotion.System }),
            );
            backdropOpacity.set(
              withTiming(1, { duration: 180, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
            );
          }
        },
        onPanResponderTerminate: () => {
          if (isLandscapePad) return;
          translateY.set(
            withSpring(0, { duration: 280, dampingRatio: 0.9, reduceMotion: ReduceMotion.System }),
          );
          backdropOpacity.set(
            withTiming(1, { duration: 180, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
          );
        },
      }),
    [animateClose, backdropOpacity, isLandscapePad, sheetTravel, translateY],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.get(),
  }));

  const panelStyle = useAnimatedStyle(() => ({
    transform: isLandscapePad
      ? [{ translateX: translateX.get() }]
      : [{ translateY: translateY.get() }],
  }));

  if (!mounted) return null;

  const selectedCount = books.filter((b) => enabledIds.has(b.id)).length;

  return (
    <Modal
      visible={mounted}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={animateClose}
    >
      <View style={[styles.root, isLandscapePad ? styles.rootRight : styles.rootBottom]}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={animateClose} />
        </Animated.View>

        <Animated.View
          style={[
            isLandscapePad ? styles.panelRight : styles.panelBottom,
            { backgroundColor: theme.bgPaper, borderColor: theme.border },
            panelStyle,
          ]}
        >
          {/* Fixed top-right close '×' */}
          <TactilePressable
            accessibilityLabel="关闭添加教材抽屉"
            haptic="none"
            hitSlop={10}
            style={styles.closeBtnFixed}
            onPress={animateClose}
          >
            <FlatIcon name="close" size={24} color={theme.textSecondary} strokeWidth={2.1} />
          </TactilePressable>

          {/* Draggable header region */}
          <View {...(!isLandscapePad ? panResponder.panHandlers : {})}>
            {!isLandscapePad && (
              <Pressable
                accessibilityLabel="下滑或点击收起抽屉"
                onPress={animateClose}
                style={styles.handleTouchArea}
              >
                <View style={[styles.sheetHandle, { backgroundColor: theme.borderStrong }]} />
              </Pressable>
            )}

            <View style={[styles.header, isLandscapePad && { paddingTop: 22 }]}>
              <Text style={[styles.title, { color: theme.textPrimary }]}>添加教材</Text>
              <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
                已选 {selectedCount} 本 · 勾选后即加入你的学习列表
              </Text>
            </View>
          </View>

          {/* Fixed Stage Filter Bar */}
          <View style={styles.stageBar}>
            <ElasticSegmentedControl
              options={STAGE_ORDER.map((st) => ({
                key: st,
                label: STAGE_LABELS[st],
              }))}
              activeKey={stageFilter}
              onSelect={handleSelectStage}
              theme={theme}
            />
          </View>

          {/* 1:1 Finger-Tracking Horizontal Stage Pager */}
          <View
            style={{ flex: 1 }}
            onLayout={(e) => {
              const w = Math.round(e.nativeEvent.layout.width);
              if (w > 0 && w !== pagerWidth) setPagerWidth(w);
            }}
          >
            {pagerWidth > 0 && (
              <ScrollView
                ref={pagerRef}
                horizontal
                pagingEnabled
                directionalLockEnabled
                showsHorizontalScrollIndicator={false}
                decelerationRate="fast"
                onMomentumScrollEnd={handlePagerMomentumEnd}
                style={{ flex: 1 }}
              >
                {STAGE_ORDER.map((st) => {
                  const stageBooks = books.filter((b) => st === 'all' || b.stage === st);
                  return (
                    <ScrollView
                      key={st}
                      style={{ width: pagerWidth, flex: 1 }}
                      contentContainerStyle={styles.pageContent}
                    >
                      {stageBooks.length === 0 ? (
                        <View style={[styles.emptyBox, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                          <Text style={{ fontSize: 14.5, color: theme.textSecondary }}>当前学段暂无可用教材</Text>
                        </View>
                      ) : (
                        stageBooks.map((b) => {
                          const checked = enabledIds.has(b.id);
                          const colorKey = subjectColorKeyMap.get(b.subjectId) ?? b.subjectId;
                          const pal = getSubjectPalette(colorKey, theme);
                          const prog = bookProgressMap.get(b.id) ?? { total: b.cardCount, learned: 0 };
                          const totalCount = prog.total || b.cardCount;
                          const learnedCount = Math.min(prog.learned, totalCount);
                          return (
                            <TactilePressable
                              key={b.id}
                              haptic="selection"
                              onPress={() => onToggleBook(b.id)}
                              style={[
                                styles.bookItem,
                                {
                                  backgroundColor: theme.bgSurface,
                                  borderColor: checked ? theme.subjectChinese : theme.border,
                                  borderWidth: checked ? 1.5 : StyleSheet.hairlineWidth,
                                },
                              ]}
                            >
                              <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <View style={[styles.badge, { backgroundColor: pal.bg }]}>
                                    <Text style={[styles.badgeText, { color: pal.fg }]}>
                                      {STAGE_LABELS[b.stage]} · {b.gradeLabel || '通用'}
                                    </Text>
                                  </View>
                                  <Text style={{ fontSize: 12.5, color: theme.textMuted, fontVariant: ['tabular-nums'] }}>
                                    共 {totalCount} 张{learnedCount > 0 ? ` · 已学 ${learnedCount}` : ''}
                                  </Text>
                                </View>
                                <Text style={[styles.bookTitle, { color: theme.textPrimary }]}>{b.title}</Text>
                              </View>

                              {/* Checkmark Indicator */}
                              <View
                                style={[
                                  styles.checkCircle,
                                  checked
                                    ? { backgroundColor: theme.subjectChinese, borderColor: theme.subjectChinese }
                                    : { backgroundColor: 'transparent', borderColor: theme.borderStrong },
                                ]}
                              >
                                {checked && <FlatIcon name="check" size={15} color="#FFFFFF" strokeWidth={2.6} />}
                              </View>
                            </TactilePressable>
                          );
                        })
                      )}
                    </ScrollView>
                  );
                })}
              </ScrollView>
            )}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  rootBottom: { justifyContent: 'flex-end' },
  rootRight: { flexDirection: 'row', justifyContent: 'flex-end' },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(20, 22, 26, 0.42)',
  },
  panelBottom: {
    height: '86%',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  panelRight: {
    width: '56%',
    maxWidth: 560,
    height: '100%',
    borderLeftWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  closeBtnFixed: {
    position: 'absolute',
    top: 12,
    right: 12,
    zIndex: 20,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleTouchArea: {
    width: '100%',
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  sheetHandle: {
    width: 42,
    height: 4.5,
    borderRadius: 3,
  },
  header: {
    paddingLeft: 20,
    paddingRight: 58,
    paddingTop: 4,
    paddingBottom: 10,
    gap: 3,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 13.5,
  },
  stageBar: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  pageContent: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 36,
    gap: 12,
  },
  emptyBox: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    alignItems: 'center',
  },
  bookItem: {
    borderRadius: radii.lg,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    shadowColor: '#1B2226',
    shadowOpacity: 0.04,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  bookTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    lineHeight: 22,
  },
  checkCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});

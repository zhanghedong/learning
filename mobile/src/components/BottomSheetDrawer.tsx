import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import { type ThemeColors } from '../theme/tokens';

interface BottomSheetDrawerProps {
  visible: boolean;
  isLandscapePad: boolean;
  theme: ThemeColors;
  title: string;
  subtitle?: string;
  /** Optional fixed height ratio (0..1) on phone/portrait so tab switches inside the sheet never resize the drawer */
  heightRatio?: number;
  /** Optional fixed sub-header rendered below title and above the ScrollView (e.g. segmented tabs) */
  headerExtra?: React.ReactNode;
  /** Optional infinite-scroll callback fired when scrolled near the bottom */
  onEndReached?: () => void;
  onClose: () => void;
  /** Optional fixed footer pinned below the scroll area (e.g. Cancel / Save buttons) */
  footer?: React.ReactNode;
  scrollable?: boolean;
  children: React.ReactNode;
}

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * Unified Bottom Sheet / Side Drawer matching TextbookDrawer's exact visual & motion grammar:
 * - Stationary dimmed backdrop fading in/out without sliding.
 * - Reanimated 4 spring slide-up from bottom on phone/portrait, right drawer on landscape pad.
 * - 1:1 vertical drag-down-to-dismiss handle + fixed top-right '×' close button.
 * - KeyboardAvoidingView & safe-area bottom inset built in.
 */
export function BottomSheetDrawer({
  visible,
  isLandscapePad,
  theme,
  title,
  subtitle,
  heightRatio,
  headerExtra,
  onEndReached,
  onClose,
  footer,
  scrollable = true,
  children,
}: BottomSheetDrawerProps) {
  const { height: screenH, width: screenW } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const closingRef = useRef(false);
  const wasVisibleRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const sheetTravel = Math.max(screenH * 0.85, 520);
  const rightTravel = Math.min(540, Math.max(screenW * 0.56, 360));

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
    Keyboard.dismiss();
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

  return (
    <Modal
      visible={mounted}
      transparent
      statusBarTranslucent
      animationType="none"
      onRequestClose={animateClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[
          styles.root,
          isLandscapePad
            ? styles.rootRight
            : [styles.rootBottom, { paddingTop: Math.max(insets.top + 8, 24) }],
        ]}
      >
        {/* Stationary dimmed backdrop */}
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={animateClose} />
        </Animated.View>

        {/* Sheet / Side Drawer Panel */}
        <Animated.View
          style={[
            isLandscapePad ? styles.panelRight : styles.panelBottom,
            !isLandscapePad && heightRatio
              ? { height: Math.round(screenH * heightRatio), maxHeight: '100%', flexShrink: 1 }
              : !isLandscapePad
                ? { maxHeight: '100%', flexShrink: 1 }
                : null,
            { backgroundColor: theme.bgSurface, borderColor: theme.border },
            panelStyle,
          ]}
        >
          {/* Fixed top-right close '×' */}
          <TactilePressable
            accessibilityLabel="关闭抽屉"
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

            <View
              style={[
                styles.header,
                { borderBottomColor: theme.border },
                isLandscapePad && { paddingTop: 22 },
              ]}
            >
              <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
              {Boolean(subtitle) && (
                <Text style={[styles.subtitle, { color: theme.textSecondary }]}>{subtitle}</Text>
              )}
            </View>
          </View>

          {headerExtra ? (
            <View style={styles.headerExtra}>{headerExtra}</View>
          ) : null}

          {scrollable ? (
            <ScrollView
              style={(!isLandscapePad && heightRatio) || isLandscapePad ? styles.scrollFlex : styles.scroll}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={16}
              onScroll={
                onEndReached
                  ? (e) => {
                      const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
                      if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 140) {
                        onEndReached();
                      }
                    }
                  : undefined
              }
              contentContainerStyle={[
                styles.scrollContent,
                headerExtra ? { paddingTop: 10 } : null,
                { paddingBottom: footer ? 18 : Math.max(28, insets.bottom + 18) },
              ]}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={[styles.scrollFlex, { paddingBottom: insets.bottom }]}>
              {children}
            </View>
          )}

          {footer ? (
            <View
              style={[
                styles.footer,
                {
                  borderTopColor: theme.border,
                  paddingBottom: Math.max(18, insets.bottom + 10),
                },
              ]}
            >
              {footer}
            </View>
          ) : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  rootBottom: {
    justifyContent: 'flex-end',
  },
  rootRight: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(20, 22, 24, 0.36)',
  },
  panelBottom: {
    width: '100%',
    maxHeight: '86%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    shadowColor: '#111518',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -6 },
    elevation: 16,
  },
  panelRight: {
    width: '52%',
    maxWidth: 520,
    minWidth: 360,
    height: '100%',
    borderTopLeftRadius: 24,
    borderBottomLeftRadius: 24,
    borderLeftWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    shadowColor: '#111518',
    shadowOpacity: 0.18,
    shadowRadius: 28,
    shadowOffset: { width: -6, height: 0 },
    elevation: 16,
  },
  handleTouchArea: {
    width: '100%',
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  sheetHandle: {
    width: 40,
    height: 4.5,
    borderRadius: 3,
    opacity: 0.72,
  },
  closeBtnFixed: {
    position: 'absolute',
    top: 14,
    right: 16,
    zIndex: 10,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    paddingHorizontal: 22,
    paddingTop: 4,
    paddingBottom: 14,
    paddingRight: 60,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  headerExtra: {
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 4,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  scrollFlex: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 22,
    paddingTop: 18,
    gap: 16,
  },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});

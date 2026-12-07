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
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import { radii, type ThemeColors } from '../theme/tokens';

interface TextbookDrawerProps {
  visible: boolean;
  isLandscapePad: boolean;
  theme: ThemeColors;
  stageBadgeText: string;
  stageBadgeBg: string;
  stageBadgeFg: string;
  cardCountText: string;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * Native-feeling Textbook Directory Drawer:
 * - Backdrop fades in immediately in place (never slides up with the sheet).
 * - Bottom sheet springs up from bottom on portrait/phone; right drawer slides in on landscape iPad.
 * - Top handle + header supports 1:1 swipe-down gesture (and tap on handle) to dismiss.
 * - Clean, larger fixed top-right '×' close icon without crowding content.
 */
export function TextbookDrawer({
  visible,
  isLandscapePad,
  theme,
  stageBadgeText,
  stageBadgeBg,
  stageBadgeFg,
  cardCountText,
  title,
  onClose,
  children,
}: TextbookDrawerProps) {
  const { height: screenH, width: screenW } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const closingRef = useRef(false);
  const wasVisibleRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const sheetTravel = Math.max(screenH * 0.85, 520);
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

      // Immediately fade in backdrop in place, then slide/spring sheet in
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
          // Activate only on clear downward vertical drag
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
      <View style={[styles.root, isLandscapePad ? styles.rootRight : styles.rootBottom]}>
        {/* Independent stationary backdrop — fades in/out without sliding */}
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={animateClose} />
        </Animated.View>

        {/* Sheet / Drawer Panel */}
        <Animated.View
          style={[
            isLandscapePad ? styles.panelRight : styles.panelBottom,
            { backgroundColor: theme.bgSurface, borderColor: theme.border },
            panelStyle,
          ]}
        >
          {/* Fixed top-right close '×' icon (does not crowd main content) */}
          <TactilePressable
            accessibilityLabel="关闭目录抽屉"
            haptic="none"
            hitSlop={10}
            style={styles.closeBtnFixed}
            onPress={animateClose}
          >
            <FlatIcon name="close" size={24} color={theme.textSecondary} strokeWidth={2.1} />
          </TactilePressable>

          {/* Draggable top region (handle + header) for swipe-down dismiss */}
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

            <View style={[styles.header, { borderBottomColor: theme.border }, isLandscapePad && { paddingTop: 22 }]}>
              <View style={styles.headerMetaRow}>
                <View style={[styles.badge, { backgroundColor: stageBadgeBg }]}>
                  <Text style={[styles.badgeText, { color: stageBadgeFg }]}>{stageBadgeText}</Text>
                </View>
                <View style={[styles.badge, { backgroundColor: theme.bgSubtle }]}>
                  <Text style={[styles.badgeText, { color: theme.textSecondary }]}>{cardCountText}</Text>
                </View>
              </View>
              <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
            </View>
          </View>

          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
            {children}
          </ScrollView>
        </Animated.View>
      </View>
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
    backgroundColor: 'rgba(20, 22, 26, 0.42)',
  },
  panelBottom: {
    height: '84%',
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
    paddingTop: 6,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  headerMetaRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  badgeText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 36,
    gap: 14,
  },
});

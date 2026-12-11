import { BlurView } from 'expo-blur';
import React, { useEffect } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { FlatIcon, type FlatIconName } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import { radii, type ThemeColors } from '../theme/tokens';

export interface FloatingNavItem<T extends string> {
  key: T;
  label: string;
  icon: FlatIconName;
}

interface FloatingNavProps<T extends string> {
  items: FloatingNavItem<T>[];
  activeKey: T;
  onSelect: (key: T) => void;
  orientation: 'horizontal' | 'vertical';
  theme: ThemeColors;
  compact?: boolean;
  /** Render a warm-paper / dark-canvas bottom gradient scrim behind the horizontal dock so scrolling cards dissolve smoothly. */
  showScrim?: boolean;
}

const DOCK_PADDING = 6;

function horizontalDockLayout(bottomInset: number, compact: boolean) {
  const bottomOffset = Platform.OS === 'android'
    ? bottomInset + (compact ? 18 : 28)
    : compact
      ? Math.max(10, bottomInset - 14)
      : Math.max(16, bottomInset);

  return {
    bottomOffset,
    itemHeight: compact ? 46 : 54,
    padding: compact ? 4 : DOCK_PADDING,
  };
}

export function getTabletBottomDockTop(bottomInset: number) {
  const { bottomOffset, itemHeight, padding } = horizontalDockLayout(bottomInset, false);
  return bottomOffset + itemHeight + padding * 2;
}

/**
 * UI-thread Reanimated 4 + native BlurView Frosted-Glass Floating Pill Navigation.
 * - Horizontal mode (Pad Portrait / Phone): centered frosted-glass bottom capsule.
 * - Vertical mode (Pad Landscape): floating frosted-glass left rail capsule.
 */
export function FloatingNav<T extends string>({
  items,
  activeKey,
  onSelect,
  orientation,
  theme,
  compact = false,
  showScrim = false,
}: FloatingNavProps<T>) {
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.key === activeKey),
  );

  const insets = useSafeAreaInsets();
  const isVertical = orientation === 'vertical';
  const horizontalDock = horizontalDockLayout(insets.bottom, compact);
  const dockPadding = isVertical ? DOCK_PADDING : horizontalDock.padding;
  const itemWidth = isVertical
    ? 74
    : compact
      ? items.length >= 4
        ? 76
        : 86
      : items.length >= 4
        ? 108
        : 118;
  const itemHeight = isVertical ? 66 : horizontalDock.itemHeight;
  const step = isVertical ? itemHeight : itemWidth;

  const offset = useSharedValue(activeIndex * step);

  useEffect(() => {
    offset.set(
      withSpring(activeIndex * step, {
        duration: 300,
        dampingRatio: 0.92,
        reduceMotion: ReduceMotion.System,
      }),
    );
  }, [activeIndex, step, offset]);

  const pillAnimatedStyle = useAnimatedStyle(() => ({
    transform: isVertical
      ? [{ translateY: offset.get() }]
      : [{ translateX: offset.get() }],
  }));

  const dockRadius = isVertical ? 26 : radii.pill;
  const dockSize = isVertical
    ? {
        width: itemWidth + dockPadding * 2,
        height: itemHeight * items.length + dockPadding * 2,
        borderRadius: dockRadius,
      }
    : {
        width: itemWidth * items.length + dockPadding * 2,
        height: itemHeight + dockPadding * 2,
        borderRadius: dockRadius,
      };

  const isDark = theme.bgSurface.toLowerCase().startsWith('#1') || theme.bgSurface.toLowerCase().startsWith('#2');
  // Warm-paper frosted surface harmonizes with bgPaper (#F6F3EC) while clearly separating from white cards beneath.
  const glassTintOverlay = isDark ? 'rgba(28, 33, 39, 0.86)' : 'rgba(253, 251, 246, 0.84)';
  const androidSurfaceBg = isDark ? 'rgba(30, 34, 39, 0.96)' : 'rgba(253, 251, 246, 0.97)';
  const dockRim = isDark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(28, 34, 38, 0.08)';
  const dockHeight = itemHeight + dockPadding * 2;
  const scrimHeight = horizontalDock.bottomOffset + dockHeight + (compact ? 30 : 36);

  return (
    <>
      {!isVertical && showScrim && (
        <View
          pointerEvents="none"
          style={[styles.bottomScrimWrap, { height: scrimHeight }]}
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="floatingNavBottomFade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={theme.bgPaper} stopOpacity="0" />
                <Stop offset="0.34" stopColor={theme.bgPaper} stopOpacity="0.58" />
                <Stop offset="0.68" stopColor={theme.bgPaper} stopOpacity="0.94" />
                <Stop offset="1" stopColor={theme.bgPaper} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#floatingNavBottomFade)" />
          </Svg>
        </View>
      )}
      <View
        pointerEvents="box-none"
        style={
          isVertical
            ? styles.verticalOuter
            : [styles.horizontalOuter, { bottom: horizontalDock.bottomOffset }]
        }
      >
        {/* Outer shadow wrapper (no overflow:hidden so iOS shadow renders cleanly) */}
        <View
          style={[
            styles.dockShadow,
            Platform.OS === 'ios' && isDark && styles.dockShadowDark,
            dockSize,
            Platform.OS === 'android' && { backgroundColor: androidSurfaceBg },
          ]}
        >
          {/* Inner clipped Liquid Glass capsule */}
          <View
            style={[
              styles.dockClip,
              dockSize,
              {
                padding: dockPadding,
                flexDirection: isVertical ? 'column' : 'row',
                borderWidth: Platform.OS === 'android' ? 1 : StyleSheet.hairlineWidth,
                borderColor: Platform.OS === 'android' ? theme.border : dockRim,
                backgroundColor: Platform.OS === 'android' ? androidSurfaceBg : 'transparent',
              },
            ]}
          >
            {Platform.OS === 'ios' && (
              <>
                <BlurView
                  intensity={isDark ? 55 : 68}
                  tint={isDark ? 'dark' : 'light'}
                  style={StyleSheet.absoluteFill}
                />
                <View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, { backgroundColor: glassTintOverlay }]}
                />
              </>
            )}

            {/* Sliding Active Background Pill (UI thread) */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.activePill,
                {
                  top: dockPadding,
                  left: dockPadding,
                  width: itemWidth,
                  height: itemHeight,
                  borderRadius: isVertical ? 20 : radii.pill,
                  backgroundColor: theme.subjectChineseBg,
                },
                pillAnimatedStyle,
              ]}
            />

            {items.map((item) => {
              const active = item.key === activeKey;
              return (
                <TactilePressable
                  key={item.key}
                  pressScale={0.94}
                  pressOpacity={0.86}
                  haptic="none"
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelect(item.key)}
                  style={[
                    styles.item,
                    {
                      width: itemWidth,
                      height: itemHeight,
                      flexDirection: isVertical || compact ? 'column' : 'row',
                      gap: compact && !isVertical ? 3 : isVertical ? 4 : 7,
                    },
                  ]}
                >
                  <FlatIcon
                    name={item.icon}
                    size={compact && !isVertical ? 18 : isVertical ? 20 : 19}
                    color={active ? theme.subjectChinese : theme.textSecondary}
                    strokeWidth={active ? 2.15 : 1.75}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.label,
                      {
                        color: active ? theme.subjectChinese : theme.textSecondary,
                        fontWeight: active ? '700' : '500',
                        fontSize: compact && !isVertical ? 10.5 : isVertical ? 12 : 14,
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </TactilePressable>
              );
            })}
          </View>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  bottomScrimWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 18,
  },
  horizontalOuter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 18,
    alignItems: 'center',
    zIndex: 20,
  },
  verticalOuter: {
    justifyContent: 'center',
    paddingLeft: 18,
    paddingRight: 6,
    zIndex: 20,
  },
  dockShadow: {
    ...Platform.select({
      ios: {
        shadowColor: '#1B2226',
        shadowOpacity: 0.085,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 6 },
      },
      android: {
        elevation: 6,
      },
    }),
  },
  dockShadowDark: {
    shadowColor: '#000000',
    shadowOpacity: 0.34,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  dockClip: {
    overflow: 'hidden',
    position: 'relative',
  },
  activePill: {
    position: 'absolute',
  },
  item: {
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  label: {
    letterSpacing: 0.1,
  },
});

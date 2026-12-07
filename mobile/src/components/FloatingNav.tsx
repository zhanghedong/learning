import React, { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { FlatIcon, type FlatIconName } from './FlatIcon';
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
}

const DOCK_PADDING = 6;

/**
 * Floating Pill Navigation with spring-animated sliding active background indicator.
 * - Horizontal mode (Pad Portrait / Phone): centered floating bottom capsule, pill slides via translateX.
 * - Vertical mode (Pad Landscape): floating left rail capsule, pill slides via translateY.
 */
export function FloatingNav<T extends string>({
  items,
  activeKey,
  onSelect,
  orientation,
  theme,
  compact = false,
}: FloatingNavProps<T>) {
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.key === activeKey),
  );

  const isVertical = orientation === 'vertical';
  const itemWidth = isVertical ? 74 : compact ? 84 : 118;
  const itemHeight = isVertical ? 66 : 54;
  const step = isVertical ? itemHeight : itemWidth;

  const slideAnim = useRef(new Animated.Value(activeIndex * step)).current;

  useEffect(() => {
    Animated.spring(slideAnim, {
      toValue: activeIndex * step,
      useNativeDriver: true,
      damping: 20,
      stiffness: 220,
      mass: 0.85,
    }).start();
  }, [activeIndex, step, slideAnim]);

  const dockStyle = isVertical
    ? {
        width: itemWidth + DOCK_PADDING * 2,
        height: itemHeight * items.length + DOCK_PADDING * 2,
        borderRadius: 28,
      }
    : {
        width: itemWidth * items.length + DOCK_PADDING * 2,
        height: itemHeight + DOCK_PADDING * 2,
        borderRadius: radii.pill,
      };

  const pillTransform = isVertical
    ? [{ translateY: slideAnim }]
    : [{ translateX: slideAnim }];

  return (
    <View
      pointerEvents="box-none"
      style={isVertical ? styles.verticalOuter : styles.horizontalOuter}
    >
      <View
        style={[
          styles.dock,
          dockStyle,
          {
            backgroundColor: theme.bgSurface,
            borderColor: theme.border,
            flexDirection: isVertical ? 'column' : 'row',
          },
        ]}
      >
        {/* Sliding Active Background Pill */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.activePill,
            {
              width: itemWidth,
              height: itemHeight,
              borderRadius: isVertical ? 22 : radii.pill,
              backgroundColor: theme.subjectChineseBg,
              transform: pillTransform,
            },
          ]}
        />

        {items.map((item) => {
          const active = item.key === activeKey;
          return (
            <Pressable
              key={item.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => onSelect(item.key)}
              style={[
                styles.item,
                {
                  width: itemWidth,
                  height: itemHeight,
                  flexDirection: isVertical || compact ? 'column' : 'row',
                  gap: isVertical || compact ? 4 : 7,
                },
              ]}
            >
              <FlatIcon
                name={item.icon}
                size={isVertical || compact ? 20 : 19}
                color={active ? theme.subjectChinese : theme.textSecondary}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.label,
                  {
                    color: active ? theme.subjectChinese : theme.textSecondary,
                    fontWeight: active ? '700' : '500',
                    fontSize: isVertical || compact ? 12 : 14.5,
                  },
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
  dock: {
    padding: DOCK_PADDING,
    borderWidth: 1,
    position: 'relative',
    ...Platform.select({
      ios: {
        shadowColor: '#23262B',
        shadowOpacity: 0.09,
        shadowRadius: 20,
        shadowOffset: { width: 0, height: 10 },
      },
      android: {
        elevation: 8,
      },
    }),
  },
  activePill: {
    position: 'absolute',
    top: DOCK_PADDING,
    left: DOCK_PADDING,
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

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { TactilePressable } from './TactilePressable';
import { radii, type ThemeColors } from '../theme/tokens';

export interface SegmentOption<T extends string> {
  key: T;
  label: string;
}

interface ElasticSegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  activeKey: T;
  onSelect: (key: T) => void;
  theme: ThemeColors;
}

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * UI-thread Reanimated 4 Elastic Rubber-Band Segmented Pill Control.
 * Leading edge sprints to the target tag while trailing edge stretches and snaps behind,
 * producing an authentic liquid rubber-band stretch across variable-width labels.
 */
export function ElasticSegmentedControl<T extends string>({
  options,
  activeKey,
  onSelect,
  theme,
}: ElasticSegmentedControlProps<T>) {
  const [layouts, setLayouts] = useState<Record<string, { x: number; width: number }>>({});
  const initializedRef = useRef(false);

  // Track left and right edges independently on the UI thread for true rubber-band stretch
  const edgeLeft = useSharedValue(0);
  const edgeRight = useSharedValue(0);
  const pillVisible = useSharedValue(0);

  const handleItemLayout = useCallback((key: string, e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    setLayouts((prev) => {
      const existing = prev[key];
      if (existing && Math.abs(existing.x - x) < 0.5 && Math.abs(existing.width - width) < 0.5) {
        return prev;
      }
      return { ...prev, [key]: { x, width } };
    });
  }, []);

  useEffect(() => {
    const target = layouts[activeKey];
    if (!target) return;
    const nextLeft = target.x;
    const nextRight = target.x + target.width;

    if (!initializedRef.current) {
      initializedRef.current = true;
      edgeLeft.set(nextLeft);
      edgeRight.set(nextRight);
      pillVisible.set(1);
      return;
    }

    const prevLeft = edgeLeft.get();
    const movingRight = nextLeft > prevLeft;

    if (movingRight) {
      // Right edge leads immediately; left edge stretches like a rubber band and snaps in behind
      edgeRight.set(
        withTiming(nextRight, { duration: 190, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
      );
      edgeLeft.set(
        withDelay(
          55,
          withSpring(nextLeft, { duration: 310, dampingRatio: 0.78, reduceMotion: ReduceMotion.System }),
        ),
      );
    } else if (nextLeft < prevLeft) {
      // Left edge leads immediately; right edge stretches and snaps in behind
      edgeLeft.set(
        withTiming(nextLeft, { duration: 190, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
      );
      edgeRight.set(
        withDelay(
          55,
          withSpring(nextRight, { duration: 310, dampingRatio: 0.78, reduceMotion: ReduceMotion.System }),
        ),
      );
    } else {
      edgeLeft.set(withTiming(nextLeft, { duration: 180, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
      edgeRight.set(withTiming(nextRight, { duration: 180, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    }
  }, [activeKey, layouts, edgeLeft, edgeRight, pillVisible]);

  const indicatorStyle = useAnimatedStyle(() => {
    const l = edgeLeft.get();
    const r = edgeRight.get();
    return {
      opacity: pillVisible.get(),
      transform: [{ translateX: l }],
      width: Math.max(24, r - l),
    };
  });

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.scrollContent}
    >
      <View style={[styles.track, { backgroundColor: theme.bgSubtle }]}>
        {/* Absolutely-positioned childless elastic pill (zero layout reflow on siblings) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.activePill,
            { backgroundColor: theme.subjectChinese },
            indicatorStyle,
          ]}
        />

        {options.map((opt) => {
          const active = opt.key === activeKey;
          return (
            <View
              key={opt.key}
              onLayout={(e) => handleItemLayout(opt.key, e)}
            >
              <TactilePressable
                haptic="selection"
                pressScale={0.96}
                pressOpacity={0.9}
                onPress={() => onSelect(opt.key)}
                style={styles.pillBtn}
              >
                <Text
                  style={[
                    styles.pillText,
                    {
                      color: active ? '#FFFFFF' : theme.textSecondary,
                      fontWeight: active ? '700' : '500',
                    },
                  ]}
                >
                  {opt.label}
                </Text>
              </TactilePressable>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingVertical: 2,
  },
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    borderRadius: radii.pill,
    position: 'relative',
  },
  activePill: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 0,
    borderRadius: radii.pill,
  },
  pillBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radii.pill,
    zIndex: 1,
  },
  pillText: {
    fontSize: 14.5,
  },
});

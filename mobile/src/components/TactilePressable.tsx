import React from 'react';
import {
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { triggerHaptic, type HapticKind } from '../utils/haptics';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

export interface TactilePressableProps extends Omit<PressableProps, 'style'> {
  style?: StyleProp<ViewStyle>;
  /** Target scale when pressed down (default 0.97 per animate-expo). */
  pressScale?: number;
  /** Target opacity when pressed down (default 0.9). */
  pressOpacity?: number;
  /** Optional semantic haptic fired on press commit. */
  haptic?: HapticKind;
}

/**
 * UI-thread Reanimated 4 Pressable with crisp 110ms EASE_OUT press feedback,
 * pressRetentionOffset, system reduced-motion support, and optional cross-platform haptics.
 */
export function TactilePressable({
  style,
  pressScale = 0.97,
  pressOpacity = 0.9,
  haptic = 'none',
  disabled,
  onPressIn,
  onPressOut,
  onPress,
  children,
  ...rest
}: TactilePressableProps) {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.get(),
    transform: [{ scale: scale.get() }],
  }));

  const handlePressIn = (e: GestureResponderEvent) => {
    if (!disabled) {
      scale.set(withTiming(pressScale, { duration: 100, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
      opacity.set(withTiming(pressOpacity, { duration: 100, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    }
    onPressIn?.(e);
  };

  const handlePressOut = (e: GestureResponderEvent) => {
    scale.set(withTiming(1, { duration: 140, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    opacity.set(withTiming(1, { duration: 140, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
    onPressOut?.(e);
  };

  const handlePress = (e: GestureResponderEvent) => {
    if (!disabled && haptic !== 'none') {
      triggerHaptic(haptic);
    }
    onPress?.(e);
  };

  return (
    <AnimatedPressable
      pressRetentionOffset={{ top: 12, bottom: 12, left: 12, right: 12 }}
      {...rest}
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={handlePress}
      style={[style, animatedStyle]}
    >
      {children}
    </AnimatedPressable>
  );
}

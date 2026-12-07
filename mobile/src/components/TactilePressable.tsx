import React, { useRef } from 'react';
import {
  Animated,
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export interface TactilePressableProps extends Omit<PressableProps, 'style'> {
  style?: StyleProp<ViewStyle>;
  /** Target scale when pressed down (default 0.96). */
  pressScale?: number;
  /** Target opacity when pressed down (default 0.88). */
  pressOpacity?: number;
}

/**
 * Drop-in Pressable with silky GPU-accelerated spring scale + subtle opacity micro-interaction.
 * Works seamlessly on iOS, iPadOS, Android phones, and Android tablets.
 */
export function TactilePressable({
  style,
  pressScale = 0.96,
  pressOpacity = 0.88,
  disabled,
  onPressIn,
  onPressOut,
  children,
  ...rest
}: TactilePressableProps) {
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const opacityAnim = useRef(new Animated.Value(1)).current;

  const handlePressIn = (e: GestureResponderEvent) => {
    if (!disabled) {
      Animated.parallel([
        Animated.timing(scaleAnim, {
          toValue: pressScale,
          duration: 85,
          useNativeDriver: true,
        }),
        Animated.timing(opacityAnim, {
          toValue: pressOpacity,
          duration: 85,
          useNativeDriver: true,
        }),
      ]).start();
    }
    onPressIn?.(e);
  };

  const handlePressOut = (e: GestureResponderEvent) => {
    Animated.parallel([
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 6,
        tension: 260,
        useNativeDriver: true,
      }),
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 120,
        useNativeDriver: true,
      }),
    ]).start();
    onPressOut?.(e);
  };

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={[
        style,
        {
          opacity: opacityAnim,
          transform: [{ scale: scaleAnim }],
        },
      ]}
    >
      {children}
    </AnimatedPressable>
  );
}

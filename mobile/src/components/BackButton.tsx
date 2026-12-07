import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';
import { useTheme } from '../theme/ThemeProvider';

interface BackButtonProps {
  onPress: () => void;
  label?: string;
}

/**
 * Unified borderless native-style back button (`‹ 返回`) used across all sub-screens.
 */
export function BackButton({ onPress, label = '返回' }: BackButtonProps) {
  const { theme } = useTheme();
  return (
    <TactilePressable
      accessibilityLabel={label}
      haptic="none"
      hitSlop={10}
      style={styles.btn}
      onPress={onPress}
    >
      <FlatIcon name="back" size={22} color={theme.textPrimary} strokeWidth={2.1} />
      <Text style={[styles.label, { color: theme.textPrimary }]}>{label}</Text>
    </TactilePressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 6,
    paddingRight: 8,
    alignSelf: 'flex-start',
  },
  label: {
    fontSize: 16,
    fontWeight: '600',
  },
});

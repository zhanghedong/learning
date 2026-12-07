import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

export type HapticKind = 'none' | 'selection' | 'light' | 'medium' | 'success';

/**
 * Cross-platform semantic haptics (iPhone, iPad, Android Phone, Android Pad).
 * Safely degrades to silent no-op on Web, iPads without Taptic Engine, or Android devices with haptics disabled.
 */
export function triggerHaptic(kind: HapticKind): void {
  if (kind === 'none' || Platform.OS === 'web') return;
  try {
    if (kind === 'selection') {
      void Haptics.selectionAsync();
    } else if (kind === 'light') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } else if (kind === 'medium') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } else if (kind === 'success') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  } catch {
    // Graceful no-op on hardware without haptic actuator
  }
}

export type HapticKind = 'none' | 'selection' | 'light' | 'medium' | 'success';

/**
 * Global haptics disabled per user preference: all tap interactions remain silent & vibration-free.
 */
export function triggerHaptic(_kind: HapticKind): void {
  // Intentionally silent no-op
}

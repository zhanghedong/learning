import { BlurView } from 'expo-blur';
import * as ScreenCapture from 'expo-screen-capture';
import React, { useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus, Platform, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../../theme/ThemeProvider';

type SecureChatViewProps = {
  children: React.ReactNode;
  onBackground?: () => void;
  onForegroundReturn?: () => Promise<boolean>;
  onScreenshotDetected?: () => void;
};

/**
 * Protects private chat screens:
 * - Android: enables FLAG_SECURE via expo-screen-capture (blocks screenshots, recording, recents).
 * - iOS & Android: overlays an opaque BlurView immediately on app inactive/background,
 *   calls onBackground when entering background (to immediately lock the room),
 *   and re-validates on foreground return before lifting the shield.
 * - Listens to screenshot notifications to flash a warning shield.
 */
export function SecureChatView({
  children,
  onBackground,
  onForegroundReturn,
  onScreenshotDetected,
}: SecureChatViewProps) {
  const { theme, themeMode } = useTheme();
  ScreenCapture.usePreventScreenCapture('private-chat-secure');

  const [shielded, setShielded] = useState(false);
  const [screenshotNotice, setScreenshotNotice] = useState(false);
  const appStateRef = useRef<AppStateStatus>((AppState.currentState as AppStateStatus) || 'active');
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;

      if (nextState === 'inactive') {
        setShielded(true);
        return;
      }
      if (nextState === 'background') {
        setShielded(true);
        onBackground?.();
        return;
      }
      if (nextState === 'active' && (prev === 'inactive' || prev === 'background')) {
        if (onForegroundReturn) {
          void onForegroundReturn()
            .then(() => setShielded(false))
            .catch(() => setShielded(false));
        } else {
          setShielded(false);
        }
      }
    });
    return () => sub.remove();
  }, [onBackground, onForegroundReturn]);

  useEffect(() => {
    const sub = ScreenCapture.addScreenshotListener(() => {
      setScreenshotNotice(true);
      onScreenshotDetected?.();
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setScreenshotNotice(false), 3000);
    });
    return () => {
      sub.remove();
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, [onScreenshotDetected]);

  return (
    <View style={styles.container}>
      {children}

      {shielded && (
        <View style={[StyleSheet.absoluteFill, styles.shield]} pointerEvents="auto">
          <BlurView
            intensity={95}
            tint={themeMode === 'dark' ? 'dark' : 'light'}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: themeMode === 'dark' ? 'rgba(10,14,13,0.78)' : 'rgba(247,244,237,0.82)' },
            ]}
          />
          <Text style={[styles.shieldTitle, { color: theme.textPrimary }]}>竹简</Text>
          <Text style={[styles.shieldSub, { color: theme.textSecondary }]}>正在恢复页面…</Text>
        </View>
      )}

      {screenshotNotice && (
        <View style={[StyleSheet.absoluteFill, styles.shield]} pointerEvents="auto">
          <BlurView intensity={90} tint="dark" style={StyleSheet.absoluteFill} />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(15,20,18,0.86)' }]} />
          <Text style={[styles.shieldTitle, { color: '#FFFFFF' }]}>当前页面不支持截屏</Text>
          <Text style={[styles.shieldSub, { color: 'rgba(255,255,255,0.75)' }]}>
            {Platform.OS === 'ios'
              ? '请妥善保管页面内容。'
              : '系统已拦截截屏操作。'}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  shield: {
    zIndex: 999,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 8,
  },
  shieldTitle: { fontSize: 19, fontWeight: '700' },
  shieldSub: { fontSize: 14, textAlign: 'center' },
});

import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { BackButton } from '../../../components/BackButton';
import { TactilePressable } from '../../../components/TactilePressable';
import type { EggSurprise } from '../types';

const ALLOWED_PREFIX = 'https://review.studynote.me/easter-eggs/';

function buildEggUrl(base: string, egg: EggSurprise): string | null {
  let raw: string | null = null;
  if (egg.themeKey === 'custom' && egg.customUrl && egg.customUrl.startsWith(ALLOWED_PREFIX)) {
    raw = egg.customUrl;
  } else {
    const origin = base.replace(/\/$/, '');
    if (!origin.startsWith('https://')) return null;
    const file =
      egg.themeKey === 'christmas'
        ? 'christmas.html'
        : egg.themeKey === 'valentine'
          ? 'valentine.html'
          : egg.themeKey === 'birthday'
            ? 'birthday.html'
            : 'default.html';
    raw = `${origin}/easter-eggs/${file}`;
  }
  const params = new URLSearchParams();
  if (egg.title) params.set('title', egg.title);
  if (egg.subtitle) params.set('subtitle', egg.subtitle);
  const qs = params.toString();
  return qs ? `${raw}${raw.includes('?') ? '&' : '?'}${qs}` : raw;
}

type EasterEggSurpriseViewProps = {
  apiBase: string;
  egg: EggSurprise;
  onContinue: () => void;
  onBack: () => void;
};

/**
 * Full-screen HTML animated Easter egg shown AFTER entering the correct passcode
 * when an active portal theme is configured in Admin.
 */
export function EasterEggSurpriseView({
  apiBase,
  egg,
  onContinue,
  onBack,
}: EasterEggSurpriseViewProps) {
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);

  const url = useMemo(() => buildEggUrl(apiBase, egg), [apiBase, egg]);

  return (
    <View style={styles.root}>
      {url && !failed ? (
        <WebView
          source={{ uri: url }}
          style={StyleSheet.absoluteFill}
          scrollEnabled={false}
          bounces={false}
          incognito
          domStorageEnabled={false}
          allowFileAccess={false}
          allowUniversalAccessFromFileURLs={false}
          setSupportMultipleWindows={false}
          originWhitelist={['https://review.studynote.me']}
          onShouldStartLoadWithRequest={(req) => req.url === url}
          onError={() => setFailed(true)}
          onHttpError={() => setFailed(true)}
        />
      ) : (
        <View style={styles.fallback}>
          <Text style={styles.fallbackTitle}>{egg.title || '彩蛋'}</Text>
          {!!egg.subtitle && <Text style={styles.fallbackSub}>{egg.subtitle}</Text>}
        </View>
      )}

      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <BackButton onPress={onBack} />
      </View>

      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 28 }]}>
        <TactilePressable
          accessibilityRole="button"
          onPress={onContinue}
          style={styles.continueBtn}
        >
          <Text style={styles.continueText}>进入小纸条 ›</Text>
        </TactilePressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0E1A17' },
  topBar: { position: 'absolute', top: 0, left: 16, right: 16, zIndex: 10 },
  bottomBar: {
    position: 'absolute',
    left: 24,
    right: 24,
    bottom: 0,
    zIndex: 10,
    alignItems: 'center',
  },
  continueBtn: {
    minWidth: 180,
    height: 48,
    paddingHorizontal: 28,
    borderRadius: 999,
    backgroundColor: 'rgba(244, 239, 228, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(244, 239, 228, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  continueText: { color: '#F6F0E2', fontSize: 15.5, fontWeight: '700', letterSpacing: 1 },
  fallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  fallbackTitle: { fontSize: 28, fontWeight: '700', color: '#F6F0E2' },
  fallbackSub: { fontSize: 15.5, color: 'rgba(246,240,226,0.8)', textAlign: 'center' },
});

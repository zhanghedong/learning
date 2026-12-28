import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { BackButton } from '../../../components/BackButton';
import { TactilePressable } from '../../../components/TactilePressable';
import type { PortalResponse } from '../types';

const FALLBACK_HTML = `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:radial-gradient(ellipse at 50% 25%,#1c352d 0%,#0e1a17 60%,#070d0c 100%);}</style>
</head><body></body></html>`;

const ALLOWED_PREFIX = 'https://review.studynote.me/easter-eggs/';

function resolveThemeUrl(base: string, portal: PortalResponse | null): string | null {
  if (!portal) return null;
  if (portal.themeKey === 'custom' && portal.customUrl && portal.customUrl.startsWith(ALLOWED_PREFIX)) {
    return portal.customUrl;
  }
  const origin = base.replace(/\/$/, '');
  if (!origin.startsWith('https://')) return null;
  const file =
    portal.themeKey === 'christmas'
      ? 'christmas.html'
      : portal.themeKey === 'valentine'
        ? 'valentine.html'
        : portal.themeKey === 'birthday'
          ? 'birthday.html'
          : 'default.html';
  return `${origin}/easter-eggs/${file}`;
}

type EasterEggGateProps = {
  apiBase: string;
  portal: PortalResponse | null;
  busy: boolean;
  error: string;
  onSubmitCode: (code: string) => void;
  onBack: () => void;
};

export function EasterEggGate({
  apiBase,
  portal,
  busy,
  error,
  onSubmitCode,
  onBack,
}: EasterEggGateProps) {
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState('');
  const [webFailed, setWebFailed] = useState(false);
  const shiftY = useSharedValue(0);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      const kbHeight = e.endCoordinates?.height ?? 280;
      const duration = Platform.OS === 'ios' && e.duration > 0 ? e.duration : 240;
      // Lift centered card smoothly by half the keyboard height as a single composite layer
      shiftY.value = withTiming(-Math.round(kbHeight * 0.42), {
        duration,
        easing: Easing.out(Easing.cubic),
      });
    });
    const hideSub = Keyboard.addListener(hideEvent, (e) => {
      const duration = Platform.OS === 'ios' && e.duration > 0 ? e.duration : 220;
      shiftY.value = withTiming(0, {
        duration,
        easing: Easing.out(Easing.cubic),
      });
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [shiftY]);

  const cardAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: shiftY.value }],
  }));

  const remoteUrl = useMemo(() => resolveThemeUrl(apiBase, portal), [apiBase, portal]);
  const useRemote = Boolean(remoteUrl) && !webFailed;

  function submit() {
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    Keyboard.dismiss();
    onSubmitCode(trimmed);
  }

  return (
    <View style={styles.root}>
      {/* Ambient theme WebView: display only, no inputs, no native bridge */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <WebView
          source={useRemote && remoteUrl ? { uri: remoteUrl } : { html: FALLBACK_HTML }}
          style={styles.webview}
          scrollEnabled={false}
          bounces={false}
          incognito
          domStorageEnabled={false}
          allowFileAccess={false}
          allowUniversalAccessFromFileURLs={false}
          setSupportMultipleWindows={false}
          originWhitelist={useRemote ? ['https://review.studynote.me'] : ['about:blank', 'data:*']}
          onShouldStartLoadWithRequest={(req) => {
            if (!useRemote) return req.url === 'about:blank' || req.url.startsWith('data:');
            return req.url === remoteUrl;
          }}
          onError={() => setWebFailed(true)}
          onHttpError={() => setWebFailed(true)}
        />
      </View>

      <Pressable style={StyleSheet.absoluteFill} onPress={Keyboard.dismiss} />

      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <BackButton onPress={onBack} />
      </View>

      <View
        style={[styles.centerWrap, { paddingBottom: insets.bottom + 24 }]}
        pointerEvents="box-none"
      >
        <Animated.View style={[styles.card, cardAnimStyle]}>
          <Text style={styles.title}>{portal?.title || '彩蛋'}</Text>
          <Text style={styles.subtitle}>{portal?.subtitle || '输入暗号开启私密空间'}</Text>

          <TextInput
            accessibilityLabel="彩蛋暗号"
            value={code}
            onChangeText={setCode}
            placeholder="请输入暗号"
            placeholderTextColor="rgba(244,239,228,0.45)"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            editable={!busy}
            onSubmitEditing={submit}
            style={styles.input}
          />

          {!!error && <Text style={styles.error}>{error}</Text>}

          <TactilePressable
            accessibilityRole="button"
            disabled={busy || !code.trim()}
            onPress={submit}
            style={[styles.submitBtn, (busy || !code.trim()) && styles.dim]}
          >
            {busy ? (
              <ActivityIndicator color="#0E1A17" />
            ) : (
              <Text style={styles.submitText}>开启</Text>
            )}
          </TactilePressable>
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0E1A17' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  topBar: { position: 'absolute', top: 0, left: 16, right: 16, zIndex: 10 },
  centerWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 24 },
  card: {
    backgroundColor: 'rgba(14, 26, 23, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(212, 180, 118, 0.28)',
    borderRadius: 22,
    padding: 24,
    gap: 14,
  },
  title: { fontSize: 24, fontWeight: '700', color: '#F4EFE4', textAlign: 'center' },
  subtitle: { fontSize: 14, color: 'rgba(244,239,228,0.72)', textAlign: 'center', marginBottom: 4 },
  input: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(212, 180, 118, 0.35)',
    backgroundColor: 'rgba(7, 13, 12, 0.65)',
    paddingHorizontal: 16,
    fontSize: 16,
    color: '#F4EFE4',
  },
  error: { fontSize: 13.5, color: '#F28B82', textAlign: 'center' },
  submitBtn: {
    height: 48,
    borderRadius: 999,
    backgroundColor: '#D4B476',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  submitText: { fontSize: 16, fontWeight: '700', color: '#0E1A17' },
  dim: { opacity: 0.45 },
});

import React, { useEffect, useState } from 'react';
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
import { BackButton } from '../../../components/BackButton';
import { TactilePressable } from '../../../components/TactilePressable';
import { useTheme } from '../../../theme/ThemeProvider';

type EasterEggGateProps = {
  busy: boolean;
  error: string;
  onSubmitCode: (code: string) => void;
  onBack: () => void;
};

/**
 * Consistent, understated passcode gate shown before revealing any Easter egg or chat.
 */
export function EasterEggGate({
  busy,
  error,
  onSubmitCode,
  onBack,
}: EasterEggGateProps) {
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const [code, setCode] = useState('');
  const shiftY = useSharedValue(0);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      const kbHeight = e.endCoordinates?.height ?? 280;
      const duration = Platform.OS === 'ios' && e.duration > 0 ? e.duration : 240;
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

  function submit() {
    const trimmed = code.trim();
    if (!trimmed || busy) return;
    Keyboard.dismiss();
    onSubmitCode(trimmed);
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.bgPaper }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={Keyboard.dismiss} />

      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <BackButton onPress={onBack} />
      </View>

      <View
        style={[styles.centerWrap, { paddingBottom: insets.bottom + 24 }]}
        pointerEvents="box-none"
      >
        <Animated.View
          style={[
            styles.card,
            { backgroundColor: theme.bgSurface, borderColor: theme.border },
            cardAnimStyle,
          ]}
        >
          <Text style={[styles.title, { color: theme.textPrimary }]}>彩蛋</Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>输入口令继续</Text>

          <TextInput
            accessibilityLabel="口令"
            value={code}
            onChangeText={setCode}
            placeholder="请输入口令"
            placeholderTextColor={theme.textMuted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            editable={!busy}
            onSubmitEditing={submit}
            style={[
              styles.input,
              {
                borderColor: theme.border,
                backgroundColor: theme.bgPaper,
                color: theme.textPrimary,
              },
            ]}
          />

          {!!error && <Text style={[styles.error, { color: theme.stateForgot }]}>{error}</Text>}

          <TactilePressable
            accessibilityRole="button"
            disabled={busy || !code.trim()}
            onPress={submit}
            style={[
              styles.submitBtn,
              { backgroundColor: theme.subjectChinese },
              (busy || !code.trim()) && styles.dim,
            ]}
          >
            {busy ? (
              <ActivityIndicator color="#FFFFFF" />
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
  root: { flex: 1 },
  topBar: { position: 'absolute', top: 0, left: 16, right: 16, zIndex: 10 },
  centerWrap: { flex: 1, justifyContent: 'center', paddingHorizontal: 24 },
  card: {
    borderWidth: 1,
    borderRadius: 22,
    padding: 24,
    gap: 14,
  },
  title: { fontSize: 22, fontWeight: '700', textAlign: 'center' },
  subtitle: { fontSize: 14, textAlign: 'center', marginBottom: 4 },
  input: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    fontSize: 16,
  },
  error: { fontSize: 13.5, textAlign: 'center' },
  submitBtn: {
    height: 48,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  submitText: { fontSize: 16, fontWeight: '700', color: '#FFFFFF' },
  dim: { opacity: 0.45 },
});

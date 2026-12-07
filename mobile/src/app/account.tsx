import { useRouter } from 'expo-router';
import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AccountSheetContent } from '../components/AccountSheetContent';
import { BackButton } from '../components/BackButton';
import { useTheme } from '../theme/ThemeProvider';

export default function Account() {
  const router = useRouter();
  const { theme } = useTheme();

  const goHome = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgPaper }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
          <View style={styles.topRow}>
            <BackButton onPress={goHome} />
          </View>
          <Text style={[styles.title, { color: theme.textPrimary }]}>账号</Text>
          <AccountSheetContent onDone={goHome} inSheet={false} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  page: { padding: 24, maxWidth: 680, width: '100%', alignSelf: 'center', gap: 16 },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
});

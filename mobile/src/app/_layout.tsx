import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AuthProvider } from '../auth/AuthProvider';
import AndroidUpdatePrompt from '../components/AndroidUpdatePrompt';
import { LearningProvider } from '../sync/LearningProvider';
import { ThemeProvider, useTheme } from '../theme/ThemeProvider';

function ThemedStack() {
  const { themeMode, theme } = useTheme();
  return (
    <>
      <StatusBar style={themeMode === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.bgPaper } }} />
      <AndroidUpdatePrompt />
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <AuthProvider>
          <LearningProvider>
            <ThemedStack />
          </LearningProvider>
        </AuthProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

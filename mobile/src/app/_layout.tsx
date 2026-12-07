import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider } from '../auth/AuthProvider';
import { LearningProvider } from '../sync/LearningProvider';
import { ThemeProvider, useTheme } from '../theme/ThemeProvider';

function ThemedStack() {
  const { themeMode, theme } = useTheme();
  return (
    <>
      <StatusBar style={themeMode === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.bgPaper } }} />
    </>
  );
}

export default function RootLayout() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <LearningProvider>
          <ThemedStack />
        </LearningProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

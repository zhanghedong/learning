import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider } from '../auth/AuthProvider';
import { LearningProvider } from '../sync/LearningProvider';

export default function RootLayout() {
  return (
    <AuthProvider>
      <LearningProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
      </LearningProvider>
    </AuthProvider>
  );
}

import * as Application from 'expo-application';
import { useEffect } from 'react';
import { Alert, AppState, Linking } from 'react-native';
import { checkAndroidUpdate, describeAndroidUpdate } from '../api/androidUpdate';

export default function AndroidUpdatePrompt() {
  useEffect(() => {
    const build = Number(Application.nativeBuildVersion);
    if (!Number.isSafeInteger(build) || build < 1) return;

    let pending: AbortController | null = null;
    let shownBuild = 0;
    async function check() {
      if (pending || AppState.currentState === 'background') return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const update = await checkAndroidUpdate(build, controller.signal);
        if (!update || pending !== controller || AppState.currentState !== 'active' || update.versionCode === shownBuild) return;
        shownBuild = update.versionCode;
        Alert.alert(`发现新版本 ${update.versionName}`, describeAndroidUpdate(update.notes), [
          { text: '稍后', style: 'cancel' },
          {
            text: '下载并安装',
            onPress: () => {
              void Linking.openURL(update.downloadUrl).catch(() => {
                shownBuild = 0;
                Alert.alert('无法打开下载链接', '请稍后在「我的 → 关于竹简」中重试。');
              });
            },
          },
        ], { cancelable: true });
      } catch {
        // Updates are optional, so offline starts and unavailable feeds stay quiet.
      } finally {
        clearTimeout(timeout);
        if (pending === controller) pending = null;
      }
    }

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    void check();
    return () => {
      subscription.remove();
      pending?.abort();
      pending = null;
    };
  }, []);

  return null;
}

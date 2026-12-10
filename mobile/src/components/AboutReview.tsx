import * as Application from 'expo-application';
import Constants from 'expo-constants';
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { checkAndroidUpdate, type AndroidRelease } from '../api/androidUpdate';
import { useTheme } from '../theme/ThemeProvider';
import { TactilePressable } from './TactilePressable';

export function AboutReview() {
  const { theme } = useTheme();
  const version = Application.nativeApplicationVersion ?? Constants.expoConfig?.version;
  const build = Application.nativeBuildVersion;
  const revision = Constants.expoConfig?.extra?.buildRevision;
  const check = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [release, setRelease] = useState<AndroidRelease | null>(null);
  const [status, setStatus] = useState('');

  useEffect(() => () => {
    const pending = check.current;
    check.current = null;
    pending?.abort();
  }, []);

  async function findUpdate() {
    if (check.current) return;
    const installedBuild = Number(build);
    if (!Number.isSafeInteger(installedBuild) || installedBuild < 1) {
      setStatus('无法读取当前构建号。');
      return;
    }
    const controller = new AbortController();
    check.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    setChecking(true);
    setRelease(null);
    setStatus('');
    try {
      const update = await checkAndroidUpdate(installedBuild, controller.signal);
      if (check.current !== controller) return;
      setRelease(update);
      if (!update) setStatus('当前已是最新版本。');
    } catch {
      if (check.current === controller) setStatus('暂时无法检查更新，请稍后重试。');
    } finally {
      clearTimeout(timeout);
      if (check.current === controller) {
        check.current = null;
        setChecking(false);
      }
    }
  }

  async function openDownload(url: string) {
    try {
      await Linking.openURL(url);
    } catch {
      setStatus('无法打开下载链接，请稍后重试。');
    }
  }

  return (
    <View style={styles.content}>
      <Text style={[styles.title, { color: theme.textPrimary }]}>竹简</Text>
      <Text style={{ color: theme.textSecondary }}>
        {version ? `版本 ${version}` : '版本未知'}
        {build ? ` · 构建 ${build}` : ''}
        {typeof revision === 'string' && revision ? ` · ${revision}` : ''}
      </Text>
      {Platform.OS === 'android' && (
        <>
          <TactilePressable
            accessibilityRole="button"
            disabled={checking}
            onPress={() => void findUpdate()}
            style={[styles.button, { backgroundColor: theme.bgSubtle }]}
          >
            <Text style={[styles.buttonText, { color: theme.textPrimary }]}>
              {checking ? '正在检查…' : '检查更新'}
            </Text>
          </TactilePressable>
          {release && (
            <>
              <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>
                {`新版本 ${release.versionName} · 构建 ${release.versionCode}`}
              </Text>
              {release.notes ? <Text style={{ color: theme.textSecondary }}>{release.notes}</Text> : null}
              <TactilePressable
                accessibilityRole="button"
                onPress={() => void openDownload(release.downloadUrl)}
                style={[styles.button, { backgroundColor: theme.subjectChineseBg }]}
              >
                <Text style={[styles.buttonText, { color: theme.subjectChinese }]}>下载并安装</Text>
              </TactilePressable>
              <Text style={{ color: theme.textSecondary }}>下载后打开 APK，按系统提示完成覆盖安装。</Text>
            </>
          )}
          {status ? <Text accessibilityLiveRegion="polite" style={{ color: theme.textSecondary }}>{status}</Text> : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: 12 },
  title: { fontSize: 22, fontWeight: '700' },
  button: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', padding: 10 },
  buttonText: { fontWeight: '700', fontSize: 16 },
});

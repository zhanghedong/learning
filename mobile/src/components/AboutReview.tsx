import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { checkAndroidUpdate, type AndroidRelease } from '../api/androidUpdate';
import { useAuth } from '../auth/AuthProvider';
import { fetchPortal } from '../features/privateChat/api/chatApi';
import { useTheme } from '../theme/ThemeProvider';
import { BottomSheetDrawer } from './BottomSheetDrawer';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';

const documents = {
  privacy: { title: '隐私政策', url: 'https://review.studynote.me/privacy.html' },
  support: { title: '联系与支持', url: 'https://review.studynote.me/support.html' },
} as const;
const documentKeys = ['privacy', 'support'] as const;
const supportEmailUrl = 'mailto:studynoteme1@gmail.com';
const deepSeekPrivacyUrl = 'https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-privacy-policy.html';
type DocumentKey = (typeof documentKeys)[number];

type AboutReviewDrawerProps = Pick<React.ComponentProps<typeof BottomSheetDrawer>,
  'visible' | 'isLandscapePad' | 'theme' | 'onClose'>;

export function AboutReviewDrawer({ visible, isLandscapePad, theme, onClose }: AboutReviewDrawerProps) {
  const [documentKey, setDocumentKey] = useState<DocumentKey | null>(null);
  const selected = documentKey ? documents[documentKey] : null;

  return (
    <BottomSheetDrawer
      visible={visible}
      isLandscapePad={isLandscapePad}
      theme={theme}
      title={selected?.title ?? '关于竹简'}
      heightRatio={selected ? 0.85 : undefined}
      scrollable={!selected}
      onClose={() => {
        setDocumentKey(null);
        onClose();
      }}
    >
      {visible && (selected ? (
        <>
          <TactilePressable
            accessibilityRole="button"
            onPress={() => setDocumentKey(null)}
            style={styles.back}
          >
            <Text style={{ color: theme.textSecondary }}>‹ 返回关于竹简</Text>
          </TactilePressable>
          <AboutDocument
            key={selected.url}
            url={selected.url}
            onSelectDocument={setDocumentKey}
          />
        </>
      ) : <AboutReview onSelectDocument={setDocumentKey} onCloseDrawer={onClose} />)}
    </BottomSheetDrawer>
  );
}

function AboutDocument({ url, onSelectDocument }: {
  url: string;
  onSelectDocument: (key: DocumentKey) => void;
}) {
  const { theme } = useTheme();
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <View style={styles.documentStatus}>
        <Text style={{ color: theme.textSecondary }}>页面暂时无法加载，请检查网络后重试。</Text>
        <TactilePressable
          accessibilityRole="button"
          onPress={() => setFailed(false)}
          style={[styles.button, { backgroundColor: theme.bgSubtle }]}
        >
          <Text style={[styles.buttonText, { color: theme.textPrimary }]}>重试</Text>
        </TactilePressable>
      </View>
    );
  }

  return (
    <WebView
      source={{ uri: url }}
      style={{ backgroundColor: theme.bgSurface }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={(request) => {
        if (request.url === url) return true;
        if (request.url === supportEmailUrl) {
          void Linking.openURL(supportEmailUrl).catch(() => {
            Alert.alert('无法打开邮件应用', '请发送邮件至 studynoteme1@gmail.com。');
          });
          return false;
        }
        if (request.url === deepSeekPrivacyUrl) {
          void Linking.openURL(deepSeekPrivacyUrl).catch(() => {
            Alert.alert('无法打开链接', '请稍后重试。');
          });
          return false;
        }
        const next = documentKeys.find((key) => documents[key].url === request.url);
        if (next) onSelectDocument(next);
        return false;
      }}
      javaScriptEnabled={url === documents.support.url}
      domStorageEnabled={false}
      incognito
      setSupportMultipleWindows={false}
      startInLoadingState
      renderLoading={() => (
        <View style={[StyleSheet.absoluteFill, styles.documentStatus, { backgroundColor: theme.bgSurface }]}>
          <ActivityIndicator accessibilityLabel="正在加载页面" color={theme.textSecondary} />
        </View>
      )}
      onError={() => setFailed(true)}
      onHttpError={() => setFailed(true)}
      onContentProcessDidTerminate={() => setFailed(true)}
      onRenderProcessGone={() => setFailed(true)}
    />
  );
}

function AboutReview({
  onSelectDocument,
  onCloseDrawer,
}: {
  onSelectDocument: (key: DocumentKey) => void;
  onCloseDrawer: () => void;
}) {
  const { theme } = useTheme();
  const auth = useAuth();
  const router = useRouter();
  const [portalEligible, setPortalEligible] = useState(false);

  useEffect(() => {
    const token = auth.session?.token;
    if (!auth.base || !token) {
      setPortalEligible(false);
      return;
    }
    const ctrl = new AbortController();
    void fetchPortal(auth.base, token, ctrl.signal)
      .then((res) => setPortalEligible(Boolean(res.eligible)))
      .catch(() => setPortalEligible(false));
    return () => ctrl.abort();
  }, [auth.base, auth.session?.token]);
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
      <View style={[styles.documentLinks, { borderTopColor: theme.border }]}>
        {documentKeys.map((key) => (
          <TactilePressable
            key={key}
            accessibilityRole="link"
            onPress={() => onSelectDocument(key)}
            style={styles.documentLink}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 16 }}>{documents[key].title}</Text>
            <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
          </TactilePressable>
        ))}
        {portalEligible && (
          <TactilePressable
            accessibilityRole="button"
            onPress={() => {
              onCloseDrawer();
              router.push('/private-chat' as never);
            }}
            style={styles.documentLink}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 16 }}>彩蛋</Text>
            <FlatIcon name="chevronRight" size={16} color={theme.textMuted} />
          </TactilePressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: 12 },
  title: { fontSize: 22, fontWeight: '700' },
  button: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', padding: 10 },
  buttonText: { fontWeight: '700', fontSize: 16 },
  documentLinks: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 },
  documentLink: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  back: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 22 },
  documentStatus: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 20 },
});

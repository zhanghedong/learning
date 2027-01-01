import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewNavigation, type WebViewProps } from 'react-native-webview';

const SafeWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.RefObject<WebView | null> }
>;
import { useAuth } from '../auth/AuthProvider';
import { FlatIcon } from '../components/FlatIcon';
import { TactilePressable } from '../components/TactilePressable';
import {
  AIJIANZI_GEOMETRY_TITLE,
  AIJIANZI_GEOMETRY_URL,
  canAccessAijianziGeometry,
} from '../domain/aijianziGeometry';
import { useTheme } from '../theme/ThemeProvider';

export default function AijianziGeometryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const auth = useAuth();
  const { theme } = useTheme();
  const webViewRef = useRef<WebView>(null);

  const allowed = canAccessAijianziGeometry(auth.session?.user);
  const [canGoBack, setCanGoBack] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (auth.ready && !allowed) {
      router.replace('/today' as never);
    }
  }, [auth.ready, allowed, router]);

  const handleClose = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/today' as never);
    }
  }, [router]);

  const handleBack = useCallback(() => {
    if (canGoBack && webViewRef.current) {
      webViewRef.current.goBack();
      return;
    }
    handleClose();
  }, [canGoBack, handleClose]);

  const handleReload = useCallback(() => {
    setLoadError(null);
    setLoading(true);
    if (loadError) {
      setReloadKey((k) => k + 1);
    } else {
      webViewRef.current?.reload();
    }
  }, [loadError]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack && webViewRef.current) {
        webViewRef.current.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack]);

  const handleNavStateChange = useCallback((state: WebViewNavigation) => {
    setCanGoBack(Boolean(state.canGoBack));
  }, []);

  if (!allowed) {
    return <View style={[styles.root, { backgroundColor: theme.bgPaper }]} />;
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.bgPaper }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + 6,
            backgroundColor: theme.bgSurface,
            borderBottomColor: theme.border,
          },
        ]}
      >
        <View style={styles.headerSide}>
          <TactilePressable
            accessibilityRole="button"
            accessibilityLabel={canGoBack ? '上一页' : '返回'}
            haptic="none"
            hitSlop={10}
            onPress={handleBack}
            style={styles.headerBtn}
          >
            <FlatIcon name="back" size={22} color={theme.textPrimary} strokeWidth={2.1} />
            <Text style={[styles.headerBtnText, { color: theme.textPrimary }]}>返回</Text>
          </TactilePressable>

          {canGoBack && (
            <TactilePressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              haptic="none"
              hitSlop={10}
              onPress={handleClose}
              style={styles.iconBtn}
            >
              <FlatIcon name="close" size={19} color={theme.textSecondary} strokeWidth={2} />
            </TactilePressable>
          )}
        </View>

        <Text
          numberOfLines={1}
          style={[styles.headerTitle, { color: theme.textPrimary }]}
        >
          {AIJIANZI_GEOMETRY_TITLE}
        </Text>

        <View style={[styles.headerSide, styles.headerSideRight]}>
          <TactilePressable
            accessibilityRole="button"
            accessibilityLabel="刷新页面"
            haptic="none"
            hitSlop={10}
            onPress={handleReload}
            style={styles.iconBtn}
          >
            <FlatIcon name="refresh" size={18} color={theme.textSecondary} strokeWidth={2} />
          </TactilePressable>
        </View>
      </View>

      <View style={[styles.webContainer, { paddingBottom: insets.bottom }]}>
        {loadError ? (
          <View style={styles.errorBox}>
            <Text style={[styles.errorTitle, { color: theme.textPrimary }]}>
              无法打开视频页面
            </Text>
            <Text style={[styles.errorDesc, { color: theme.textSecondary }]}>
              {loadError}
            </Text>
            <Text style={[styles.errorHint, { color: theme.textMuted }]}>
              请确认设备已连接家庭局域网，且视频服务正在运行。
            </Text>
            <TactilePressable
              haptic="light"
              onPress={handleReload}
              style={[styles.retryBtn, { backgroundColor: theme.subjectChinese }]}
            >
              <Text style={styles.retryBtnText}>重新加载</Text>
            </TactilePressable>
          </View>
        ) : (
          <SafeWebView
            key={reloadKey}
            ref={webViewRef}
            source={{ uri: AIJIANZI_GEOMETRY_URL }}
            style={styles.webView}
            originWhitelist={['http://*', 'https://*']}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            allowsFullscreenVideo
            mediaPlaybackRequiresUserAction={false}
            allowsAirPlayForMediaPlayback
            allowsPictureInPictureMediaPlayback
            mixedContentMode="compatibility"
            setSupportMultipleWindows={false}
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            startInLoadingState={false}
            onNavigationStateChange={handleNavStateChange}
            onLoadStart={() => {
              setLoading(true);
              setLoadError(null);
            }}
            onLoadEnd={() => setLoading(false)}
            onError={(event) => {
              setLoading(false);
              setLoadError(event.nativeEvent.description || '网络连接失败');
            }}
            onHttpError={(event) => {
              if (event.nativeEvent.statusCode >= 400) {
                setLoading(false);
                setLoadError(`服务返回状态码 ${event.nativeEvent.statusCode}`);
              }
            }}
          />
        )}

        {loading && !loadError && (
          <View style={styles.loadingOverlay} pointerEvents="none">
            <ActivityIndicator size="small" color={theme.subjectChinese} />
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSide: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 84,
    gap: 4,
  },
  headerSideRight: {
    justifyContent: 'flex-end',
  },
  headerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 6,
    paddingRight: 6,
  },
  headerBtnText: {
    fontSize: 16,
    fontWeight: '600',
  },
  iconBtn: {
    padding: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 16.5,
    fontWeight: '700',
  },
  webContainer: {
    flex: 1,
    position: 'relative',
  },
  webView: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 16,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  errorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 10,
  },
  errorTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  errorDesc: {
    fontSize: 14,
    textAlign: 'center',
  },
  errorHint: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 8,
  },
  retryBtn: {
    paddingHorizontal: 22,
    height: 42,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});

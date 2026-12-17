import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Download, Minus, Plus, X } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { clamp, useAnimatedStyle, useReducedMotion, useSharedValue } from 'react-native-reanimated';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { scheduleOnUI } from 'react-native-worklets';
import {
  boundImageOffset,
  isDownloadableImageUri,
  isSvgDataUri,
  parseSvgIntrinsicSize,
  pinchImageOffset,
} from './tutorImageZoom';

const MAX_ZOOM = 10;

function buildSvgPreviewHtml(uri: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: #FFFFFF;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    padding: 12px;
  }
</style>
</head>
<body>
  <img id="svg" alt="答疑示意图" />
  <script>
    (function() {
      var img = document.getElementById('svg');
      img.onload = function() {
        var w = img.naturalWidth || 400;
        var h = img.naturalHeight || 300;
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage('size:' + w + ':' + h);
        }
      };
      img.onerror = function() {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage('error');
        }
      };
      img.src = ${JSON.stringify(uri)};
    })();
  </script>
</body>
</html>`;
}

export function TutorImagePreview({ uri, onClose }: { uri: string; onClose: () => void }) {
  const isSvg = isSvgDataUri(uri);
  const canDownload = isDownloadableImageUri(uri);
  const svgSource = useMemo(() => (isSvg ? { html: buildSvgPreviewHtml(uri) } : null), [isSvg, uri]);
  const reduceMotion = useReducedMotion();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [imageSize, setImageSize] = useState(() =>
    (isSvg ? parseSvgIntrinsicSize(uri) ?? { width: 0, height: 0 } : { width: 0, height: 0 }),
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState('');
  const [downloading, setDownloading] = useState(false);
  const download = useRef<AbortController | null>(null);

  useEffect(() => () => {
    download.current?.abort();
  }, []);

  function closePreview() {
    download.current?.abort();
    onClose();
  }

  const fit = imageSize.width > 0 && imageSize.height > 0
    ? Math.min(viewport.width / imageSize.width, viewport.height / imageSize.height)
    : 0;
  const fittedWidth = imageSize.width * fit;
  const fittedHeight = imageSize.height * fit;

  const zoom = useSharedValue(1);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const pinchStart = useSharedValue({ zoom: 1, x: 0, y: 0, focalX: 0, focalY: 0 });
  const pinching = useSharedValue(false);

  const positionImage = useCallback((scale: number, x: number, y: number) => {
    'worklet';
    zoom.set(scale);
    offsetX.set(boundImageOffset(x, fittedWidth, viewport.width, scale));
    offsetY.set(boundImageOffset(y, fittedHeight, viewport.height, scale));
  }, [fittedWidth, fittedHeight, viewport.width, viewport.height, zoom, offsetX, offsetY]);

  useEffect(() => {
    scheduleOnUI(() => {
      'worklet';
      positionImage(zoom.get(), offsetX.get(), offsetY.get());
    });
  }, [positionImage, zoom, offsetX, offsetY]);

  const pinch = Gesture.Pinch()
    .enabled(fit > 0)
    .onStart(({ focalX, focalY }) => {
      pinching.set(true);
      pinchStart.set({ zoom: zoom.get(), x: offsetX.get(), y: offsetY.get(), focalX, focalY });
    })
    .onUpdate(({ scale, focalX, focalY }) => {
      const start = pinchStart.get();
      const nextZoom = clamp(start.zoom * scale, 1, MAX_ZOOM);
      const ratio = nextZoom / start.zoom;
      // Keep the same point on the image under the moving pinch center.
      positionImage(
        nextZoom,
        pinchImageOffset(start.x, viewport.width, start.focalX, focalX, ratio),
        pinchImageOffset(start.y, viewport.height, start.focalY, focalY, ratio),
      );
    })
    .onFinalize(() => pinching.set(false));

  const pan = Gesture.Pan()
    .enabled(fit > 0)
    .onChange(({ numberOfPointers, changeX, changeY }) => {
      if (pinching.get() || numberOfPointers !== 1 || zoom.get() <= 1) return;
      positionImage(zoom.get(), offsetX.get() + changeX, offsetY.get() + changeY);
    });

  const transforms = useAnimatedStyle(() => ({
    transform: [{ translateX: offsetX.get() }, { translateY: offsetY.get() }, { scale: zoom.get() }],
  }));

  function changeZoom(factor: number) {
    scheduleOnUI(() => {
      'worklet';
      const current = zoom.get();
      const next = clamp(current * factor, 1, MAX_ZOOM);
      positionImage(next, offsetX.get() * next / current, offsetY.get() * next / current);
    });
  }

  const handleSvgMessage = useCallback((event: WebViewMessageEvent) => {
    const data = event.nativeEvent.data;
    if (data === 'error') {
      setLoadFailed(true);
      return;
    }
    if (!data.startsWith('size:')) return;
    const [, rawW, rawH] = data.split(':');
    const width = Number(rawW);
    const height = Number(rawH);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      setImageSize((prev) => (prev.width > 0 && prev.height > 0 ? prev : { width, height }));
    }
  }, []);

  async function downloadImage() {
    if (download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloading(true);
    setDownloadStatus('');
    let temporaryDirectory: Directory | undefined;
    try {
      // Chat messages contain remote attachment URLs, never paths into local storage.
      if (!isDownloadableImageUri(uri)) throw new Error('Unsupported chat image URL');
      temporaryDirectory = new Directory(Paths.cache, `tutor-image-${Date.now()}`);
      temporaryDirectory.create();
      // The native downloader uses response headers and the URL to name a file in a directory.
      const file = await File.downloadFileAsync(uri, temporaryDirectory, { signal: controller.signal });
      if (controller.signal.aborted) return;

      if (Platform.OS === 'android') {
        const folder = await Directory.pickDirectoryAsync();
        if (controller.signal.aborted) return;
        file.rename(`答疑图片-${Date.now()}${file.extension}`);
        await file.copy(folder);
        if (!controller.signal.aborted) setDownloadStatus('图片已保存');
      } else {
        await Sharing.shareAsync(file.uri, { dialogTitle: '保存图片' });
      }
    } catch (error) {
      const cancelled = typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'ERR_PICKER_CANCELLED';
      if (!controller.signal.aborted && !cancelled) setDownloadStatus('下载失败，请重试');
    } finally {
      try {
        if (temporaryDirectory?.exists) temporaryDirectory.delete();
      } catch {
        // Cache cleanup must not change the result of saving the image.
      }
      download.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }

  return (
    <Modal
      animationType={reduceMotion ? 'none' : 'fade'}
      onRequestClose={closePreview}
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
    >
      <GestureHandlerRootView style={styles.root}>
        <SafeAreaProvider>
          <SafeAreaView style={styles.root} accessibilityViewIsModal>
            <View style={styles.header}>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭图片预览" onPress={closePreview} style={styles.iconButton}>
                <X size={24} color="#FFFFFF" />
              </Pressable>
            </View>
            <GestureDetector gesture={Gesture.Simultaneous(pinch, pan)}>
              <View
                style={styles.viewport}
                onLayout={({ nativeEvent: { layout: { width, height } } }) => setViewport({ width, height })}
              >
                <Animated.View style={[{ width: fit ? fittedWidth : viewport.width, height: fit ? fittedHeight : viewport.height }, transforms]}>
                  {svgSource ? (
                    <View
                      pointerEvents="none"
                      accessible={fit > 0}
                      accessibilityLabel="答疑示意图"
                      style={[styles.image, styles.svgCard]}
                    >
                      <WebView
                        originWhitelist={['*']}
                        source={svgSource}
                        onMessage={handleSvgMessage}
                        onError={() => setLoadFailed(true)}
                        scrollEnabled={false}
                        bounces={false}
                        overScrollMode="never"
                        scalesPageToFit={false}
                        showsVerticalScrollIndicator={false}
                        showsHorizontalScrollIndicator={false}
                        javaScriptEnabled
                        style={styles.svgWebView}
                      />
                    </View>
                  ) : (
                    <Image
                      source={{ uri }}
                      resizeMode="contain"
                      style={styles.image}
                      accessible={fit > 0}
                      accessibilityLabel="聊天图片"
                      onLoad={({ nativeEvent: { source: { width, height } } }) => setImageSize({ width, height })}
                      onError={() => setLoadFailed(true)}
                    />
                  )}
                </Animated.View>
                {fit === 0 ? (
                  <View style={styles.loading}>
                    {loadFailed ? <Text style={styles.label}>图片加载失败</Text> : <ActivityIndicator color="#FFFFFF" accessibilityLabel="正在加载图片" />}
                  </View>
                ) : null}
              </View>
            </GestureDetector>
            <View style={styles.footer}>
              <View style={styles.controls}>
                <Pressable accessibilityRole="button" accessibilityLabel="缩小图片" disabled={!fit} onPress={() => changeZoom(1 / 1.5)} style={styles.iconButton}>
                  <Minus size={22} color={fit ? '#FFFFFF' : '#909096'} />
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="放大图片" disabled={!fit} onPress={() => changeZoom(1.5)} style={styles.iconButton}>
                  <Plus size={22} color={fit ? '#FFFFFF' : '#909096'} />
                </Pressable>
                {canDownload ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="下载图片"
                    accessibilityHint={Platform.OS === 'android' ? '选择保存文件夹' : '打开系统保存菜单'}
                    accessibilityState={{ busy: downloading, disabled: downloading }}
                    disabled={downloading}
                    onPress={() => void downloadImage()}
                    style={styles.iconButton}
                  >
                    {downloading ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Download size={20} color="#FFFFFF" />}
                  </Pressable>
                ) : null}
              </View>
              <Text accessibilityLiveRegion="polite" style={styles.status}>{downloadStatus}</Text>
            </View>
          </SafeAreaView>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#101014' },
  header: { alignItems: 'flex-end', paddingHorizontal: 16, paddingVertical: 8 },
  viewport: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  image: { width: '100%', height: '100%' },
  svgCard: { backgroundColor: '#FFFFFF', borderRadius: 12, overflow: 'hidden' },
  svgWebView: { flex: 1, backgroundColor: '#FFFFFF' },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  footer: { alignItems: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, gap: 4 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  iconButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: '#29292F' },
  label: { color: '#FFFFFF', fontWeight: '600', fontSize: 15 },
  status: { minHeight: 18, color: '#DBDBE2', fontSize: 13, textAlign: 'center' },
});

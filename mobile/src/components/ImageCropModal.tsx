import * as Haptics from 'expo-haptics';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

export interface CropSourceImage {
  uri: string;
  width?: number;
  height?: number;
}

interface ImageCropModalProps {
  image: CropSourceImage | null;
  accentColor: string;
  onCancel: () => void;
  onConfirm: (uri: string) => void;
}

// Drag modes encoded as numbers for worklet performance.
const MODE_NONE = 0;
const MODE_MOVE = 1;
const MODE_TL = 2;
const MODE_TR = 3;
const MODE_BL = 4;
const MODE_BR = 5;
const MODE_T = 6;
const MODE_B = 7;
const MODE_L = 8;
const MODE_R = 9;
const MODE_DRAW = 10;

const STAGE_PAD = 22;
const HIT_RADIUS = 34;

export function ImageCropModal({
  image,
  accentColor,
  onCancel,
  onConfirm,
}: ImageCropModalProps) {
  const insets = useSafeAreaInsets();
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [sizeUnavailable, setSizeUnavailable] = useState(false);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [isCropped, setIsCropped] = useState(false);
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    setNaturalSize(null);
    setSizeUnavailable(false);
    if (!image) {
      setIsCropped(false);
      setProcessing(false);
      return;
    }
    if (image.width && image.height && image.width > 0 && image.height > 0) {
      setNaturalSize({ w: image.width, h: image.height });
      return;
    }
    let alive = true;
    Image.getSize(
      image.uri,
      (w, h) => {
        if (!alive) return;
        if (w > 0 && h > 0) setNaturalSize({ w, h });
        else setSizeUnavailable(true);
      },
      () => {
        if (alive) setSizeUnavailable(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [image]);

  const fitted = useMemo(() => {
    if (!naturalSize || stageSize.w <= STAGE_PAD * 2 || stageSize.h <= STAGE_PAD * 2) {
      return { w: 0, h: 0 };
    }
    const maxW = stageSize.w - STAGE_PAD * 2;
    const maxH = stageSize.h - STAGE_PAD * 2;
    const scale = Math.min(maxW / naturalSize.w, maxH / naturalSize.h);
    return {
      w: Math.max(1, Math.round(naturalSize.w * scale)),
      h: Math.max(1, Math.round(naturalSize.h * scale)),
    };
  }, [naturalSize, stageSize]);

  const fitW = fitted.w;
  const fitH = fitted.h;

  const cropX = useSharedValue(0);
  const cropY = useSharedValue(0);
  const cropW = useSharedValue(0);
  const cropH = useSharedValue(0);

  const dragMode = useSharedValue(MODE_NONE);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const startW = useSharedValue(0);
  const startH = useSharedValue(0);
  const anchorX = useSharedValue(0);
  const anchorY = useSharedValue(0);

  // Default to full image selection whenever image or fitted size changes.
  useEffect(() => {
    if (fitW > 0 && fitH > 0) {
      cropX.set(0);
      cropY.set(0);
      cropW.set(fitW);
      cropH.set(fitH);
      setIsCropped(false);
    }
  }, [image?.uri, fitW, fitH, cropX, cropY, cropW, cropH]);

  useAnimatedReaction(
    () => {
      if (fitW <= 0 || fitH <= 0) return false;
      return (
        cropX.get() > 2 ||
        cropY.get() > 2 ||
        cropW.get() < fitW - 2 ||
        cropH.get() < fitH - 2
      );
    },
    (cropped, prev) => {
      if (cropped !== prev) {
        scheduleOnRN(setIsCropped, cropped);
      }
    },
    [fitW, fitH],
  );

  const handleReset = useCallback(() => {
    if (fitW <= 0 || fitH <= 0) return;
    void Haptics.selectionAsync().catch(() => {});
    const cfg = { duration: 180, reduceMotion: ReduceMotion.System };
    cropX.set(withTiming(0, cfg));
    cropY.set(withTiming(0, cfg));
    cropW.set(withTiming(fitW, cfg));
    cropH.set(withTiming(fitH, cfg));
  }, [fitW, fitH, cropX, cropY, cropW, cropH]);

  const triggerTouchHaptic = useCallback(() => {
    void Haptics.selectionAsync().catch(() => {});
  }, []);

  const panGesture = useMemo(() => {
    const minSize = Math.max(44, Math.min(64, fitW * 0.2, fitH * 0.2));
    return Gesture.Pan()
      .enabled(fitW > 0 && fitH > 0 && !processing)
      .minDistance(2)
      .onBegin((e) => {
        // Coordinates are relative to the padded hit wrapper around the image.
        const tx = e.x - STAGE_PAD;
        const ty = e.y - STAGE_PAD;
        const x = cropX.get();
        const y = cropY.get();
        const w = cropW.get();
        const h = cropH.get();
        const r = x + w;
        const b = y + h;

        startX.set(x);
        startY.set(y);
        startW.set(w);
        startH.set(h);

        let mode = MODE_NONE;
        const nearL = Math.abs(tx - x) <= HIT_RADIUS;
        const nearR = Math.abs(tx - r) <= HIT_RADIUS;
        const nearT = Math.abs(ty - y) <= HIT_RADIUS;
        const nearB = Math.abs(ty - b) <= HIT_RADIUS;

        if (nearL && nearT) {
          mode = MODE_TL;
        } else if (nearR && nearT) {
          mode = MODE_TR;
        } else if (nearL && nearB) {
          mode = MODE_BL;
        } else if (nearR && nearB) {
          mode = MODE_BR;
        } else if (nearT && tx >= x - HIT_RADIUS && tx <= r + HIT_RADIUS) {
          mode = MODE_T;
        } else if (nearB && tx >= x - HIT_RADIUS && tx <= r + HIT_RADIUS) {
          mode = MODE_B;
        } else if (nearL && ty >= y - HIT_RADIUS && ty <= b + HIT_RADIUS) {
          mode = MODE_L;
        } else if (nearR && ty >= y - HIT_RADIUS && ty <= b + HIT_RADIUS) {
          mode = MODE_R;
        } else if (tx >= x && tx <= r && ty >= y && ty <= b) {
          mode = MODE_MOVE;
        } else if (tx >= 0 && tx <= fitW && ty >= 0 && ty <= fitH) {
          mode = MODE_DRAW;
          anchorX.set(Math.max(0, Math.min(fitW, tx)));
          anchorY.set(Math.max(0, Math.min(fitH, ty)));
        }

        dragMode.set(mode);
        if (mode !== MODE_NONE) {
          scheduleOnRN(triggerTouchHaptic);
        }
      })
      .onUpdate((e) => {
        const mode = dragMode.get();
        if (mode === MODE_NONE) return;

        const sx = startX.get();
        const sy = startY.get();
        const sw = startW.get();
        const sh = startH.get();
        const sr = sx + sw;
        const sb = sy + sh;
        const dx = e.translationX;
        const dy = e.translationY;

        if (mode === MODE_MOVE) {
          const nx = Math.max(0, Math.min(fitW - sw, sx + dx));
          const ny = Math.max(0, Math.min(fitH - sh, sy + dy));
          cropX.set(nx);
          cropY.set(ny);
          return;
        }

        if (mode === MODE_DRAW) {
          const ax = anchorX.get();
          const ay = anchorY.get();
          const cx = Math.max(0, Math.min(fitW, e.x - STAGE_PAD));
          const cy = Math.max(0, Math.min(fitH, e.y - STAGE_PAD));
          const x1 = Math.min(ax, cx);
          const y1 = Math.min(ay, cy);
          const x2 = Math.max(ax, cx);
          const y2 = Math.max(ay, cy);
          const w = Math.max(minSize, x2 - x1);
          const h = Math.max(minSize, y2 - y1);
          const clampedX = Math.min(x1, fitW - w);
          const clampedY = Math.min(y1, fitH - h);
          cropX.set(Math.max(0, clampedX));
          cropY.set(Math.max(0, clampedY));
          cropW.set(Math.min(fitW, w));
          cropH.set(Math.min(fitH, h));
          return;
        }

        let nx = sx;
        let ny = sy;
        let nr = sr;
        let nb = sb;

        if (mode === MODE_TL || mode === MODE_BL || mode === MODE_L) {
          nx = Math.max(0, Math.min(sr - minSize, sx + dx));
        }
        if (mode === MODE_TR || mode === MODE_BR || mode === MODE_R) {
          nr = Math.min(fitW, Math.max(sx + minSize, sr + dx));
        }
        if (mode === MODE_TL || mode === MODE_TR || mode === MODE_T) {
          ny = Math.max(0, Math.min(sb - minSize, sy + dy));
        }
        if (mode === MODE_BL || mode === MODE_BR || mode === MODE_B) {
          nb = Math.min(fitH, Math.max(sy + minSize, sb + dy));
        }

        cropX.set(nx);
        cropY.set(ny);
        cropW.set(nr - nx);
        cropH.set(nb - ny);
      })
      .onFinalize(() => {
        dragMode.set(MODE_NONE);
      });
  }, [
    fitW,
    fitH,
    processing,
    cropX,
    cropY,
    cropW,
    cropH,
    dragMode,
    startX,
    startY,
    startW,
    startH,
    anchorX,
    anchorY,
    triggerTouchHaptic,
  ]);

  const topMaskStyle = useAnimatedStyle(() => ({
    height: Math.max(0, cropY.get()),
  }));

  const bottomMaskStyle = useAnimatedStyle(() => ({
    top: cropY.get() + cropH.get(),
    height: Math.max(0, fitH - (cropY.get() + cropH.get())),
  }));

  const leftMaskStyle = useAnimatedStyle(() => ({
    top: cropY.get(),
    height: Math.max(0, cropH.get()),
    width: Math.max(0, cropX.get()),
  }));

  const rightMaskStyle = useAnimatedStyle(() => ({
    top: cropY.get(),
    left: cropX.get() + cropW.get(),
    height: Math.max(0, cropH.get()),
    width: Math.max(0, fitW - (cropX.get() + cropW.get())),
  }));

  const cropBoxStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: cropX.get() }, { translateY: cropY.get() }],
    width: cropW.get(),
    height: cropH.get(),
  }));

  const handleConfirm = useCallback(async () => {
    if (!image || processing) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

    if (!naturalSize || fitW <= 0 || fitH <= 0) {
      onConfirm(image.uri);
      return;
    }

    const x = cropX.get();
    const y = cropY.get();
    const w = cropW.get();
    const h = cropH.get();

    // If selection is virtually the full image, skip re-encoding and upload directly.
    if (x <= 1 && y <= 1 && w >= fitW - 2 && h >= fitH - 2) {
      onConfirm(image.uri);
      return;
    }

    setProcessing(true);
    try {
      const scaleX = naturalSize.w / fitW;
      const scaleY = naturalSize.h / fitH;
      const originX = Math.max(0, Math.min(naturalSize.w - 2, Math.round(x * scaleX)));
      const originY = Math.max(0, Math.min(naturalSize.h - 2, Math.round(y * scaleY)));
      const width = Math.max(2, Math.min(naturalSize.w - originX, Math.round(w * scaleX)));
      const height = Math.max(2, Math.min(naturalSize.h - originY, Math.round(h * scaleY)));

      const ctx = ImageManipulator.manipulate(image.uri);
      ctx.crop({ originX, originY, width, height });
      const rendered = await ctx.renderAsync();
      const saved = await rendered.saveAsync({
        compress: 0.78,
        format: SaveFormat.JPEG,
      });
      onConfirm(saved.uri);
    } catch (e) {
      Alert.alert('裁剪失败', e instanceof Error ? e.message : '请重试或还原全图');
    } finally {
      setProcessing(false);
    }
  }, [image, processing, naturalSize, fitW, fitH, cropX, cropY, cropW, cropH, onConfirm]);

  return (
    <Modal
      visible={Boolean(image)}
      animationType="fade"
      presentationStyle="fullScreen"
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
      statusBarTranslucent
      onRequestClose={() => {
        if (!processing) onCancel();
      }}
    >
      <GestureHandlerRootView style={styles.root}>
        {/* Top Hint Bar */}
        <View style={[styles.topBar, { paddingTop: Math.max(16, insets.top + 8) }]}>
          <Text style={styles.topTitle}>框选题目区域</Text>
          <Text style={styles.topSub}>
            {sizeUnavailable ? '无法读取图片尺寸，可以上传原图' : '拖动边角快速裁剪单道题，默认全图'}
          </Text>
        </View>

        {/* Interactive Image + Crop Stage */}
        <View
          style={styles.stage}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (width > 0 && height > 0) {
              setStageSize({ w: width, h: height });
            }
          }}
        >
          {image && fitW > 0 && fitH > 0 ? (
            <GestureDetector gesture={panGesture}>
              <View
                style={{
                  width: fitW + STAGE_PAD * 2,
                  height: fitH + STAGE_PAD * 2,
                  padding: STAGE_PAD,
                }}
              >
                <View style={{ width: fitW, height: fitH, position: 'relative' }}>
                  <Image
                    source={{ uri: image.uri }}
                    style={{ width: fitW, height: fitH }}
                    resizeMode="cover"
                  />

                  {/* 4-sided Translucent Scrim outside Crop Box */}
                  <Animated.View pointerEvents="none" style={[styles.mask, styles.maskTop, topMaskStyle]} />
                  <Animated.View pointerEvents="none" style={[styles.mask, styles.maskBottom, bottomMaskStyle]} />
                  <Animated.View pointerEvents="none" style={[styles.mask, styles.maskLeft, leftMaskStyle]} />
                  <Animated.View pointerEvents="none" style={[styles.mask, styles.maskRight, rightMaskStyle]} />

                  {/* Crop Selection Frame */}
                  <Animated.View pointerEvents="none" style={[styles.cropBox, cropBoxStyle]}>
                    {/* Rule-of-thirds subtle guides */}
                    <View style={[styles.gridLineH, { top: '33.33%' }]} />
                    <View style={[styles.gridLineH, { top: '66.66%' }]} />
                    <View style={[styles.gridLineV, { left: '33.33%' }]} />
                    <View style={[styles.gridLineV, { left: '66.66%' }]} />

                    {/* 4 Corner Brackets */}
                    <View style={[styles.corner, styles.cornerTL]} />
                    <View style={[styles.corner, styles.cornerTR]} />
                    <View style={[styles.corner, styles.cornerBL]} />
                    <View style={[styles.corner, styles.cornerBR]} />

                    {/* 4 Mid-Edge Bars */}
                    <View style={styles.edgeBarTop} />
                    <View style={styles.edgeBarBottom} />
                    <View style={styles.edgeBarLeft} />
                    <View style={styles.edgeBarRight} />
                  </Animated.View>
                </View>
              </View>
            </GestureDetector>
          ) : image && sizeUnavailable ? (
            <Image source={{ uri: image.uri }} resizeMode="contain" style={StyleSheet.absoluteFill} />
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" />
          )}
        </View>

        {/* Bottom Action Bar */}
        <View style={[styles.bottomBar, { paddingBottom: Math.max(18, insets.bottom + 10) }]}>
          <Pressable
            disabled={processing}
            onPress={onCancel}
            style={({ pressed }) => [styles.actionGhost, pressed && { opacity: 0.65 }]}
            hitSlop={8}
          >
            <Text style={styles.cancelText}>取消</Text>
          </Pressable>

          <Pressable
            disabled={processing || !isCropped}
            onPress={handleReset}
            style={({ pressed }) => [
              styles.actionGhost,
              !isCropped && { opacity: 0.35 },
              pressed && isCropped && { opacity: 0.65 },
            ]}
            hitSlop={8}
          >
            <Text style={styles.resetText}>还原全图</Text>
          </Pressable>

          <Pressable
            disabled={processing || (!sizeUnavailable && fitW <= 0)}
            onPress={() => void handleConfirm()}
            style={({ pressed }) => [
              styles.confirmBtn,
              { backgroundColor: accentColor, opacity: processing ? 0.7 : pressed ? 0.85 : 1 },
            ]}
          >
            {processing ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.confirmText}>确认上传</Text>
            )}
          </Pressable>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const CORNER_LEN = 22;
const CORNER_THICK = 3.5;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B0C0E',
  },
  topBar: {
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 8,
    gap: 3,
  },
  topTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  topSub: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 12.5,
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mask: {
    position: 'absolute',
    backgroundColor: 'rgba(0,0,0,0.58)',
  },
  maskTop: {
    top: 0,
    left: 0,
    right: 0,
  },
  maskBottom: {
    left: 0,
    right: 0,
  },
  maskLeft: {
    left: 0,
  },
  maskRight: {},
  cropBox: {
    position: 'absolute',
    top: 0,
    left: 0,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.92)',
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  corner: {
    position: 'absolute',
    width: CORNER_LEN,
    height: CORNER_LEN,
    borderColor: '#FFFFFF',
  },
  cornerTL: {
    top: -2,
    left: -2,
    borderTopWidth: CORNER_THICK,
    borderLeftWidth: CORNER_THICK,
    borderTopLeftRadius: 3,
  },
  cornerTR: {
    top: -2,
    right: -2,
    borderTopWidth: CORNER_THICK,
    borderRightWidth: CORNER_THICK,
    borderTopRightRadius: 3,
  },
  cornerBL: {
    bottom: -2,
    left: -2,
    borderBottomWidth: CORNER_THICK,
    borderLeftWidth: CORNER_THICK,
    borderBottomLeftRadius: 3,
  },
  cornerBR: {
    bottom: -2,
    right: -2,
    borderBottomWidth: CORNER_THICK,
    borderRightWidth: CORNER_THICK,
    borderBottomRightRadius: 3,
  },
  edgeBarTop: {
    position: 'absolute',
    top: -2,
    left: '50%',
    marginLeft: -12,
    width: 24,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  edgeBarBottom: {
    position: 'absolute',
    bottom: -2,
    left: '50%',
    marginLeft: -12,
    width: 24,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  edgeBarLeft: {
    position: 'absolute',
    left: -2,
    top: '50%',
    marginTop: -12,
    width: 3.5,
    height: 24,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  edgeBarRight: {
    position: 'absolute',
    right: -2,
    top: '50%',
    marginTop: -12,
    width: 3.5,
    height: 24,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.12)',
    backgroundColor: 'rgba(11,12,14,0.96)',
  },
  actionGhost: {
    paddingVertical: 10,
    paddingHorizontal: 8,
    minWidth: 68,
    alignItems: 'center',
  },
  cancelText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 15.5,
    fontWeight: '500',
  },
  resetText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '500',
  },
  confirmBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 999,
    minWidth: 96,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
});

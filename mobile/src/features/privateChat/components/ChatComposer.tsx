import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { Film, Mic, Video } from 'lucide-react-native';
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { FlatIcon } from '../../../components/FlatIcon';
import { TactilePressable } from '../../../components/TactilePressable';
import { useTheme } from '../../../theme/ThemeProvider';

type ChatComposerProps = {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  canSendText: boolean;
  canSendMedia: boolean;
  uploadingMedia: boolean;
  uploadProgress: number | null;
  recording: boolean;
  recordMs: number;
  bottomInset: number;
  onSendText: () => void;
  onPickImage: () => void;
  onTakePhoto: () => void;
  onPickVideo: () => void;
  onRecordVideo: () => void;
  onStartVoice: () => Promise<boolean>;
  onStopVoiceAndSend: () => Promise<void>;
  onCancelVoice: () => Promise<void>;
};

/**
 * Matches AiTutorTab's frosted-glass floating pill/card composer aesthetic.
 * - Left `+` opens a compact frosted popover for Images & Videos.
 * - Right side shows Send when text is non-empty, or a Hold-to-Talk Mic button when empty
 *   (press & hold to record, release to send, slide up > 60px to cancel).
 */
export function ChatComposer({
  value,
  onChangeText,
  placeholder,
  canSendText,
  canSendMedia,
  uploadingMedia,
  uploadProgress,
  recording,
  recordMs,
  bottomInset,
  onSendText,
  onPickImage,
  onTakePhoto,
  onPickVideo,
  onRecordVideo,
  onStartVoice,
  onStopVoiceAndSend,
  onCancelVoice,
}: ChatComposerProps) {
  const { theme, themeMode } = useTheme();
  const isDark = themeMode === 'dark';

  const [focused, setFocused] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [cancelHint, setCancelHint] = useState(false);

  const pressStartY = useRef(0);
  const cancelRef = useRef(false);
  const holdingRef = useRef(false);

  const hasText = value.trim().length > 0;
  const expanded = focused || hasText;

  async function handleVoicePressIn(e: GestureResponderEvent) {
    if (!canSendMedia || uploadingMedia) return;
    setPlusOpen(false);
    pressStartY.current = e.nativeEvent.pageY;
    cancelRef.current = false;
    setCancelHint(false);
    holdingRef.current = true;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const ok = await onStartVoice();
    if (!ok) {
      holdingRef.current = false;
      Alert.alert('需要麦克风权限', '请在系统设置中允许竹简使用麦克风录制语音。');
    } else if (!holdingRef.current) {
      // Finger lifted before recorder finished preparing
      await onCancelVoice();
    }
  }

  function handleVoiceMove(e: GestureResponderEvent) {
    if (!holdingRef.current) return;
    const dy = pressStartY.current - e.nativeEvent.pageY;
    const shouldCancel = dy > 60;
    if (shouldCancel !== cancelRef.current) {
      cancelRef.current = shouldCancel;
      setCancelHint(shouldCancel);
      void Haptics.selectionAsync().catch(() => {});
    }
  }

  async function handleVoiceRelease() {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    const shouldCancel = cancelRef.current;
    cancelRef.current = false;
    setCancelHint(false);
    if (shouldCancel) {
      await onCancelVoice();
    } else {
      await onStopVoiceAndSend();
    }
  }

  return (
    <View style={[styles.outer, { paddingBottom: Math.max(bottomInset, 10) }]}>
      {/* Floating recording status pill */}
      {recording && (
        <View
          style={[
            styles.recordingBanner,
            {
              backgroundColor: cancelHint ? theme.stateForgot : theme.bgSurface,
              borderColor: cancelHint ? theme.stateForgot : theme.borderStrong,
            },
          ]}
        >
          <View
            style={[
              styles.recDot,
              { backgroundColor: cancelHint ? '#FFFFFF' : theme.stateForgot },
            ]}
          />
          <Text
            style={{
              color: cancelHint ? '#FFFFFF' : theme.textPrimary,
              fontSize: 13.5,
              fontWeight: '600',
            }}
          >
            {cancelHint
              ? '松开手指，取消发送'
              : `正在录音 ${Math.max(1, Math.round(recordMs / 1000))}″ · 松开发送，上滑取消`}
          </Text>
        </View>
      )}

      {/* Floating upload indicator */}
      {uploadingMedia && !recording && (
        <View
          style={[
            styles.recordingBanner,
            { backgroundColor: theme.bgSurface, borderColor: theme.border },
          ]}
        >
          <ActivityIndicator size="small" color={theme.subjectChinese} />
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
            {uploadProgress !== null && uploadProgress > 0
              ? `加密上传中 ${uploadProgress}%…`
              : '正在处理媒体…'}
          </Text>
        </View>
      )}

      {/* Floating `+` media popover (matches AiTutorTab popover) */}
      {plusOpen && (
        <View
          style={[
            styles.popover,
            {
              backgroundColor:
                Platform.OS === 'ios'
                  ? isDark
                    ? 'rgba(30, 32, 31, 0.90)'
                    : 'rgba(255, 255, 255, 0.94)'
                  : theme.bgSurface,
              borderColor: theme.borderStrong,
            },
          ]}
        >
          {Platform.OS === 'ios' && (
            <BlurView
              pointerEvents="none"
              intensity={50}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
            />
          )}
          <Pressable
            disabled={!canSendMedia || uploadingMedia}
            onPress={() => {
              setPlusOpen(false);
              onTakePhoto();
            }}
            style={({ pressed }) => [
              styles.popoverItem,
              pressed && { backgroundColor: theme.bgSubtle },
              (!canSendMedia || uploadingMedia) && { opacity: 0.45 },
            ]}
          >
            <FlatIcon name="camera" size={18} color={theme.textPrimary} />
            <Text style={[styles.popoverText, { color: theme.textPrimary }]}>拍照</Text>
          </Pressable>
          <View style={[styles.popoverDivider, { backgroundColor: theme.border }]} />
          <Pressable
            disabled={!canSendMedia || uploadingMedia}
            onPress={() => {
              setPlusOpen(false);
              onRecordVideo();
            }}
            style={({ pressed }) => [
              styles.popoverItem,
              pressed && { backgroundColor: theme.bgSubtle },
              (!canSendMedia || uploadingMedia) && { opacity: 0.45 },
            ]}
          >
            <Video size={18} color={theme.textPrimary} />
            <Text style={[styles.popoverText, { color: theme.textPrimary }]}>拍视频</Text>
          </Pressable>
          <View style={[styles.popoverDivider, { backgroundColor: theme.border }]} />
          <Pressable
            disabled={!canSendMedia || uploadingMedia}
            onPress={() => {
              setPlusOpen(false);
              onPickImage();
            }}
            style={({ pressed }) => [
              styles.popoverItem,
              pressed && { backgroundColor: theme.bgSubtle },
              (!canSendMedia || uploadingMedia) && { opacity: 0.45 },
            ]}
          >
            <FlatIcon name="image" size={18} color={theme.textPrimary} />
            <Text style={[styles.popoverText, { color: theme.textPrimary }]}>相册图片</Text>
          </Pressable>
          <View style={[styles.popoverDivider, { backgroundColor: theme.border }]} />
          <Pressable
            disabled={!canSendMedia || uploadingMedia}
            onPress={() => {
              setPlusOpen(false);
              onPickVideo();
            }}
            style={({ pressed }) => [
              styles.popoverItem,
              pressed && { backgroundColor: theme.bgSubtle },
              (!canSendMedia || uploadingMedia) && { opacity: 0.45 },
            ]}
          >
            <Film size={18} color={theme.textPrimary} />
            <Text style={[styles.popoverText, { color: theme.textPrimary }]}>相册视频</Text>
          </Pressable>
        </View>
      )}

      {/* Frosted-glass pill / expanded card (matches AiTutorTab) */}
      <View style={expanded ? styles.cardShadow : styles.pillShadow}>
        <View
          style={[
            expanded ? styles.composerCard : styles.composerPill,
            {
              backgroundColor:
                Platform.OS === 'ios'
                  ? isDark
                    ? 'rgba(30, 32, 31, 0.72)'
                    : 'rgba(255, 255, 255, 0.78)'
                  : theme.bgSurface,
              borderColor: theme.borderStrong,
            },
          ]}
        >
          {Platform.OS === 'ios' && (
            <BlurView
              pointerEvents="none"
              intensity={46}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
            />
          )}

          <View style={expanded ? styles.inputRowExpanded : styles.inputRowCompact}>
            {!expanded && (
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setPlusOpen((v) => !v);
                }}
                style={styles.plusBtn}
                hitSlop={8}
                disabled={uploadingMedia}
              >
                <FlatIcon
                  name="plus"
                  size={21}
                  color={uploadingMedia ? theme.textMuted : theme.textPrimary}
                />
              </Pressable>
            )}

            <TextInput
              value={value}
              onChangeText={onChangeText}
              onFocus={() => {
                setFocused(true);
                setPlusOpen(false);
              }}
              onBlur={() => setFocused(false)}
              placeholder={placeholder}
              placeholderTextColor={theme.textMuted}
              multiline
              scrollEnabled={expanded}
              maxLength={4000}
              editable={canSendText && !recording}
              style={[expanded ? styles.expandedInput : styles.pillInput, { color: theme.textPrimary }]}
            />

            {!expanded && (
              <View
                onStartShouldSetResponder={() => canSendMedia && !uploadingMedia}
                onMoveShouldSetResponder={() => holdingRef.current}
                onResponderGrant={(e) => void handleVoicePressIn(e)}
                onResponderMove={handleVoiceMove}
                onResponderRelease={() => void handleVoiceRelease()}
                onResponderTerminate={() => void handleVoiceRelease()}
                style={[
                  styles.actionCircle,
                  {
                    backgroundColor: recording
                      ? theme.stateForgot
                      : canSendMedia
                        ? theme.bgSubtle
                        : theme.bgSubtle,
                    opacity: canSendMedia && !uploadingMedia ? 1 : 0.4,
                  },
                ]}
              >
                <Mic size={17} color={recording ? '#FFFFFF' : theme.textPrimary} />
              </View>
            )}
          </View>

          {expanded && (
            <View style={styles.bottomRow}>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setPlusOpen((v) => !v);
                }}
                style={styles.plusBtn}
                hitSlop={8}
                disabled={uploadingMedia}
              >
                <FlatIcon
                  name="plus"
                  size={21}
                  color={uploadingMedia ? theme.textMuted : theme.textPrimary}
                />
              </Pressable>

              {hasText ? (
                <TactilePressable
                  onPress={onSendText}
                  disabled={!canSendText}
                  style={[
                    styles.actionCircle,
                    { backgroundColor: canSendText ? theme.subjectChinese : theme.bgSubtle },
                  ]}
                >
                  <FlatIcon name="send" size={15} color={canSendText ? '#FFFFFF' : theme.textMuted} />
                </TactilePressable>
              ) : (
                <View
                  onStartShouldSetResponder={() => canSendMedia && !uploadingMedia}
                  onMoveShouldSetResponder={() => holdingRef.current}
                  onResponderGrant={(e) => void handleVoicePressIn(e)}
                  onResponderMove={handleVoiceMove}
                  onResponderRelease={() => void handleVoiceRelease()}
                  onResponderTerminate={() => void handleVoiceRelease()}
                  style={[
                    styles.voiceHoldChip,
                    {
                      backgroundColor: recording ? theme.stateForgot : theme.bgSubtle,
                      opacity: canSendMedia && !uploadingMedia ? 1 : 0.4,
                    },
                  ]}
                >
                  <Mic size={15} color={recording ? '#FFFFFF' : theme.textPrimary} />
                  <Text
                    style={{
                      color: recording ? '#FFFFFF' : theme.textPrimary,
                      fontSize: 13,
                      fontWeight: '600',
                    }}
                  >
                    {recording ? '松开发送' : '按住说话'}
                  </Text>
                </View>
              )}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: 14,
    paddingTop: 8,
    gap: 8,
  },
  recordingBanner: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  recDot: { width: 8, height: 8, borderRadius: 4 },
  popover: {
    alignSelf: 'flex-start',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    minWidth: 148,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
    elevation: 6,
  },
  popoverItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  popoverText: { fontSize: 14.5, fontWeight: '600' },
  popoverDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 12 },
  pillShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 3,
  },
  cardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 4,
  },
  composerPill: {
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  composerCard: {
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  inputRowCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
    minHeight: 48,
  },
  inputRowExpanded: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 4,
  },
  plusBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillInput: {
    flex: 1,
    fontSize: 15.5,
    paddingVertical: 6,
    paddingHorizontal: 4,
    maxHeight: 40,
  },
  expandedInput: {
    fontSize: 15.5,
    lineHeight: 22,
    minHeight: 36,
    maxHeight: 112,
    paddingVertical: 2,
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingBottom: 8,
    paddingTop: 2,
  },
  actionCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceHoldChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
  },
});

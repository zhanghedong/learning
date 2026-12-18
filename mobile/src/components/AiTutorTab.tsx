import { BlurView } from 'expo-blur';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  ReduceMotion,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import {
  buildTutorWSUrl,
  deleteTutorSession,
  fetchTutorMessages,
  fetchTutorSessions,
  presignTutorImageUpload,
  submitTutorFeedback,
  updateTutorSession,
  uploadImageToOSS,
  type TutorMessageItem,
  type TutorMode,
  type TutorSessionItem,
  type TutorWSFrame,
} from '../api/tutorApi';
import { useAuth } from '../auth/AuthProvider';
import { useTheme } from '../theme/ThemeProvider';
import { radii, spacing, type ThemeColors } from '../theme/tokens';
import { FlatIcon } from './FlatIcon';
import { getTabletBottomDockTop } from './FloatingNav';
import { ImageCropModal, type CropSourceImage } from './ImageCropModal';
import { TutorImagePreview } from './TutorImagePreview';
import {
  MathMarkdownPrewarmer,
  MathMarkdownView,
  needsRichMathRendering,
  type MathMarkdownHeightCache,
  type MathMarkdownHtmlCache,
} from './MathMarkdownView';
import { TactilePressable } from './TactilePressable';
import { formatTutorElapsed, matchesTutorRequest, resolveTutorSessionTitle } from './tutorChatFrame';
import {
  canTriggerLoadOlderBatch,
  createHistoryLayoutGate,
  mergeTutorHistory,
  mergeRecoveredSessionMessages,
  cachedSyncTarget,
} from './tutorHistoryHelpers';
import { computeKeyboardHideScrollPlan, tutorBottomTarget, TutorScrollFollow } from './tutorScrollFollow';

// Draft edits should not re-render unchanged history WebViews.
const TutorReply = React.memo(MathMarkdownView);
const historyScrollAnchor = { minIndexForVisible: 0 };
const replyHorizontalPadding = 2;
const INITIAL_MOUNTED_MESSAGES = 30;
const LOAD_MORE_STEP = 20;

interface TutorMessageRowProps {
  item: TutorMessageItem;
  theme: ThemeColors;
  replyLayoutWidth: number;
  replyHeights: MathMarkdownHeightCache;
  replyHtmls: MathMarkdownHtmlCache;
  active: boolean;
  isCopied: boolean;
  streamingStatusBanner: string;
  streamingStartedAt: number;
  retryQuestion?: TutorMessageItem;
  onReplyReady: (id: string) => void;
  onPreviewImage: (url: string) => void;
  onCopy: (item: TutorMessageItem) => void;
  onFeedback: (item: TutorMessageItem, rating: 1 | -1) => void;
  onRestoreQuestion: (question: TutorMessageItem) => void;
}

/**
 * Memoized chat row so scrolling, composer input, or streaming a new reply
 * NEVER re-renders already-mounted history messages.
 */
const TutorMessageRow = React.memo(function TutorMessageRow({
  item,
  theme,
  replyLayoutWidth,
  replyHeights,
  replyHtmls,
  active,
  isCopied,
  streamingStatusBanner,
  streamingStartedAt,
  retryQuestion,
  onReplyReady,
  onPreviewImage,
  onCopy,
  onFeedback,
  onRestoreQuestion,
}: TutorMessageRowProps) {
  const reportReady = useCallback(() => onReplyReady(item.id), [item.id, onReplyReady]);
  if (item.role === 'user') {
    return (
      <View style={styles.userRow}>
        <View style={[styles.userBubble, { backgroundColor: theme.subjectChinese }]}>
          {item.images.length > 0 ? (
            <View style={styles.thumbGrid}>
              {item.images.map((url, idx) => (
                <Pressable key={`${url}-${idx}`} accessibilityRole="button" accessibilityLabel="查看大图" onPress={() => onPreviewImage(url)}>
                  <Image source={{ uri: url }} style={styles.msgThumb} />
                </Pressable>
              ))}
            </View>
          ) : null}
          {item.content ? (
            <Text selectable style={styles.userText}>
              {item.content}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }

  const isStreamingThis = item.status === 'streaming';
  return (
    <View style={styles.aiRow}>
      <View style={styles.aiReplyBlock}>
        {item.content ? (
          <TutorReply
            content={item.content}
            theme={theme}
            streaming={isStreamingThis}
            layoutWidth={replyLayoutWidth}
            heightCache={replyHeights}
            htmlCache={replyHtmls}
            onLayoutReady={reportReady}
            onPreviewImage={onPreviewImage}
          />
        ) : isStreamingThis ? (
          <TutorThinkingIndicator
            label={streamingStatusBanner || '正在准备解答…'}
            startedAt={streamingStartedAt}
            theme={theme}
            active={active}
          />
        ) : null}

        {item.attachments.length > 0 ? (
          <View style={styles.attWrap}>
            {item.attachments.map((att, idx) => (
              <Pressable key={`${att.url}-${idx}`} accessibilityRole="button" accessibilityLabel="查看大图" onPress={() => onPreviewImage(att.url)}>
                <Image source={{ uri: att.url }} style={styles.attImage} resizeMode="contain" />
              </Pressable>
            ))}
          </View>
        ) : null}

        {item.failureMessage ? (
          <View style={[styles.failureNotice, { backgroundColor: theme.bgSubtle }]}>
            <Text accessibilityLiveRegion="polite" style={[styles.failureText, { color: theme.textSecondary }]}>
              {item.failureMessage}
            </Text>
            {retryQuestion ? (
              <TactilePressable onPress={() => onRestoreQuestion(retryQuestion)} accessibilityRole="button" style={styles.retryButton}>
                <Text style={[styles.retryText, { color: theme.subjectChinese }]}>重新编辑</Text>
              </TactilePressable>
            ) : null}
          </View>
        ) : null}

        {item.content && !item.failureMessage ? (
          <View style={styles.aiActionRow}>
            {isStreamingThis ? (
              <TutorStreamingStatus
                label={streamingStatusBanner || '正在生成…'}
                startedAt={streamingStartedAt}
                theme={theme}
                active={active}
              />
            ) : (
              <>
                <Pressable
                  accessibilityLabel="复制回复"
                  onPress={() => onCopy(item)}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.aiActionBtn,
                    pressed && { backgroundColor: theme.bgSubtle },
                  ]}
                >
                  <FlatIcon
                    name={isCopied ? 'check' : 'copy'}
                    size={15}
                    color={isCopied ? theme.subjectChinese : theme.textMuted}
                  />
                </Pressable>
                <Pressable
                  accessibilityLabel="有帮助"
                  onPress={() => onFeedback(item, 1)}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.aiActionBtn,
                    pressed && { backgroundColor: theme.bgSubtle },
                  ]}
                >
                  <FlatIcon
                    name="thumbsUp"
                    size={15}
                    color={item.feedback === 1 ? theme.subjectChinese : theme.textMuted}
                  />
                </Pressable>
                <Pressable
                  accessibilityLabel="需改进"
                  onPress={() => onFeedback(item, -1)}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.aiActionBtn,
                    pressed && { backgroundColor: theme.bgSubtle },
                  ]}
                >
                  <FlatIcon
                    name="thumbsDown"
                    size={15}
                    color={item.feedback === -1 ? theme.stateForgot : theme.textMuted}
                  />
                </Pressable>
              </>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
});

interface AiTutorTabProps {
  theme: ThemeColors;
  isPhone: boolean;
  isLandscapePad: boolean;
  onOpenLogin: () => void;
  onKeyboardVisibilityChange?: (visible: boolean) => void;
  onDrawerActiveChange?: (active: boolean) => void;
  drawerProgress?: SharedValue<number>;
  /** False while the tab is hidden but kept mounted (preserves state, avoids reload flashes). */
  active?: boolean;
}

interface PendingImage {
  id: string;
  localUri: string;
  viewUrl?: string;
  uploading: boolean;
  error?: string;
}

const MODE_STORAGE_KEY = 'review.tutor.mode.v1';

// In-memory cache preserves the active conversation across tab switches in the same App launch,
// while naturally resetting to a fresh session on cold App restart.
const sessionMemoryCache: {
  scope: string;
  sessionId: string;
  mode: TutorMode | null;
  messages: TutorMessageItem[];
} = {
  scope: '',
  sessionId: '',
  mode: null,
  messages: [],
};

// Module-level caches keep rendered KaTeX HTML, measured heights, and recent session
// message lists alive across session switches and tab remounts (scoped per user/base).
const MAX_CACHED_SESSIONS = 20;
const sessionMessagesCache = new Map<string, { mode: TutorMode | null; messages: TutorMessageItem[] }>();
const scopedHeightCaches = new Map<string, MathMarkdownHeightCache>();
const scopedHtmlCaches = new Map<string, MathMarkdownHtmlCache>();

function getScopedCache<T>(store: Map<string, Map<string, T>>, scopeKey: string): Map<string, T> {
  let cache = store.get(scopeKey);
  if (!cache) {
    cache = new Map<string, T>();
    store.set(scopeKey, cache);
  }
  return cache;
}

function saveSessionCache(
  key: string,
  entry: { mode: TutorMode | null; messages: TutorMessageItem[] },
) {
  sessionMessagesCache.delete(key);
  sessionMessagesCache.set(key, entry);
  if (sessionMessagesCache.size > MAX_CACHED_SESSIONS) {
    const oldest = sessionMessagesCache.keys().next();
    if (!oldest.done) sessionMessagesCache.delete(oldest.value);
  }
}

function areTutorMessagesEqual(a: TutorMessageItem[], b: TutorMessageItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ma = a[i];
    const mb = b[i];
    if (
      ma.id !== mb.id ||
      ma.content !== mb.content ||
      ma.status !== mb.status ||
      ma.feedback !== mb.feedback ||
      ma.images.length !== mb.images.length ||
      ma.attachments.length !== mb.attachments.length
    ) {
      return false;
    }
    for (let j = 0; j < ma.images.length; j++) {
      if (ma.images[j] !== mb.images[j]) return false;
    }
    for (let j = 0; j < ma.attachments.length; j++) {
      if (ma.attachments[j].kind !== mb.attachments[j].kind || ma.attachments[j].url !== mb.attachments[j].url) {
        return false;
      }
    }
  }
  return true;
}

const MODE_OPTIONS: { key: TutorMode; title: string; subtitle: string }[] = [
  { key: 'socratic', title: '启发引导', subtitle: '一步步提示思路，不直接给答案' },
  { key: 'explain', title: '直接精讲', subtitle: '批改步骤并给出完整规范解析' },
  { key: 'chat', title: '自由聊天', subtitle: '自由对话' },
];

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function getModeTitle(mode: TutorMode): string {
  if (mode === 'explain') return '直接精讲';
  if (mode === 'chat') return '自由聊天';
  return '启发引导';
}

function formatSessionDate(unixSec: number): string {
  if (!unixSec) return '';
  const d = new Date(unixSec * 1000);
  const now = new Date();
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (d.getFullYear() !== now.getFullYear()) {
    return `${d.getFullYear()}年${month}月${day}日`;
  }
  return `${month}月${day}日`;
}

function formatPreviewMarkdown(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-zA-Z0-9_-]*\n?/g, '').trim())
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sortSessions(list: TutorSessionItem[]): TutorSessionItem[] {
  return [...list].sort((a, b) => {
    const pinDiff = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
    if (pinDiff !== 0) return pinDiff;
    return b.updatedAt - a.updatedAt;
  });
}

function tutorFailureMessage(code: string): string {
  switch (code) {
    case 'WORKER_OFFLINE': return '答疑老师暂时离线，稍后可以重新发送。';
    case 'WORKER_DISCONNECTED': return '答疑服务连接中断了，可以稍后重新发送。';
    case 'ENGINE_TIMEOUT': return '答疑生成中断，可以稍后重新发送。';
    case 'ENGINE_BUSY': return '答疑服务现在比较忙，稍后可以重新发送。';
    case 'INPUT_TOO_LONG': return '这条提问太长了，缩短后再发送。';
    case 'SESSION_NOT_FOUND': return '这段对话已不可用，可以在新对话里继续提问。';
    default: return '这次解答没有完成，可以稍后重新发送。';
  }
}

function useTutorElapsedText(startedAt: number, active: boolean): string {
  const fallbackStartRef = useRef(startedAt || Date.now());
  const origin = startedAt || fallbackStartRef.current;
  const [elapsedSec, setElapsedSec] = useState(() => Math.max(0, Math.floor((Date.now() - origin) / 1000)));

  useEffect(() => {
    const sync = () => {
      const next = Math.max(0, Math.floor((Date.now() - origin) / 1000));
      setElapsedSec((prev) => (prev === next ? prev : next));
    };
    sync();
    if (!active) return;
    const timer = setInterval(sync, 500);
    return () => clearInterval(timer);
  }, [origin, active]);

  return formatTutorElapsed(elapsedSec * 1000);
}

function TutorThinkingIndicator({
  label,
  startedAt,
  theme,
  active,
}: {
  label: string;
  startedAt: number;
  theme: ThemeColors;
  active: boolean;
}) {
  const elapsedText = useTutorElapsedText(startedAt, active);
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (!active || reduceMotion) return;
    pulse.set(withRepeat(
      withTiming(1, {
        duration: 1400,
        easing: Easing.bezier(0.77, 0, 0.175, 1),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
      undefined,
      ReduceMotion.System,
    ));
    return () => {
      cancelAnimation(pulse);
      pulse.set(0);
    };
  }, [active, pulse, reduceMotion]);

  const tintStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion ? 0.55 : 0.04 + pulse.get() * 0.96,
  }));
  const iconStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion ? 1 : 0.55 + pulse.get() * 0.45,
    transform: [{ scale: reduceMotion ? 1 : 0.92 + pulse.get() * 0.20 }],
  }));

  return (
    <View style={[styles.thinkingRow, { backgroundColor: theme.bgSubtle }]}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.thinkingTint, { backgroundColor: theme.subjectChineseBg }, tintStyle]}
      />
      <Animated.View style={iconStyle}>
        <FlatIcon name="sparkles" size={16} color={theme.subjectChinese} />
      </Animated.View>
      <Text accessibilityLiveRegion="polite" style={[styles.thinkingText, { color: theme.textSecondary }]}>
        {label}
      </Text>
      <Text style={[styles.thinkingElapsed, { color: theme.textMuted }]}>
        {elapsedText}
      </Text>
    </View>
  );
}

function TutorStreamingStatus({
  label,
  startedAt,
  theme,
  active,
}: {
  label: string;
  startedAt: number;
  theme: ThemeColors;
  active: boolean;
}) {
  const elapsedText = useTutorElapsedText(startedAt, active);
  return (
    <View style={styles.inlineStatusRow}>
      <Text numberOfLines={1} style={[styles.inlineStatus, { color: theme.textMuted }]}>
        {label}
      </Text>
      <Text style={[styles.inlineStatusElapsed, { color: theme.textMuted }]}>
        {elapsedText}
      </Text>
    </View>
  );
}

function getTutorScrollPosition({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
  return {
    offset: nativeEvent.contentOffset.y,
    bottomOffset: Math.max(0, nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height),
  };
}

// Remount on identity changes so outstanding list, search, preview and upload
// callbacks can only update the instance that initiated them.
export function AiTutorTab(props: AiTutorTabProps) {
  const { base, session } = useAuth();
  const userId = session?.user?.id ?? '';
  return <ScopedAiTutorTab key={`${base}|${userId}`} {...props} />;
}

function ScopedAiTutorTab({
  theme,
  isPhone,
  isLandscapePad,
  onOpenLogin,
  onKeyboardVisibilityChange,
  onDrawerActiveChange,
  drawerProgress: externalDrawerProgress,
  active = true,
}: AiTutorTabProps) {
  const auth = useAuth();
  const { themeMode } = useTheme();
  const isDark = themeMode === 'dark';
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const token = auth.session?.token ?? '';
  const userId = auth.session?.user?.id ?? '';
  const base = auth.base;

  // Restore active session from memory cache if same user in current App run.
  const cacheScopeKey = `${base}|${userId}`;
  const sameCachedUser = Boolean(userId && sessionMemoryCache.scope === cacheScopeKey);
  const [draftMode, setDraftMode] = useState<TutorMode | null>(null);
  const [sessionMode, setSessionMode] = useState<TutorMode | null>(
    () => (sameCachedUser ? sessionMemoryCache.mode : null),
  );
  const mode = sessionMode ?? draftMode ?? 'socratic';
  const [sessionId, setSessionId] = useState<string>(() =>
    sameCachedUser ? sessionMemoryCache.sessionId : '',
  );
  const [messages, setMessages] = useState<TutorMessageItem[]>(() =>
    sameCachedUser ? sessionMemoryCache.messages : [],
  );
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [drawerQuery, setDrawerQuery] = useState('');
  const [searchResults, setSearchResults] = useState<TutorSessionItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const searchSeqRef = useRef(0);
  const trimmedQuery = drawerQuery.trim();
  const visibleSessions = trimmedQuery ? (searchResults ?? []) : sessions;

  // Apply a transformation to both the full list and the active search results so
  // pin / rename / delete are reflected immediately regardless of search state.
  const patchSessionLists = useCallback(
    (fn: (list: TutorSessionItem[]) => TutorSessionItem[]) => {
      setSessions((prev) => fn(prev));
      setSearchResults((prev) => (prev ? fn(prev) : prev));
    },
    [],
  );

  const [drawerInteractive, setDrawerInteractive] = useState(false);
  const [contextSession, setContextSession] = useState<TutorSessionItem | null>(null);
  const [contextPreviewMessages, setContextPreviewMessages] = useState<TutorMessageItem[]>([]);
  const [contextPreviewLoading, setContextPreviewLoading] = useState(false);
  const contextPreviewSeqRef = useRef(0);
  const [renameTarget, setRenameTarget] = useState<TutorSessionItem | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [mountedCount, setMountedCount] = useState(INITIAL_MOUNTED_MESSAGES);
  const loadingOlderRef = useRef(false);
  const [loadingHistory, setLoadingHistory] = useState<string | null>(null);
  const historyGate = useRef<ReturnType<typeof createHistoryLayoutGate> | null>(null);
  const onReplyReady = useCallback((id: string) => historyGate.current?.ready(id), []);
  const refreshSeqRef = useRef(0);
  const [listWidth, setListWidth] = useState(screenWidth);
  const replyHeights = useMemo<MathMarkdownHeightCache>(
    () => getScopedCache(scopedHeightCaches, cacheScopeKey),
    [cacheScopeKey],
  );
  const replyHtmls = useMemo<MathMarkdownHtmlCache>(
    () => getScopedCache(scopedHtmlCaches, cacheScopeKey),
    [cacheScopeKey],
  );
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);

  const [inputText, setInputText] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [listPaddingFloor, setListPaddingFloor] = useState(0);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const reduceMotion = useReducedMotion();
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const [cropCandidate, setCropCandidate] = useState<CropSourceImage | null>(null);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  const [activeTaskId, setActiveTaskId] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<string>('');
  const [streamingStartedAt, setStreamingStartedAt] = useState<number>(0);
  const [errorBanner, setErrorBanner] = useState<string>('');
  const [composerNotice, setComposerNotice] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string>('');
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendAckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useAnimatedRef<ScrollView>();
  const scrollFollowRef = useRef<TutorScrollFollow | null>(null);
  const scrollFollow = scrollFollowRef.current ??= new TutorScrollFollow();
  const contentHeightRef = useRef<number>(0);
  const listHeightRef = useRef<number>(0);
  const scrollOffsetRef = useRef<number>(0);
  const kbScrollActiveRef = useRef<boolean>(false);
  const kbOpeningUntilRef = useRef<number>(0);
  const followSettleUntilRef = useRef<number>(
    sameCachedUser && sessionMemoryCache.messages.length > 0 ? Date.now() + 1200 : 0,
  );
  const effectiveListPaddingRef = useRef<number>(0);
  const nextClosedPaddingRef = useRef<number>(0);
  const messagesCountRef = useRef<number>(messages.length);
  messagesCountRef.current = messages.length;
  const streamingMsgIdRef = useRef<string>('');
  const clientMsgIdRef = useRef('');
  const pendingModeRef = useRef<TutorMode | null>(null);
  const taskIdRef = useRef('');
  const lastDeltaSeqRef = useRef<number>(0);
  const pendingDeltaRef = useRef<{ msgId: string; text: string }>({ msgId: '', text: '' });
  const deltaFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeqRef = useRef<number>(0);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionIdRef = useRef<string>(sessionId);
  sessionIdRef.current = sessionId;

  const drawerWidth = Math.min(310, Math.round(screenWidth * 0.82));

  // UI-thread Reanimated 4 values for ChatGPT-style crisp popovers, scroll-to-bottom button, keyboard lift, and 1:1 swipe drawer.
  const plusAnim = useSharedValue(0);
  const modeAnim = useSharedValue(0);
  const scrollBtnAnim = useSharedValue(0);
  const keyboardLift = useSharedValue(0);
  const kbScrollMode = useSharedValue(0);
  const kbScrollStartLift = useSharedValue(0);
  const kbScrollFromY = useSharedValue(0);
  const kbScrollToY = useSharedValue(0);
  const listTransition = useSharedValue(1);
  const fallbackDrawerProgress = useSharedValue(0);
  const drawerProgress = externalDrawerProgress ?? fallbackDrawerProgress;
  const dragStartProgress = useSharedValue(0);
  const dragStartedNotified = useSharedValue(false);
  const contextMenuAnim = useSharedValue(0);

  useEffect(() => {
    onDrawerActiveChange?.(drawerInteractive);
  }, [drawerInteractive, onDrawerActiveChange]);

  const activeRef = useRef(active);
  activeRef.current = active;

  // When the tab is hidden (but kept mounted) drop keyboard focus and floating menus.
  useEffect(() => {
    if (active) return;
    Keyboard.dismiss();
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    setContextSession(null);
    drawerProgress.set(0);
  }, [active, drawerProgress]);

  useEffect(() => {
    return () => {
      drawerProgress.set(0);
      onDrawerActiveChange?.(false);
    };
  }, [drawerProgress, onDrawerActiveChange]);

  // Sync chat list scroll position frame-by-frame on the UI thread while keyboard dismisses.
  useAnimatedReaction(
    () => keyboardLift.get(),
    (lift) => {
      if (kbScrollMode.get() !== 1) return;
      const startLift = kbScrollStartLift.get();
      const progress = startLift > 0 ? Math.max(0, Math.min(1, lift / startLift)) : 0;
      const y = kbScrollToY.get() + (kbScrollFromY.get() - kbScrollToY.get()) * progress;
      scrollTo(listRef, 0, y, false);
    },
  );

  // Sync drawerInteractive purely from UI-thread drawerProgress (zero timers, zero mid-drag flicker).
  useAnimatedReaction(
    () => drawerProgress.get() > 0.004,
    (active, prev) => {
      if (active !== prev) {
        scheduleOnRN(setDrawerInteractive, active);
      }
    },
  );

  useEffect(() => {
    plusAnim.set(
      plusMenuOpen
        ? withSpring(1, { duration: 240, dampingRatio: 0.9, reduceMotion: ReduceMotion.System })
        : withTiming(0, { duration: 130, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.System }),
    );
  }, [plusMenuOpen, plusAnim]);

  useEffect(() => {
    modeAnim.set(
      modeMenuOpen
        ? withSpring(1, { duration: 240, dampingRatio: 0.9, reduceMotion: ReduceMotion.System })
        : withTiming(0, { duration: 130, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.System }),
    );
  }, [modeMenuOpen, modeAnim]);

  useEffect(() => {
    scrollBtnAnim.set(
      showScrollToBottom
        ? withSpring(1, { duration: 220, dampingRatio: 0.92, reduceMotion: ReduceMotion.System })
        : withTiming(0, { duration: 140, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.System }),
    );
  }, [showScrollToBottom, scrollBtnAnim]);

  useEffect(() => {
    if (contextSession) {
      contextMenuAnim.set(0);
      contextMenuAnim.set(
        withSpring(1, { duration: 240, dampingRatio: 0.88, reduceMotion: ReduceMotion.System }),
      );
    } else {
      contextMenuAnim.set(0);
    }
  }, [contextSession, contextMenuAnim]);

  const plusPopoverAnimStyle = useAnimatedStyle(() => {
    const p = plusAnim.get();
    return {
      opacity: p,
      transform: [{ translateY: -keyboardLift.get() + (1 - p) * 12 }, { scale: 0.93 + 0.07 * p }],
    };
  });

  const modePopoverAnimStyle = useAnimatedStyle(() => {
    const p = modeAnim.get();
    return {
      opacity: p,
      transform: [{ translateY: -(1 - p) * 8 }, { scale: 0.94 + 0.06 * p }],
    };
  });

  const scrollBtnAnimStyle = useAnimatedStyle(() => {
    const p = scrollBtnAnim.get();
    return {
      opacity: p * 0.84,
      transform: [{ translateY: -keyboardLift.get() + (1 - p) * 10 }, { scale: 0.86 + 0.14 * p }],
    };
  });

  const composerLiftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -keyboardLift.get() }],
  }));

  const bottomGradientAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(keyboardLift.get(), [0, 48], [1, 0], Extrapolation.CLAMP),
  }));

  const listTransitionAnimStyle = useAnimatedStyle(() => {
    const p = listTransition.get();
    return { opacity: p };
  });

  const mainPaneAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: drawerProgress.get() * drawerWidth }],
  }));

  const leftDrawerAnimStyle = useAnimatedStyle(() => {
    const p = drawerProgress.get();
    return {
      opacity: p > 0.002 ? 1 : 0,
      shadowOpacity: p * 0.16,
      transform: [{ translateX: (p - 1) * drawerWidth - (p <= 0.002 ? 32 : 0) }],
    };
  });

  const drawerOverlayAnimStyle = useAnimatedStyle(() => ({
    opacity: drawerProgress.get() > 0.002 ? 1 : 0,
  }));

  const drawerBackdropAnimStyle = useAnimatedStyle(() => ({
    opacity: drawerProgress.get(),
  }));

  const contextMenuCardAnimStyle = useAnimatedStyle(() => {
    const p = contextMenuAnim.get();
    return {
      opacity: p,
      transform: [{ scale: 0.94 + 0.06 * p }],
    };
  });

  // Load persisted mode preference once on mount.
  useEffect(() => {
    void SecureStore.getItemAsync(MODE_STORAGE_KEY)
      .then((saved) => {
        if (saved === 'socratic' || saved === 'explain' || saved === 'chat') {
          setDraftMode((current) => current ?? saved);
        }
      })
      .catch(() => {});
  }, []);

  // Sync active session into in-memory cache so switching tabs never loses the ongoing chat.
  useEffect(() => {
    if (sessionMemoryCache.scope !== cacheScopeKey) {
      sessionMessagesCache.clear();
      sessionMemoryCache.scope = cacheScopeKey;
    }
    sessionMemoryCache.sessionId = sessionId;
    sessionMemoryCache.mode = sessionMode;
    sessionMemoryCache.messages = messages;
    if (userId && sessionId && messages.length > 0 && !messages.some((m) => m.status === 'streaming')) {
      saveSessionCache(`${base}|${userId}|${sessionId}`, { mode: sessionMode, messages });
    }
  }, [base, userId, cacheScopeKey, sessionId, sessionMode, messages]);

  const finishKeyboardHideScroll = useCallback((settledOffset?: number) => {
    kbScrollActiveRef.current = false;
    if (typeof settledOffset === 'number') {
      scrollOffsetRef.current = settledOffset;
    }
    setListPaddingFloor(0);
  }, []);

  const cancelKeyboardScrollSync = useCallback(() => {
    if (!kbScrollActiveRef.current) return;
    kbScrollMode.set(0);
    kbScrollActiveRef.current = false;
    setListPaddingFloor(0);
  }, [kbScrollMode]);

  useEffect(() => () => scrollFollow.cancelFrame(), [scrollFollow]);

  const scrollToBottom = useCallback((animated = false) => {
    if (kbScrollActiveRef.current) return;
    scrollFollow.schedule(animated, (animate) => {
      if (kbScrollActiveRef.current || !listRef.current || listHeightRef.current <= 0) return;
      const target = tutorBottomTarget({
        offset: scrollOffsetRef.current,
        bottomOffset: contentHeightRef.current - listHeightRef.current,
      });
      if (target === null) return;
      scrollOffsetRef.current = target;
      listRef.current.scrollTo({ y: target, animated: animate });
    });
  }, [listRef, scrollFollow]);

  const resumeScrollFollow = useCallback(() => {
    scrollFollow.reset();
    setShowScrollToBottom(false);
  }, [scrollFollow]);

  const clearSendAckTimer = useCallback(() => {
    if (sendAckTimerRef.current) {
      clearTimeout(sendAckTimerRef.current);
      sendAckTimerRef.current = null;
    }
  }, []);

  const clearDeltaBuffer = useCallback(() => {
    if (deltaFlushTimerRef.current) {
      clearTimeout(deltaFlushTimerRef.current);
      deltaFlushTimerRef.current = null;
    }
    pendingDeltaRef.current = { msgId: '', text: '' };
  }, []);

  const flushPendingDeltas = useCallback(() => {
    if (deltaFlushTimerRef.current) {
      clearTimeout(deltaFlushTimerRef.current);
      deltaFlushTimerRef.current = null;
    }
    const { msgId, text } = pendingDeltaRef.current;
    if (!msgId || !text) return;
    pendingDeltaRef.current = { msgId: '', text: '' };
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, content: m.content + text } : m)),
    );
  }, []);

  const clearPendingStream = useCallback(() => {
    clearSendAckTimer();
    clearDeltaBuffer();
    streamingMsgIdRef.current = '';
    clientMsgIdRef.current = '';
    pendingModeRef.current = null;
    taskIdRef.current = '';
    lastDeltaSeqRef.current = 0;
    setActiveTaskId('');
    setStatusBanner('');
    setStreamingStartedAt(0);
  }, [clearSendAckTimer, clearDeltaBuffer]);

  const failPendingStream = useCallback(
    (message: string, code: string) => {
      const targetId = streamingMsgIdRef.current;
      if (!targetId) return;
      console.warn('[tutor] chat request failed', {
        clientMsgId: clientMsgIdRef.current,
        taskId: taskIdRef.current,
        code,
      });
      flushPendingDeltas();
      clearPendingStream();
      if (targetId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId && m.status === 'streaming'
              ? { ...m, status: 'failed', failureMessage: message }
              : m,
          ),
        );
      }
    },
    [flushPendingDeltas, clearPendingStream],
  );

  // Invalidate outstanding reads before another instance uses the shared cache.
  useEffect(() => () => {
    loadSeqRef.current += 1;
  }, []);

  const bottomDockReserve = isLandscapePad
    ? Math.max(12, insets.bottom)
    : !isPhone
      ? getTabletBottomDockTop(insets.bottom) + spacing.lg
      : Platform.OS === 'android'
        ? insets.bottom + 92
        : Math.max(76, insets.bottom + 58);

  // Track software keyboard height reliably on both iOS and Android, animating composer lift smoothly on UI thread.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      if (!activeRef.current) return;
      const h = e.endCoordinates?.height ?? 0;
      const targetBottom = Platform.OS === 'ios' ? h + 8 : h + Math.max(20, insets.bottom + 10);
      const lift = Math.max(0, targetBottom - bottomDockReserve);
      const dur = Platform.OS === 'ios' ? Math.max(180, e.duration || 250) : 200;
      kbScrollMode.set(0);
      kbScrollActiveRef.current = false;
      setListPaddingFloor(0);
      kbOpeningUntilRef.current = Date.now() + dur + 60;
      keyboardLift.set(
        withTiming(lift, {
          duration: dur,
          easing: Easing.bezier(0.32, 0.72, 0, 1),
          reduceMotion: ReduceMotion.System,
        }),
      );
      setKeyboardHeight(h);
      setPlusMenuOpen(false);
      setModeMenuOpen(false);
      onKeyboardVisibilityChange?.(true);
    });
    const hideSub = Keyboard.addListener(hideEvent, (e) => {
      const dur = Platform.OS === 'ios' ? Math.max(180, e.duration || 220) : 180;
      const currentLift = keyboardLift.get();
      const plan = computeKeyboardHideScrollPlan({
        currentLift,
        currentPaddingBottom: effectiveListPaddingRef.current,
        nextPaddingBottom: nextClosedPaddingRef.current,
        contentHeight: contentHeightRef.current,
        listHeight: listHeightRef.current,
        currentOffset: scrollOffsetRef.current,
        hasMessages: messagesCountRef.current > 0,
        reduceMotion: reduceMotionRef.current,
      });

      if (plan.shouldAnimate && scrollFollow.shouldFollow) {
        setListPaddingFloor(plan.holdPaddingBottom);
        kbScrollActiveRef.current = true;
        kbScrollStartLift.set(currentLift);
        kbScrollFromY.set(plan.fromOffset);
        kbScrollToY.set(plan.toOffset);
        kbScrollMode.set(1);
        keyboardLift.set(
          withTiming(
            0,
            {
              duration: dur,
              easing: Easing.bezier(0.32, 0.72, 0, 1),
              reduceMotion: ReduceMotion.System,
            },
            (finished) => {
              if (kbScrollMode.get() === 1) {
                kbScrollMode.set(0);
                if (finished) {
                  scrollTo(listRef, 0, plan.toOffset, false);
                }
                scheduleOnRN(finishKeyboardHideScroll, finished ? plan.toOffset : undefined);
              }
            },
          ),
        );
      } else {
        kbScrollMode.set(0);
        kbScrollActiveRef.current = false;
        setListPaddingFloor(0);
        keyboardLift.set(
          withTiming(0, {
            duration: dur,
            easing: Easing.bezier(0.32, 0.72, 0, 1),
            reduceMotion: ReduceMotion.System,
          }),
        );
      }
      setKeyboardHeight(0);
      setModeMenuOpen(false);
      onKeyboardVisibilityChange?.(false);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
      kbScrollMode.set(0);
      kbScrollActiveRef.current = false;
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
      onKeyboardVisibilityChange?.(false);
    };
  }, [
    onKeyboardVisibilityChange,
    scrollFollow,
    bottomDockReserve,
    insets.bottom,
    keyboardLift,
    kbScrollMode,
    kbScrollStartLift,
    kbScrollFromY,
    kbScrollToY,
    listRef,
    finishKeyboardHideScroll,
  ]);

  const refreshSessions = useCallback(async () => {
    if (!token) return;
    try {
      const seq = ++refreshSeqRef.current;
      const list = await fetchTutorSessions(base, token);
      if (seq === refreshSeqRef.current) setSessions(sortSessions(list));
    } catch {
      // Ignore transient network errors when refreshing sidebar list.
    }
  }, [base, token]);

  const openDrawer = useCallback(() => {
    Keyboard.dismiss();
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    void refreshSessions();
    drawerProgress.set(
      withSpring(1, {
        duration: 300,
        dampingRatio: 0.9,
        overshootClamping: true,
        reduceMotion: ReduceMotion.System,
      }),
    );
  }, [drawerProgress, refreshSessions]);

  const closeDrawer = useCallback(() => {
    drawerProgress.set(
      withSpring(0, {
        duration: 260,
        dampingRatio: 0.95,
        overshootClamping: true,
        reduceMotion: ReduceMotion.System,
      }),
    );
  }, [drawerProgress]);

  // The actual rows render under the skeleton. Even if a WebView stalls, let
  // the user read the other rows and leave that reply's own placeholder visible.
  useEffect(() => {
    if (!loadingHistory || loadingHistory !== sessionId || !historyGate.current) return;
    const seq = loadSeqRef.current;
    let frame: number | undefined;
    const cancel = historyGate.current.wait(() => {
      frame = requestAnimationFrame(() => {
        if (loadSeqRef.current !== seq) return;
        listRef.current?.scrollToEnd({ animated: false });
        frame = requestAnimationFrame(() => {
          if (loadSeqRef.current !== seq) return;
          historyGate.current = null;
          setLoadingHistory(null);
        });
      });
    }, 1800);
    return () => {
      cancel();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [loadingHistory, sessionId, listRef]);

  const loadSession = useCallback(
    async (id: string) => {
      if (!token) return;
      if (id === sessionIdRef.current || streamingMsgIdRef.current) {
        if (loadingHistory && id === sessionIdRef.current) {
          loadSeqRef.current += 1;
          setLoadingHistory(null);
          listTransition.set(1);
        }
        closeDrawer();
        return;
      }
      const seq = ++loadSeqRef.current;
      if (fadeTimerRef.current) {
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
      closeDrawer();
      const cacheKey = `${base}|${userId}|${id}`;
      const cachedSession = sessionMessagesCache.get(cacheKey);
      const matched =
        sessions.find((s) => s.id === id) ?? searchResults?.find((s) => s.id === id);

      setLoadingHistory(cachedSession ? null : id);
      historyGate.current = null;
      if (cachedSession) {
        // Instant swap from in-memory session cache; cached KaTeX HTML + heights prevent
        // re-rendering LaTeX or flashing "正在排版…".
        listTransition.set(
          withTiming(0, {
            duration: 90,
            easing: Easing.inOut(Easing.quad),
            reduceMotion: ReduceMotion.System,
          }),
        );
        fadeTimerRef.current = setTimeout(() => {
          if (loadSeqRef.current !== seq || streamingMsgIdRef.current) {
            listTransition.set(1);
            return;
          }
          const latestCached = sessionMessagesCache.get(cacheKey) ?? cachedSession;
          const resolvedMode =
            latestCached.mode ?? matched?.mode ?? latestCached.messages[latestCached.messages.length - 1]?.mode ?? 'socratic';
          sessionIdRef.current = id;
          setSessionId(id);
          setSessionMode(resolvedMode);
          setModeMenuOpen(false);
          setMountedCount(INITIAL_MOUNTED_MESSAGES);
          setMessages(latestCached.messages);
          setErrorBanner('');
          setStatusBanner('');
          followSettleUntilRef.current = Date.now() + 900;
          resumeScrollFollow();
          scrollToBottom();
          fadeTimerRef.current = setTimeout(() => {
            if (loadSeqRef.current !== seq) return;
            listTransition.set(
              withTiming(1, {
                duration: 180,
                easing: Easing.inOut(Easing.quad),
                reduceMotion: ReduceMotion.System,
              }),
            );
          }, 50);
        }, 95);

        // Silently sync from server in the background without disturbing mounted WebViews.
        void fetchTutorMessages(base, token, id)
          .then(({ messages: remoteList, mode: remoteMode }) => {
            const target = cachedSyncTarget({
              requestSeq: seq,
              currentSeq: loadSeqRef.current,
              hasPendingStream: Boolean(streamingMsgIdRef.current),
              activeId: sessionIdRef.current,
              requestedId: id,
            });
            if (target === 'discard') return;
            const nextMode = remoteMode ?? matched?.mode ?? remoteList[remoteList.length - 1]?.mode ?? 'socratic';
            const local = sessionMessagesCache.get(cacheKey) ?? cachedSession;
            const messages = mergeTutorHistory(local.messages, remoteList);
            saveSessionCache(cacheKey, { mode: nextMode, messages });
            // Before the fade timer commits the new id, only warm its cache.
            if (target === 'cache') return;
            setSessionMode((prev) => (prev === nextMode ? prev : nextMode));
            setMessages((prev) =>
              areTutorMessagesEqual(prev, messages) ? prev : mergeTutorHistory(prev, remoteList),
            );
          })
          .catch(() => {
            // Keep cached session visible on transient network error.
          });
        return;
      }

      // Keep native WebViews visible to the renderer behind the opaque overlay.
      listTransition.set(1);
      try {
        const { messages: list, mode: storedMode } = await fetchTutorMessages(base, token, id);
        if (loadSeqRef.current !== seq) return;
        if (streamingMsgIdRef.current) {
          setLoadingHistory(null);
          listTransition.set(1);
          return;
        }
        const resolvedMode = storedMode ?? matched?.mode ?? list[list.length - 1]?.mode ?? 'socratic';
        saveSessionCache(cacheKey, { mode: resolvedMode, messages: list });
        sessionIdRef.current = id;
        setSessionId(id);
        setSessionMode(resolvedMode);
        setModeMenuOpen(false);
        setMountedCount(INITIAL_MOUNTED_MESSAGES);
        historyGate.current = createHistoryLayoutGate(
          list.slice(-INITIAL_MOUNTED_MESSAGES)
            .filter((item) => item.role === 'assistant' && needsRichMathRendering(item.content))
            .map((item) => item.id),
        );
        setMessages(list);
        setErrorBanner('');
        setStatusBanner('');
        followSettleUntilRef.current = Date.now() + 1800;
        resumeScrollFollow();
      } catch (e) {
        if (loadSeqRef.current !== seq) return;
        setLoadingHistory(null);
        listTransition.set(
          withTiming(1, {
            duration: 160,
            easing: Easing.bezier(0.23, 1, 0.32, 1),
            reduceMotion: ReduceMotion.System,
          }),
        );
        setErrorBanner(e instanceof Error ? e.message : '加载历史会话失败');
      }
    },
    [base, userId, token, loadingHistory, sessions, searchResults, resumeScrollFollow, scrollToBottom, closeDrawer, listTransition],
  );

  const startNewChat = useCallback(() => {
    if (!sessionIdRef.current && streamingMsgIdRef.current) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const seq = ++loadSeqRef.current;
    if (fadeTimerRef.current) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    setLoadingHistory(null);
    listTransition.set(0);
    sessionIdRef.current = '';
    setSessionId('');
    setSessionMode(null);
    loadingOlderRef.current = false;
    setMountedCount(INITIAL_MOUNTED_MESSAGES);
    setMessages([]);
    clearPendingStream();
    setComposerNotice('');
    setErrorBanner('');
    resumeScrollFollow();
    closeDrawer();
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    fadeTimerRef.current = setTimeout(() => {
      if (loadSeqRef.current !== seq) return;
      listTransition.set(
        withTiming(1, {
          duration: 200,
          easing: Easing.bezier(0.23, 1, 0.32, 1),
          reduceMotion: ReduceMotion.System,
        }),
      );
    }, 30);
  }, [clearPendingStream, closeDrawer, listTransition, resumeScrollFollow]);

  const selectMode = useCallback((nextMode: TutorMode) => {
    if (sessionIdRef.current || streamingMsgIdRef.current) return;
    void Haptics.selectionAsync().catch(() => {});
    setDraftMode(nextMode);
    setModeMenuOpen(false);
    void SecureStore.setItemAsync(MODE_STORAGE_KEY, nextMode).catch(() => {});
  }, []);

  // Native WebSocket connection with automatic reconnect + iOS foreground recovery.
  useEffect(() => {
    if (!token) return;

    let disposed = false;
    let attempt = 0;
    let interrupted: { sessionId: string; placeholderId: string; seq: number } | null = null;

    const interruptStream = () => {
      if (!streamingMsgIdRef.current) return;
      interrupted = {
        sessionId: sessionIdRef.current,
        placeholderId: streamingMsgIdRef.current,
        seq: loadSeqRef.current,
      };
      failPendingStream('答疑连接中断了，可以稍后重新发送。', 'CLIENT_DISCONNECTED');
    };

    const connect = () => {
      if (disposed) return;
      let url: string;
      try {
        url = buildTutorWSUrl(base, token);
      } catch {
        setComposerNotice('答疑连接地址无效，请检查服务器设置。');
        return;
      }

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        attempt = 0;
        setComposerNotice('');
        const turn = interrupted;
        if (!turn?.sessionId || turn.seq !== loadSeqRef.current) return;
        void fetchTutorMessages(base, token, turn.sessionId)
          .then(({ messages: remote }) => {
            if (disposed || interrupted !== turn || turn.seq !== loadSeqRef.current ||
                sessionIdRef.current !== turn.sessionId || streamingMsgIdRef.current) return;
            setMessages((prev) => mergeRecoveredSessionMessages(prev, remote, turn.placeholderId) ?? prev);
            void refreshSessions();
          })
          .catch(() => {});
      };

      ws.onmessage = (event) => {
        if (disposed || wsRef.current !== ws || typeof event.data !== 'string') return;
        let frame: TutorWSFrame;
        try {
          frame = JSON.parse(event.data) as TutorWSFrame;
        } catch {
          return;
        }

        if (!streamingMsgIdRef.current || !frame || frame.type === 'worker.availability') return;
        if (!matchesTutorRequest(frame, clientMsgIdRef.current, taskIdRef.current)) {
          if (frame.type === 'task.error' && frame.code === 'INVALID_FRAME'
              && !taskIdRef.current && !frame.task_id && !frame.client_msg_id) {
            failPendingStream('这条提问发送失败，可以重新编辑后发送。', frame.code);
          }
          return;
        }
        clearSendAckTimer();

        if (frame.session_id && frame.task_id && !sessionIdRef.current) {
          sessionIdRef.current = frame.session_id;
          setSessionId(frame.session_id);
          setSessionMode(pendingModeRef.current);
        }
        if (frame.task_id && !taskIdRef.current) {
          taskIdRef.current = frame.task_id;
          setActiveTaskId(frame.task_id);
        }

        switch (frame.type) {
          case 'task.status': {
            if (frame.status === 'queued') {
              setStatusBanner(`正在排队 · 第 ${frame.queue_pos ?? 1} 位`);
            } else if (frame.status === 'cancelled') {
              const targetId = streamingMsgIdRef.current;
              flushPendingDeltas();
              clearPendingStream();
              if (targetId) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === targetId ? { ...m, status: 'cancelled' } : m)),
                );
              }
            } else if (frame.status === 'dispatched') {
              setStatusBanner('正在准备解答…');
            } else if (frame.detail) {
              setStatusBanner(frame.detail.replace(/\.{3}$/, '…'));
            }
            break;
          }
          case 'task.delta': {
            setStatusBanner('');
            const delta = frame.delta ?? '';
            if (!delta) break;
            // Strictly deduplicate by seq so reconnects or duplicate socket frames never repeat text.
            const isFirstDelta = lastDeltaSeqRef.current === 0;
            if (typeof frame.seq === 'number' && frame.seq > 0) {
              if (frame.seq <= lastDeltaSeqRef.current) break;
              lastDeltaSeqRef.current = frame.seq;
            }
            const targetId = streamingMsgIdRef.current;
            if (targetId) {
              if (pendingDeltaRef.current.msgId === targetId) {
                pendingDeltaRef.current.text += delta;
              } else {
                pendingDeltaRef.current = { msgId: targetId, text: delta };
              }
              if (isFirstDelta) {
                flushPendingDeltas();
              } else if (!deltaFlushTimerRef.current) {
                deltaFlushTimerRef.current = setTimeout(flushPendingDeltas, 75);
              }
            }
            break;
          }
          case 'task.attachment': {
            const targetId = streamingMsgIdRef.current;
            if (targetId && frame.url) {
              flushPendingDeltas();
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        attachments: [...m.attachments, { kind: frame.kind ?? 'image', url: frame.url! }],
                      }
                    : m,
                ),
              );
            }
            break;
          }
          case 'task.done': {
            const targetId = streamingMsgIdRef.current;
            flushPendingDeltas();
            clearPendingStream();
            followSettleUntilRef.current = Date.now() + 600;
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        // Preserve localKey so FlatList never unmounts/remounts the WebView (eliminates end-of-stream jump).
                        localKey: m.localKey ?? m.id,
                        id: frame.message_id || m.id,
                        content: frame.content && frame.content.length > 0 ? frame.content : m.content,
                        status: 'completed',
                      }
                    : m,
                ),
              );
            }
            void refreshSessions();
            break;
          }
          case 'task.error': {
            const code = frame.code || 'UNKNOWN';
            failPendingStream(tutorFailureMessage(code), code);
            if (frame.task_id) void refreshSessions();
            break;
          }
        }
      };

      ws.onclose = () => {
        if (disposed || wsRef.current !== ws) return;
        wsRef.current = null;
        interruptStream();
        const delay = Math.min(1000 * 2 ** attempt, 15000);
        attempt++;
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // onclose handles reconnect cleanly.
      };
    };

    connect();
    void refreshSessions();

    let lastAppState = AppState.currentState;
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (disposed) return;
      if (lastAppState !== 'active' && nextState === 'active') {
        if (streamingMsgIdRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
          lastAppState = nextState;
          return;
        }
        attempt = 0;
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        const old = wsRef.current;
        wsRef.current = null;
        if (old) {
          old.onopen = null;
          old.onmessage = null;
          old.onclose = null;
          old.onerror = null;
          try {
            old.close();
          } catch {
            // Ignore close errors on dead socket.
          }
        }
        interruptStream();
        connect();
      }
      lastAppState = nextState;
    });

    return () => {
      disposed = true;
      appStateSub.remove();
      clearSendAckTimer();
      clearDeltaBuffer();
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [base, token, refreshSessions, clearSendAckTimer, clearDeltaBuffer, flushPendingDeltas, clearPendingStream, failPendingStream]);

  const processAndUploadImage = useCallback(
    async (rawUri: string) => {
      if (!token) return;
      const itemId = makeId('img');
      setPendingImages((prev) => [...prev, { id: itemId, localUri: rawUri, uploading: true }]);
      setComposerNotice('');

      try {
        const presign = await presignTutorImageUpload(base, token, 'image/jpeg', 0);
        await uploadImageToOSS(presign.uploadUrl, rawUri, presign.contentType);
        setPendingImages((prev) =>
          prev.map((img) =>
            img.id === itemId
              ? { ...img, localUri: rawUri, viewUrl: presign.viewUrl, uploading: false }
              : img,
          ),
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : '图片上传失败';
        setPendingImages((prev) =>
          prev.map((img) => (img.id === itemId ? { ...img, uploading: false, error: msg } : img)),
        );
        console.warn('[tutor] image upload failed');
      }
    },
    [base, token],
  );

  const pickImage = useCallback(
    async (source: 'camera' | 'library') => {
      setPlusMenuOpen(false);
      if (pendingImages.length >= 4) {
        Alert.alert('提示', '单次提问最多附带 4 张图片');
        return;
      }
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相机权限', '请在系统设置中允许竹简访问相机来拍摄题目。');
          return;
        }
        const res = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          quality: 0.72,
        });
        const asset = !res.canceled ? res.assets[0] : undefined;
        if (asset?.uri) {
          const next: CropSourceImage = { uri: asset.uri, width: asset.width, height: asset.height };
          if (Platform.OS === 'ios') {
            setTimeout(() => setCropCandidate(next), 120);
          } else {
            setCropCandidate(next);
          }
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相册权限', '请在系统设置中允许竹简访问相册来选择题目图片。');
          return;
        }
        const res = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.72,
        });
        const asset = !res.canceled ? res.assets[0] : undefined;
        if (asset?.uri) {
          const next: CropSourceImage = { uri: asset.uri, width: asset.width, height: asset.height };
          if (Platform.OS === 'ios') {
            setTimeout(() => setCropCandidate(next), 120);
          } else {
            setCropCandidate(next);
          }
        }
      }
    },
    [pendingImages.length],
  );

  const handleSend = useCallback(
    (overrideText?: string) => {
      if (streamingMsgIdRef.current) return;
      const text = (overrideText ?? inputText).trim();
      const uploadedUrls = pendingImages
        .filter((img) => !img.uploading && img.viewUrl)
        .map((img) => img.viewUrl!);

      if (pendingImages.some((img) => img.uploading)) {
        setComposerNotice('图片上传完成后就可以发送。');
        return;
      }
      if (pendingImages.some((img) => img.error)) return;
      if (!text && uploadedUrls.length === 0) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        setComposerNotice('正在重新连接答疑，稍等片刻再发送。');
        return;
      }

      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      // A late history response must never overwrite a newer turn.
      loadSeqRef.current += 1;
      listTransition.set(1);
      const clientMsgId = makeId('cmsg');
      const userMsgId = makeId('u');
      const assistantPlaceholderId = makeId('a');
      streamingMsgIdRef.current = assistantPlaceholderId;
      clientMsgIdRef.current = clientMsgId;
      pendingModeRef.current = mode;
      lastDeltaSeqRef.current = 0;

      const now = Math.floor(Date.now() / 1000);
      setMountedCount((prev) => prev + 2);
      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          localKey: userMsgId,
          role: 'user',
          content: text,
          images: uploadedUrls,
          attachments: [],
          mode,
          status: 'completed',
          feedback: 0,
          createdAt: now,
        },
        {
          id: assistantPlaceholderId,
          replyToId: userMsgId,
          localKey: assistantPlaceholderId,
          role: 'assistant',
          content: '',
          images: [],
          attachments: [],
          mode,
          status: 'streaming',
          feedback: 0,
          createdAt: now,
        },
      ]);

      setInputText('');
      setInputFocused(false);
      setPendingImages([]);
      setPlusMenuOpen(false);
      setModeMenuOpen(false);
      setErrorBanner('');
      setComposerNotice('');
      setStatusBanner('正在发送问题…');
      setStreamingStartedAt(Date.now());
      Keyboard.dismiss();

      try {
        ws.send(
          JSON.stringify({
            type: 'chat.send',
            client_msg_id: clientMsgId,
            session_id: sessionIdRef.current || undefined,
            mode,
            text,
            images: uploadedUrls,
          }),
        );
      } catch {
        failPendingStream('这条提问发送失败，可以重新编辑后发送。', 'CLIENT_SEND_FAILED');
        ws.close();
        return;
      }

      followSettleUntilRef.current = Date.now() + 1500;
      resumeScrollFollow();
      scrollToBottom();
      clearSendAckTimer();
      sendAckTimerRef.current = setTimeout(() => {
        if (streamingMsgIdRef.current === assistantPlaceholderId) {
          failPendingStream('暂未收到答疑服务确认，可以稍后重新发送。', 'CLIENT_ACK_TIMEOUT');
          ws.close();
        }
      }, 10_000);
    },
    [
      inputText,
      pendingImages,
      listTransition,
      mode,
      resumeScrollFollow,
      scrollToBottom,
      clearSendAckTimer,
      failPendingStream,
    ],
  );

  const handleCancel = useCallback(() => {
    if (!activeTaskId || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    try {
      wsRef.current.send(JSON.stringify({ type: 'chat.cancel', task_id: activeTaskId }));
    } catch {
      failPendingStream('答疑连接中断了，可以稍后重新发送。', 'CLIENT_DISCONNECTED');
      wsRef.current?.close();
    }
  }, [activeTaskId, failPendingStream]);

  const restoreQuestionRef = useRef<(question: TutorMessageItem) => void>(() => {});
  restoreQuestionRef.current = (question: TutorMessageItem) => {
    if (streamingMsgIdRef.current || inputText.trim() || pendingImages.length) return;
    setInputText(question.content);
    setPendingImages(question.images.map((url) => ({
      id: makeId('img'),
      localUri: url,
      viewUrl: url,
      uploading: false,
    })));
    setComposerNotice('');
  };
  const handleRestoreQuestion = useCallback((question: TutorMessageItem) => {
    restoreQuestionRef.current(question);
  }, []);

  const handleCopyMessage = useCallback(async (item: TutorMessageItem) => {
    if (!item.content) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await Clipboard.setStringAsync(item.content);
      setCopiedMsgId(item.id);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        setCopiedMsgId((prev) => (prev === item.id ? '' : prev));
      }, 1500);
    } catch {
      // Ignore clipboard write errors.
    }
  }, []);

  const handleFeedback = useCallback(
    async (item: TutorMessageItem, rating: 1 | -1) => {
      if (!token || !item.id || item.status === 'streaming') return;
      const next: -1 | 0 | 1 = item.feedback === rating ? 0 : rating;
      void Haptics.selectionAsync().catch(() => {});
      setMessages((prev) => prev.map((m) => (m.id === item.id ? { ...m, feedback: next } : m)));
      try {
        await submitTutorFeedback(base, token, item.id, next);
      } catch {
        setMessages((prev) =>
          prev.map((m) => (m.id === item.id ? { ...m, feedback: item.feedback } : m)),
        );
      }
    },
    [base, token],
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      if (!token) return;
      try {
        await deleteTutorSession(base, token, id);
        sessionMessagesCache.delete(`${base}|${userId}|${id}`);
        patchSessionLists((prev) => prev.filter((s) => s.id !== id));
        if (sessionIdRef.current === id) {
          startNewChat();
        }
      } catch (e) {
        Alert.alert('删除失败', e instanceof Error ? e.message : '请稍后重试');
      }
    },
    [base, userId, token, startNewChat, patchSessionLists],
  );

  const handleTogglePinSession = useCallback(
    async (item: TutorSessionItem) => {
      if (!token) return;
      const nextPinned = !item.pinned;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setContextSession(null);
      const optimisticPinnedAt = nextPinned ? Math.floor(Date.now() / 1000) : 0;
      patchSessionLists((prev) =>
        sortSessions(
          prev.map((s) =>
            s.id === item.id ? { ...s, pinned: nextPinned, pinnedAt: optimisticPinnedAt } : s,
          ),
        ),
      );
      try {
        const updated = await updateTutorSession(base, token, item.id, { pinned: nextPinned });
        patchSessionLists((prev) =>
          sortSessions(
            prev.map((s) =>
              s.id === item.id
                ? { ...s, pinned: updated.pinned, pinnedAt: updated.pinnedAt }
                : s,
            ),
          ),
        );
      } catch (e) {
        // Roll back optimistic state and tell the user (drawer covers the error banner).
        patchSessionLists((prev) =>
          sortSessions(
            prev.map((s) =>
              s.id === item.id ? { ...s, pinned: item.pinned, pinnedAt: item.pinnedAt } : s,
            ),
          ),
        );
        Alert.alert(
          nextPinned ? '置顶失败' : '取消置顶失败',
          e instanceof Error ? e.message : '请稍后重试',
        );
      }
    },
    [base, token, patchSessionLists],
  );

  const handleConfirmRename = useCallback(async () => {
    if (!token || !renameTarget) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      Alert.alert('提示', '会话名称不能为空');
      return;
    }
    setRenaming(true);
    try {
      const updated = await updateTutorSession(base, token, renameTarget.id, { title: trimmed });
      patchSessionLists((prev) =>
        prev.map((s) => (s.id === renameTarget.id ? { ...s, title: updated.title } : s)),
      );
      setRenameTarget(null);
      setRenameDraft('');
    } catch (e) {
      Alert.alert('重命名失败', e instanceof Error ? e.message : '请稍后重试');
    } finally {
      setRenaming(false);
    }
  }, [base, token, renameTarget, renameDraft, patchSessionLists]);

  // Debounced server-side search over session titles and message content.
  useEffect(() => {
    if (!trimmedQuery || !token) {
      searchSeqRef.current += 1;
      setSearchResults(null);
      setSearching(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    const timer = setTimeout(() => {
      fetchTutorSessions(base, token, trimmedQuery)
        .then((list) => {
          if (searchSeqRef.current === seq) setSearchResults(sortSessions(list));
        })
        .catch(() => {
          // Fall back to local title matching if the network request fails.
          if (searchSeqRef.current === seq) {
            const needle = trimmedQuery.toLowerCase();
            setSearchResults(sessions.filter((s) => resolveTutorSessionTitle(s).toLowerCase().includes(needle)));
          }
        })
        .finally(() => {
          if (searchSeqRef.current === seq) setSearching(false);
        });
    }, 280);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmedQuery, base, token]);

  // Clear the search box once the drawer has fully closed.
  useEffect(() => {
    if (!drawerInteractive) setDrawerQuery('');
  }, [drawerInteractive]);

  const openSessionContextMenu = useCallback(
    (item: TutorSessionItem) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      const seq = ++contextPreviewSeqRef.current;
      setContextSession(item);
      setContextPreviewMessages([]);
      setContextPreviewLoading(true);
      if (!token) {
        setContextPreviewLoading(false);
        return;
      }
      void fetchTutorMessages(base, token, item.id)
        .then(({ messages: list }) => {
          if (contextPreviewSeqRef.current === seq) setContextPreviewMessages(list);
        })
        .catch(() => {
          // Fallback to item.preview already displayed.
        })
        .finally(() => {
          if (contextPreviewSeqRef.current === seq) setContextPreviewLoading(false);
        });
    },
    [base, token],
  );

  const confirmDeleteFromContext = useCallback(
    (item: TutorSessionItem) => {
      setContextSession(null);
      Alert.alert('删除会话', `确定要删除「${resolveTutorSessionTitle(item)}」吗？`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
            void handleDeleteSession(item.id);
          },
        },
      ]);
    },
    [handleDeleteSession],
  );

  const hiddenOlderCountRef = useRef(0);
  useEffect(() => {
    loadingOlderRef.current = false;
  }, [messages.length, mountedCount, sessionId]);

  const handleListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = e.nativeEvent.contentOffset.y;
    scrollOffsetRef.current = offsetY;
    const wasPaused = scrollFollow.paused;
    scrollFollow.scroll(getTutorScrollPosition(e));
    if (wasPaused !== scrollFollow.paused) setShowScrollToBottom(scrollFollow.paused);
    // Progressively mount older history as the user nears the top, and never unmount it.
    if (
      !loadingHistory && canTriggerLoadOlderBatch({
        hiddenOlderCount: hiddenOlderCountRef.current,
        offsetY,
        inFlight: loadingOlderRef.current,
      })
    ) {
      loadingOlderRef.current = true;
      setMountedCount((prev) => prev + LOAD_MORE_STEP);
    }
  }, [scrollFollow, loadingHistory]);

  const handleListScrollEndDrag = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const position = getTutorScrollPosition(e);
    const destination = e.nativeEvent.targetContentOffset?.y;
    const velocityY = e.nativeEvent.velocity?.y ?? 0;
    const expectsMomentum =
      Platform.OS === 'ios'
        ? (destination != null && Math.abs(destination - position.offset) > 2) ||
          position.offset > position.bottomOffset + 1
        : Math.abs(velocityY) > 0.05;
    scrollOffsetRef.current = position.offset;
    scrollFollow.endDrag(position, expectsMomentum);
    setShowScrollToBottom(scrollFollow.paused);
    if (scrollFollow.takePendingLayout()) scrollToBottom();
  }, [scrollFollow, scrollToBottom]);

  const handleListMomentumEnd = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
    scrollFollow.endMomentum(getTutorScrollPosition(e));
    setShowScrollToBottom(scrollFollow.paused);
    if (scrollFollow.takePendingLayout()) scrollToBottom();
  }, [scrollFollow, scrollToBottom]);

  const handleDrawerDragStart = useCallback(
    (openingFromClosed: boolean) => {
      Keyboard.dismiss();
      setPlusMenuOpen(false);
      setModeMenuOpen(false);
      if (openingFromClosed) {
        void refreshSessions();
      }
    },
    [refreshSessions],
  );

  const triggerDrawerCloseHaptic = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, []);

  const drawerPanGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!contextSession && !renameTarget && !cropCandidate)
        .activeOffsetX([-12, 12])
        .failOffsetY([-14, 14])
        .onStart(() => {
          cancelAnimation(drawerProgress);
          dragStartProgress.set(drawerProgress.get());
          dragStartedNotified.set(false);
        })
        .onUpdate((e) => {
          const start = dragStartProgress.get();
          const next = Math.max(0, Math.min(1, start + e.translationX / drawerWidth));
          drawerProgress.set(next);
          if (!dragStartedNotified.get() && (next > 0.004 || start > 0.004)) {
            dragStartedNotified.set(true);
            scheduleOnRN(handleDrawerDragStart, start <= 0.004);
          }
        })
        .onEnd((e) => {
          if (!dragStartedNotified.get()) return;
          const current = drawerProgress.get();
          const shouldOpen =
            e.velocityX > 420
              ? true
              : e.velocityX < -420
                ? false
                : current > 0.35;
          drawerProgress.set(
            withSpring(shouldOpen ? 1 : 0, {
              duration: 300,
              dampingRatio: 0.9,
              velocity: e.velocityX / drawerWidth,
              overshootClamping: true,
              reduceMotion: ReduceMotion.System,
            }),
          );
          if (!shouldOpen && dragStartProgress.get() >= 0.5) {
            scheduleOnRN(triggerDrawerCloseHaptic);
          }
        }),
    [
      contextSession,
      renameTarget,
      cropCandidate,
      drawerWidth,
      drawerProgress,
      dragStartProgress,
      dragStartedNotified,
      handleDrawerDragStart,
      triggerDrawerCloseHaptic,
    ],
  );

  const keyboardOpen = keyboardHeight > 0;
  const composerBottomPadding = keyboardOpen
    ? Platform.OS === 'ios'
      ? keyboardHeight + 8
      : keyboardHeight + Math.max(20, insets.bottom + 10)
    : bottomDockReserve;

  if (!token) {
    return (
      <View style={[styles.guestWrap, { paddingHorizontal: isPhone ? 20 : 32, paddingTop: insets.top }]}>
        <View style={[styles.guestCard, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
          <View style={[styles.guestIcon, { backgroundColor: theme.subjectChineseBg }]}>
            <FlatIcon name="sparkles" size={26} color={theme.subjectChinese} />
          </View>
          <Text style={[styles.guestTitle, { color: theme.textPrimary }]}>登录账号使用 AI 答疑</Text>
          <Text style={[styles.guestDesc, { color: theme.textSecondary }]}>
            支持拍照问初高中各科题目、启发式一步步引导与公式清晰排版。登录后自动同步你的历史答疑记录。
          </Text>
          <TactilePressable
            accessibilityRole="button"
            onPress={onOpenLogin}
            style={[styles.guestBtn, { backgroundColor: theme.subjectChinese }]}
          >
            <Text style={styles.guestBtnText}>前往登录</Text>
          </TactilePressable>
        </View>
      </View>
    );
  }

  const isBusy = Boolean(activeTaskId) || Boolean(streamingMsgIdRef.current);
  const modeLocked = Boolean(sessionId) || isBusy;
  const imageUploadFailed = pendingImages.some((img) => img.error);
  const canSend = !loadingHistory && !imageUploadFailed && Boolean(inputText.trim() || pendingImages.some((p) => p.viewUrl));
  const composerExpanded =
    keyboardOpen || inputFocused || inputText.length > 0 || pendingImages.length > 0;
  const composerOverlayHeight =
    composerBottomPadding + (composerExpanded ? 114 : 62) + (pendingImages.length > 0 ? 66 : 0)
    + (composerNotice || imageUploadFailed ? 44 : 0);
  const baseComposerHeight =
    bottomDockReserve + (composerExpanded ? 114 : 62) + (pendingImages.length > 0 ? 66 : 0)
    + (composerNotice || imageUploadFailed ? 44 : 0);
  const closedComposerExpanded = inputText.length > 0 || pendingImages.length > 0;
  const closedComposerHeight =
    bottomDockReserve + (closedComposerExpanded ? 114 : 62) + (pendingImages.length > 0 ? 66 : 0)
    + (composerNotice || imageUploadFailed ? 44 : 0);
  const effectiveListPaddingBottom = Math.max(composerOverlayHeight + 28, listPaddingFloor);
  const listHorizontalPadding = isPhone ? 16 : 28;
  const replyLayoutWidth = Math.max(0, listWidth - 2 * (listHorizontalPadding + replyHorizontalPadding));
  effectiveListPaddingRef.current = effectiveListPaddingBottom;
  nextClosedPaddingRef.current = closedComposerHeight + 28;
  const hiddenOlderCount = Math.max(0, messages.length - mountedCount);
  hiddenOlderCountRef.current = hiddenOlderCount;
  const mountedMessages = hiddenOlderCount > 0 ? messages.slice(hiddenOlderCount) : messages;
  const canRetryInComposer = !isBusy && !inputText.trim() && pendingImages.length === 0;

  return (
    <GestureDetector gesture={drawerPanGesture}>
      <View style={styles.root}>
        {/* Main Chat Pane — pushes right 1:1 with finger like ChatGPT iOS */}
        <Animated.View style={[styles.mainPane, mainPaneAnimStyle]}>
        {/* Full-screen Edge-to-Edge Messages List with smooth session-switch fade */}
        <Animated.View style={[styles.fullList, listTransitionAnimStyle]}>
        <MathMarkdownPrewarmer
          messages={messages}
          theme={theme}
          layoutWidth={replyLayoutWidth}
          active={active}
          paused={isBusy || Boolean(loadingHistory)}
          heightCache={replyHeights}
          htmlCache={replyHtmls}
        />
        <Animated.ScrollView
          ref={listRef}
          pointerEvents={loadingHistory ? 'none' : 'auto'}
          accessibilityElementsHidden={Boolean(loadingHistory)}
          importantForAccessibility={loadingHistory ? 'no-hide-descendants' : 'auto'}
          style={styles.fullList}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          maintainVisibleContentPosition={historyScrollAnchor}
          scrollEventThrottle={16}
          onScroll={handleListScroll}
          // Android can cancel a fling on touch without emitting onMomentumScrollEnd.
          onTouchStart={() => scrollFollow.interruptMomentum()}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setListWidth((prev) => (Math.abs(prev - width) > 0.5 ? width : prev));
            if (listHeightRef.current === height) return;
            listHeightRef.current = height;
            if (!loadingHistory && messages.length > 0 && (Boolean(streamingMsgIdRef.current) || Date.now() < followSettleUntilRef.current)) {
              scrollToBottom();
            }
          }}
          onContentSizeChange={(_w, h) => {
            if (contentHeightRef.current === h) return;
            contentHeightRef.current = h;
            if (loadingHistory || messages.length === 0) return;
            const now = Date.now();
            const animateOpening = !reduceMotionRef.current && now < kbOpeningUntilRef.current;
            const shouldAutoFollow =
              Boolean(streamingMsgIdRef.current) ||
              now < kbOpeningUntilRef.current ||
              now < followSettleUntilRef.current;
            if (shouldAutoFollow) {
              scrollToBottom(animateOpening);
            }
          }}
          onScrollBeginDrag={(e) => {
            kbOpeningUntilRef.current = 0;
            followSettleUntilRef.current = 0;
            cancelKeyboardScrollSync();
            scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
            scrollFollow.beginDrag(getTutorScrollPosition(e));
            if (plusMenuOpen) setPlusMenuOpen(false);
            if (modeMenuOpen) setModeMenuOpen(false);
          }}
          onScrollEndDrag={handleListScrollEndDrag}
          onMomentumScrollBegin={() => scrollFollow.beginMomentum()}
          onMomentumScrollEnd={handleListMomentumEnd}
          contentContainerStyle={[
            styles.listContent,
            {
              paddingHorizontal: listHorizontalPadding,
              paddingTop: insets.top + 62,
              paddingBottom: effectiveListPaddingBottom,
            },
          ]}
        >
          {mountedMessages.length === 0 ? (
            <Pressable
              style={styles.emptyWrap}
              onPress={() => {
                setPlusMenuOpen(false);
                setModeMenuOpen(false);
                Keyboard.dismiss();
              }}
            >
              <Text style={[styles.greetingTitle, { color: theme.textPrimary }]}>
                {getTimeGreeting()}
              </Text>
              <Text style={[styles.greetingSub, { color: theme.textSecondary }]}>
                有什么题目想一起看看？
              </Text>
            </Pressable>
          ) : (
            mountedMessages.map((item) => {
              const isStreamingThis = item.status === 'streaming';
              const retryQuestion =
                item.replyToId && item.failureMessage && canRetryInComposer
                  ? messages.find((message) => message.id === item.replyToId)
                  : undefined;
              return (
                <TutorMessageRow
                  key={item.localKey ?? item.id}
                  item={item}
                  theme={theme}
                  replyLayoutWidth={replyLayoutWidth}
                  replyHeights={replyHeights}
                  replyHtmls={replyHtmls}
                  active={active}
                  isCopied={copiedMsgId === item.id}
                  streamingStatusBanner={isStreamingThis ? statusBanner : ''}
                  streamingStartedAt={isStreamingThis ? streamingStartedAt : 0}
                  retryQuestion={retryQuestion}
                  onReplyReady={onReplyReady}
                  onPreviewImage={setPreviewImageUrl}
                  onCopy={handleCopyMessage}
                  onFeedback={handleFeedback}
                  onRestoreQuestion={handleRestoreQuestion}
                />
              );
            })
          )}
        </Animated.ScrollView>
        </Animated.View>

        {loadingHistory ? (
          <View
            accessible
            accessibilityLabel="正在加载聊天记录"
            accessibilityState={{ busy: true }}
            style={[StyleSheet.absoluteFill, {
              backgroundColor: theme.bgPaper,
              paddingHorizontal: listHorizontalPadding,
              paddingTop: insets.top + 76,
              paddingBottom: effectiveListPaddingBottom,
              overflow: 'hidden',
              gap: 32,
            }]}
          >
            {[0, 1].map((turn) => (
              <View key={turn} style={{ gap: 14 }}>
                <View style={{
                  alignSelf: 'flex-end', width: turn ? '46%' : '62%', height: 46,
                  backgroundColor: theme.subjectChineseBg, borderRadius: 18, marginBottom: 10,
                }} />
                {(['92%', '78%', '86%', '48%'] as const).map((width) => (
                  <View key={width} style={{ height: 13, width, borderRadius: 7, backgroundColor: theme.bgInset }} />
                ))}
              </View>
            ))}
          </View>
        ) : null}

        {/* Smooth Top Gradient Scrim: fades cleanly above the floating action buttons */}
        <View
          pointerEvents="none"
          style={[styles.topGradientWrap, { height: insets.top + 28 }]}
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="tutorTopFade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={theme.bgPaper} stopOpacity="1" />
                <Stop offset="0.55" stopColor={theme.bgPaper} stopOpacity="0.88" />
                <Stop offset="0.82" stopColor={theme.bgPaper} stopOpacity="0.32" />
                <Stop offset="1" stopColor={theme.bgPaper} stopOpacity="0" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#tutorTopFade)" />
          </Svg>
        </View>

        {/* Bottom Gradient Scrim: fades smoothly back in as composer settles into the dock */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.bottomGradientWrap,
            bottomGradientAnimStyle,
            { height: bottomDockReserve + 62 },
          ]}
        >
          <Svg width="100%" height="100%">
            <Defs>
              <LinearGradient id="tutorBottomFade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={theme.bgPaper} stopOpacity="0" />
                <Stop offset="0.22" stopColor={theme.bgPaper} stopOpacity="0.45" />
                <Stop offset="0.40" stopColor={theme.bgPaper} stopOpacity="1" />
                <Stop offset="1" stopColor={theme.bgPaper} stopOpacity="1" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#tutorBottomFade)" />
          </Svg>
        </Animated.View>

        {/* Floating Minimal Top Bar */}
        <View
          pointerEvents="box-none"
          style={[
            styles.floatingHeader,
            {
              paddingTop: insets.top + 8,
              paddingHorizontal: isPhone ? 16 : 28,
            },
          ]}
        >
          <TactilePressable
            onPress={openDrawer}
            style={[
              styles.circleBtn,
              { backgroundColor: theme.bgSurface, borderColor: theme.border },
            ]}
          >
            <FlatIcon name="menu" size={19} color={theme.textPrimary} />
          </TactilePressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sessionId ? `会话模式，${getModeTitle(mode)}，已锁定` : `会话模式，${getModeTitle(mode)}`}
            accessibilityHint={sessionId ? '新建会话后可以选择其他模式' : undefined}
            accessibilityState={{ disabled: modeLocked, expanded: modeMenuOpen }}
            disabled={modeLocked}
            onPress={() => {
              if (sessionIdRef.current || streamingMsgIdRef.current) return;
              void Haptics.selectionAsync().catch(() => {});
              setPlusMenuOpen(false);
              setModeMenuOpen((open) => !open);
            }}
            style={({ pressed }) => [
              styles.headerModeBtn,
              {
                backgroundColor: pressed || modeMenuOpen ? theme.bgSubtle : theme.bgSurface,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[styles.headerModeText, { color: theme.textSecondary }]}>
              {getModeTitle(mode)}
            </Text>
            {sessionId ? (
              <FlatIcon name="lock" size={13} color={theme.textSecondary} />
            ) : !modeLocked ? (
              <View style={styles.modeChevron}>
                <FlatIcon name="chevronRight" size={13} color={theme.textMuted} />
              </View>
            ) : null}
          </Pressable>

          {messages.length > 0 ? (
            <TactilePressable
              onPress={startNewChat}
              accessibilityLabel="新建会话"
              disabled={!sessionId && isBusy}
              style={[
                styles.circleBtn,
                { backgroundColor: theme.bgSurface, borderColor: theme.border },
              ]}
            >
              <FlatIcon name="plus" size={19} color={theme.textPrimary} />
            </TactilePressable>
          ) : (
            <View style={{ width: 42 }} />
          )}
        </View>

        {/* Floating Error Banner */}
        {errorBanner ? (
          <View
            style={[
              styles.floatingBanner,
              {
                top: insets.top + 58,
                backgroundColor: theme.stateForgotBg,
                borderColor: theme.stateForgotBorder,
              },
            ]}
          >
            <Text style={[styles.bannerText, { color: theme.stateForgot }]}>{errorBanner}</Text>
            <Pressable onPress={() => setErrorBanner('')} hitSlop={8}>
              <FlatIcon name="close" size={15} color={theme.stateForgot} />
            </Pressable>
          </View>
        ) : null}

        {/* Floating Scroll-to-Bottom Button (appears when scrolled up) */}
        <Animated.View
          pointerEvents={showScrollToBottom ? 'auto' : 'none'}
          style={[
            styles.scrollBottomWrap,
            scrollBtnAnimStyle,
            { bottom: baseComposerHeight - 4 },
          ]}
        >
          <TactilePressable
            accessibilityLabel="滚动到底部"
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              followSettleUntilRef.current = Date.now() + 800;
              resumeScrollFollow();
              scrollToBottom(true);
            }}
            style={[
              styles.scrollBottomBtn,
              {
                backgroundColor: isDark ? 'rgba(30, 32, 31, 0.72)' : 'rgba(255, 255, 255, 0.76)',
                borderColor: theme.border,
              },
            ]}
          >
            {Platform.OS === 'ios' ? (
              <BlurView
                pointerEvents="none"
                intensity={32}
                tint={isDark ? 'dark' : 'light'}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            <FlatIcon name="arrowDown" size={18} color={theme.textPrimary} />
          </TactilePressable>
        </Animated.View>

        {/* Floating Composer Area — lifts smoothly on UI thread with keyboard */}
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.floatingComposerWrap,
            composerLiftStyle,
            {
              paddingHorizontal: isPhone ? 14 : 24,
              paddingBottom: bottomDockReserve,
            },
          ]}
        >
        {composerNotice || imageUploadFailed ? (
          <Text accessibilityLiveRegion="polite" style={[styles.composerNotice, { color: theme.textSecondary, backgroundColor: theme.bgSurface }]}>
            {imageUploadFailed ? '有图片上传失败，请移除后重新添加。' : composerNotice}
          </Text>
        ) : null}

        {/* Pending Uploaded Image Thumbnails */}
        {pendingImages.length > 0 ? (
          <View style={styles.pendingStrip}>
            {pendingImages.map((img) => (
              <View key={img.id} style={styles.pendingThumbWrap}>
                <Image source={{ uri: img.localUri }} style={styles.pendingThumb} />
                {img.uploading ? (
                  <View style={styles.pendingOverlay}>
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  </View>
                ) : null}
                <Pressable
                  onPress={() => setPendingImages((prev) => prev.filter((p) => p.id !== img.id))}
                  style={styles.pendingRemove}
                  hitSlop={6}
                >
                  <FlatIcon name="close" size={12} color="#FFFFFF" />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}

        {/* Single persistent multiline TextInput: frosted-glass narrow pill when idle, expands to 2-row card on focus/keyboard */}
        <View
          style={[
            composerExpanded ? styles.composerCardShadow : styles.composerPillShadow,
          ]}
        >
          <View
            style={[
              composerExpanded ? styles.composerCard : styles.composerPill,
              {
                backgroundColor:
                  Platform.OS === 'ios'
                    ? isDark
                      ? 'rgba(30, 32, 31, 0.72)'
                      : 'rgba(255, 255, 255, 0.72)'
                    : theme.bgSurface,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            {Platform.OS === 'ios' ? (
              <BlurView
                pointerEvents="none"
                intensity={46}
                tint={isDark ? 'dark' : 'light'}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            <View style={composerExpanded ? styles.inputRowExpanded : styles.inputRowCompact}>
            {!composerExpanded ? (
              <Pressable
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setModeMenuOpen(false);
                  setPlusMenuOpen((v) => !v);
                }}
                style={styles.plusBtn}
                hitSlop={8}
                disabled={isBusy}
              >
                <FlatIcon
                  name="plus"
                  size={21}
                  color={isBusy ? theme.textMuted : theme.textPrimary}
                />
              </Pressable>
            ) : null}

            <TextInput
              key="tutor-main-input"
              value={inputText}
              onChangeText={setInputText}
              onFocus={() => {
                setInputFocused(true);
                setPlusMenuOpen(false);
                setModeMenuOpen(false);
              }}
              onBlur={() => setInputFocused(false)}
              placeholder="有问题，随便问"
              placeholderTextColor={theme.textMuted}
              multiline
              scrollEnabled={composerExpanded}
              maxLength={4000}
              style={[
                composerExpanded ? styles.expandedInput : styles.pillInput,
                { color: theme.textPrimary },
              ]}
              editable={!isBusy}
            />

            {!composerExpanded && isBusy ? (
              <TactilePressable
                onPress={handleCancel}
                style={[styles.sendBtn, { backgroundColor: theme.stateForgot }]}
              >
                <FlatIcon name="stop" size={13} color="#FFFFFF" />
              </TactilePressable>
            ) : null}
          </View>

          {composerExpanded ? (
            <View style={styles.composerBottomRow}>
              <View style={styles.composerLeftActions}>
                <Pressable
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setModeMenuOpen(false);
                    setPlusMenuOpen((v) => !v);
                  }}
                  style={styles.plusBtn}
                  hitSlop={8}
                  disabled={isBusy}
                >
                  <FlatIcon
                    name="plus"
                    size={21}
                    color={isBusy ? theme.textMuted : theme.textPrimary}
                  />
                </Pressable>
              </View>

              {isBusy ? (
                <TactilePressable
                  onPress={handleCancel}
                  style={[styles.sendBtn, { backgroundColor: theme.stateForgot }]}
                >
                  <FlatIcon name="stop" size={13} color="#FFFFFF" />
                </TactilePressable>
              ) : (
                <TactilePressable
                  onPress={() => handleSend()}
                  disabled={!canSend}
                  style={[
                    styles.sendBtn,
                    { backgroundColor: canSend ? theme.subjectChinese : theme.bgSubtle },
                  ]}
                >
                  <FlatIcon name="send" size={15} color={canSend ? '#FFFFFF' : theme.textMuted} />
                </TactilePressable>
              )}
            </View>
          ) : null}
          </View>
        </View>
        </Animated.View>

      {/* Transparent Dismiss Layer for Floating Popovers */}
      {plusMenuOpen || modeMenuOpen ? (
        <Pressable
          style={styles.popoverBackdrop}
          onPress={() => {
            setPlusMenuOpen(false);
            setModeMenuOpen(false);
          }}
        />
      ) : null}

      {/* Floating "+" Attachment Popover — UI-thread spring, zero layout shift */}
      <Animated.View
        pointerEvents={plusMenuOpen ? 'auto' : 'none'}
        style={[
          styles.plusPopover,
          plusPopoverAnimStyle,
          {
            left: isPhone ? 14 : 24,
            bottom: bottomDockReserve + (composerExpanded ? 108 : 60),
            backgroundColor: theme.bgSurface,
            borderColor: theme.border,
          },
        ]}
      >
        <Pressable
          onPress={() => void pickImage('camera')}
          style={({ pressed }) => [
            styles.plusMenuItem,
            pressed && { backgroundColor: theme.bgSubtle },
          ]}
        >
          <View style={[styles.plusMenuIcon, { backgroundColor: theme.bgInset }]}>
            <FlatIcon name="camera" size={18} color={theme.textPrimary} />
          </View>
          <Text style={[styles.plusMenuLabel, { color: theme.textPrimary }]}>相机</Text>
        </Pressable>

        <Pressable
          onPress={() => void pickImage('library')}
          style={({ pressed }) => [
            styles.plusMenuItem,
            pressed && { backgroundColor: theme.bgSubtle },
          ]}
        >
          <View style={[styles.plusMenuIcon, { backgroundColor: theme.bgInset }]}>
            <FlatIcon name="image" size={18} color={theme.textPrimary} />
          </View>
          <Text style={[styles.plusMenuLabel, { color: theme.textPrimary }]}>照片</Text>
        </Pressable>
      </Animated.View>

      {/* ChatGPT-style Floating Mode Picker Popover — UI-thread spring, zero layout shift */}
      <Animated.View
        pointerEvents={modeMenuOpen && !modeLocked ? 'auto' : 'none'}
        accessibilityElementsHidden={!modeMenuOpen || modeLocked}
        importantForAccessibility={modeMenuOpen && !modeLocked ? 'auto' : 'no-hide-descendants'}
        style={[
          styles.modePopover,
          modePopoverAnimStyle,
          {
            left: (screenWidth - 248) / 2,
            top: insets.top + 56,
            backgroundColor: theme.bgSurface,
            borderColor: theme.border,
          },
        ]}
      >
        {MODE_OPTIONS.map((opt) => {
          const selected = mode === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => selectMode(opt.key)}
              style={({ pressed }) => [
                styles.modeOptionRow,
                pressed && { backgroundColor: theme.bgSubtle },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  style={[
                    styles.modeOptionTitle,
                    { color: selected ? theme.subjectChinese : theme.textPrimary },
                  ]}
                >
                  {opt.title}
                </Text>
                <Text style={[styles.modeOptionSub, { color: theme.textMuted }]}>
                  {opt.subtitle}
                </Text>
              </View>
              {selected ? (
                <FlatIcon name="check" size={17} color={theme.subjectChinese} />
              ) : null}
            </Pressable>
          );
        })}
      </Animated.View>
        </Animated.View>

      {/* Left Slide-Over Drawer for Recent Sessions — 1:1 swipeable in-tree overlay */}
      <Animated.View
        pointerEvents={drawerInteractive ? 'auto' : 'none'}
        accessibilityElementsHidden={!drawerInteractive}
        importantForAccessibility={drawerInteractive ? 'auto' : 'no-hide-descendants'}
        style={[styles.drawerOverlay, drawerOverlayAnimStyle]}
      >
        <Animated.View style={[styles.drawerBackdropFill, drawerBackdropAnimStyle]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeDrawer}
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.leftDrawer,
            leftDrawerAnimStyle,
            {
              width: drawerWidth,
              backgroundColor: theme.bgPaper,
              paddingTop: Math.max(16, insets.top + 8),
              paddingBottom: keyboardOpen
                ? keyboardHeight + 8
                : Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          {/* Search box */}
          <View
            style={[
              styles.drawerSearchBox,
              { backgroundColor: theme.bgSubtle, borderColor: theme.border },
            ]}
          >
            <FlatIcon name="search" size={16} color={theme.textMuted} />
            <TextInput
              value={drawerQuery}
              onChangeText={setDrawerQuery}
              placeholder="搜索会话"
              placeholderTextColor={theme.textMuted}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              clearButtonMode="never"
              style={[styles.drawerSearchInput, { color: theme.textPrimary }]}
            />
            {searching ? (
              <ActivityIndicator size="small" color={theme.textMuted} />
            ) : drawerQuery.length > 0 ? (
              <Pressable onPress={() => setDrawerQuery('')} hitSlop={10}>
                <FlatIcon name="close" size={15} color={theme.textMuted} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            style={styles.drawerList}
            contentContainerStyle={{ gap: 2, paddingTop: 6, paddingBottom: 16 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            {visibleSessions.length === 0 ? (
              <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>
                {trimmedQuery ? (searching ? '搜索中…' : '没有找到相关会话') : '暂无最近答疑'}
              </Text>
            ) : (
              visibleSessions.map((s) => {
                const active = s.id === sessionId;
                return (
                  <Pressable
                    key={s.id}
                    onPress={() => void loadSession(s.id)}
                    onLongPress={() => openSessionContextMenu(s)}
                    delayLongPress={260}
                    style={({ pressed }) => [
                      styles.drawerSessionRow,
                      active && { backgroundColor: theme.subjectChineseBg },
                      pressed && !active && { backgroundColor: theme.bgSubtle },
                    ]}
                  >
                    <Text
                      style={[
                        styles.drawerSessionTitle,
                        { color: active ? theme.subjectChinese : theme.textPrimary, flex: 1 },
                      ]}
                      numberOfLines={1}
                    >
                      {resolveTutorSessionTitle(s)}
                    </Text>
                    {s.pinned ? (
                      <FlatIcon
                        name="pin"
                        size={13}
                        color={active ? theme.subjectChinese : theme.textMuted}
                      />
                    ) : null}
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          <View style={styles.drawerFooter}>
            <TactilePressable
              onPress={startNewChat}
              style={[styles.newChatPill, { backgroundColor: theme.subjectChinese }]}
            >
              <FlatIcon name="plus" size={17} color="#FFFFFF" />
              <Text style={styles.newChatPillText}>新建</Text>
            </TactilePressable>

          </View>
        </Animated.View>
      </Animated.View>

      {/* Long-Press Session Context Menu (ChatGPT / iOS UIContextMenu style: Preview Card + Frosted Action Menu) */}
      <Modal
        visible={Boolean(contextSession)}
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
        transparent
        animationType="fade"
        onRequestClose={() => setContextSession(null)}
      >
        <View style={styles.ctxModalRoot}>
          {Platform.OS === 'ios' ? (
            <BlurView
              intensity={42}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <Pressable
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: isDark ? 'rgba(0,0,0,0.46)' : 'rgba(0,0,0,0.18)' },
            ]}
            onPress={() => setContextSession(null)}
          />

          {contextSession ? (
            <Animated.View
              pointerEvents="box-none"
              style={[
                styles.ctxContentWrap,
                contextMenuCardAnimStyle,
                {
                  paddingTop: insets.top + 28,
                  paddingBottom: Math.max(24, insets.bottom + 18),
                },
              ]}
            >
              {/* Peek Preview Card */}
              <Pressable
                onPress={() => {
                  const targetId = contextSession.id;
                  setContextSession(null);
                  void loadSession(targetId);
                }}
                style={[
                  styles.ctxPreviewCard,
                  {
                    backgroundColor: theme.bgSurface,
                    borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
                  },
                ]}
              >
                <Text
                  style={[styles.ctxPreviewTitle, { color: theme.textPrimary }]}
                  numberOfLines={2}
                >
                  {resolveTutorSessionTitle(contextSession)}
                </Text>
                <View style={[styles.ctxPreviewDivider, { backgroundColor: theme.border }]} />
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  style={styles.ctxPreviewScroll}
                  contentContainerStyle={{ gap: 10, paddingBottom: 6 }}
                >
                  {contextPreviewMessages.length > 0 ? (
                    contextPreviewMessages.slice(-4).map((m) => (
                      <View key={m.id} style={{ gap: 4 }}>
                        {m.role === 'user' ? (
                          <Text
                            style={[styles.ctxPreviewUserLine, { color: theme.textSecondary }]}
                            numberOfLines={3}
                          >
                            {m.content || '（图片提问）'}
                          </Text>
                        ) : (
                          <Text
                            style={[styles.ctxPreviewBody, { color: theme.textPrimary }]}
                            numberOfLines={12}
                          >
                            {formatPreviewMarkdown(m.content)}
                          </Text>
                        )}
                      </View>
                    ))
                  ) : contextSession.preview ? (
                    <Text
                      style={[styles.ctxPreviewBody, { color: theme.textPrimary }]}
                      numberOfLines={14}
                    >
                      {formatPreviewMarkdown(contextSession.preview)}
                    </Text>
                  ) : contextPreviewLoading ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.subjectChinese}
                      style={{ marginVertical: 20 }}
                    />
                  ) : (
                    <Text style={[styles.ctxPreviewEmpty, { color: theme.textMuted }]}>
                      暂无对话内容
                    </Text>
                  )}
                </ScrollView>
              </Pressable>

              {/* Floating Frosted Action Menu */}
              <View style={styles.ctxMenuShadow}>
                <View
                  style={[
                    styles.ctxMenuCard,
                    {
                      backgroundColor:
                        Platform.OS === 'ios'
                          ? isDark
                            ? 'rgba(34, 36, 38, 0.86)'
                            : 'rgba(255, 255, 255, 0.88)'
                          : theme.bgSurface,
                      borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.7)',
                    },
                  ]}
                >
                  {Platform.OS === 'ios' ? (
                    <BlurView
                      pointerEvents="none"
                      intensity={60}
                      tint={isDark ? 'dark' : 'light'}
                      style={StyleSheet.absoluteFill}
                    />
                  ) : null}

                  <Text style={[styles.ctxMenuDate, { color: theme.textMuted }]}>
                    {formatSessionDate(contextSession.updatedAt)}
                  </Text>

                  <Pressable
                    onPress={() => void handleTogglePinSession(contextSession)}
                    style={({ pressed }) => [
                      styles.ctxMenuItem,
                      pressed && { backgroundColor: theme.bgSubtle },
                    ]}
                  >
                    <FlatIcon
                      name={contextSession.pinned ? 'pinOff' : 'pin'}
                      size={18}
                      color={theme.textPrimary}
                    />
                    <Text style={[styles.ctxMenuItemText, { color: theme.textPrimary }]}>
                      {contextSession.pinned ? '取消置顶' : '置顶'}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      const target = contextSession;
                      setContextSession(null);
                      setRenameTarget(target);
                      setRenameDraft(resolveTutorSessionTitle(target));
                    }}
                    style={({ pressed }) => [
                      styles.ctxMenuItem,
                      pressed && { backgroundColor: theme.bgSubtle },
                    ]}
                  >
                    <FlatIcon name="pencil" size={18} color={theme.textPrimary} />
                    <Text style={[styles.ctxMenuItemText, { color: theme.textPrimary }]}>
                      重命名
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => confirmDeleteFromContext(contextSession)}
                    style={({ pressed }) => [
                      styles.ctxMenuItem,
                      pressed && { backgroundColor: theme.stateForgotBg },
                    ]}
                  >
                    <FlatIcon name="trash" size={18} color={theme.stateForgot} />
                    <Text style={[styles.ctxMenuItemText, { color: theme.stateForgot }]}>
                      删除
                    </Text>
                  </Pressable>
                </View>
              </View>
            </Animated.View>
          ) : null}
        </View>
      </Modal>

      {/* Rename Session Modal */}
      <Modal
        visible={Boolean(renameTarget)}
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!renaming) setRenameTarget(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.renameBackdrop}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (!renaming) setRenameTarget(null);
            }}
          />
          <View
            style={[
              styles.renameCard,
              { backgroundColor: theme.bgSurface, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.renameTitle, { color: theme.textPrimary }]}>重命名会话</Text>
            <TextInput
              value={renameDraft}
              onChangeText={setRenameDraft}
              autoFocus
              maxLength={60}
              placeholder="输入新的会话名称"
              placeholderTextColor={theme.textMuted}
              returnKeyType="done"
              onSubmitEditing={() => void handleConfirmRename()}
              style={[
                styles.renameInput,
                {
                  color: theme.textPrimary,
                  backgroundColor: theme.bgInset,
                  borderColor: theme.border,
                },
              ]}
            />
            <View style={styles.renameActions}>
              <Pressable
                disabled={renaming}
                onPress={() => setRenameTarget(null)}
                style={({ pressed }) => [
                  styles.renameBtn,
                  { backgroundColor: pressed ? theme.bgSubtle : theme.bgInset },
                ]}
              >
                <Text style={[styles.renameBtnText, { color: theme.textSecondary }]}>取消</Text>
              </Pressable>
              <Pressable
                disabled={renaming}
                onPress={() => void handleConfirmRename()}
                style={({ pressed }) => [
                  styles.renameBtn,
                  {
                    backgroundColor: theme.subjectChinese,
                    opacity: renaming ? 0.6 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Text style={[styles.renameBtnText, { color: '#FFFFFF' }]}>
                  {renaming ? '保存中…' : '保存'}
                </Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Image Crop & Confirm Modal before uploading */}
      <ImageCropModal
        image={cropCandidate}
        accentColor={theme.subjectChinese}
        onCancel={() => setCropCandidate(null)}
        onConfirm={(croppedUri) => {
          setCropCandidate(null);
          void processAndUploadImage(croppedUri);
        }}
      />

      {previewImageUrl ? (
        <TutorImagePreview key={previewImageUrl} uri={previewImageUrl} onClose={() => setPreviewImageUrl(null)} />
      ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  mainPane: {
    flex: 1,
    width: '100%',
    maxWidth: 960,
    alignSelf: 'center',
    position: 'relative',
  },
  fullList: {
    flex: 1,
  },
  topGradientWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 11,
  },
  bottomGradientWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 11,
  },
  floatingHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 6,
  },
  floatingBanner: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.sm,
    borderWidth: 1,
    gap: 8,
  },
  scrollBottomWrap: {
    position: 'absolute',
    alignSelf: 'center',
    zIndex: 13,
  },
  scrollBottomBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  floatingComposerWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 12,
    paddingTop: 6,
  },
  circleBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.sm,
    borderWidth: 1,
    gap: 8,
  },
  bannerText: {
    fontSize: 13,
    flex: 1,
  },
  listContent: {
    paddingTop: 8,
    gap: 18,
    flexGrow: 1,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 40,
  },
  greetingTitle: {
    fontSize: 24,
    fontWeight: '600',
    letterSpacing: -0.4,
    marginBottom: 8,
  },
  greetingSub: {
    fontSize: 20,
    fontWeight: '400',
  },
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  userBubble: {
    maxWidth: '84%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radii.lg,
    borderBottomRightRadius: 6,
    gap: 8,
  },
  userText: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 22,
  },
  thumbGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  msgThumb: {
    width: 110,
    height: 110,
    borderRadius: 10,
  },
  aiRow: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
  },
  aiReplyBlock: {
    width: '100%',
    paddingHorizontal: replyHorizontalPadding,
    paddingVertical: 2,
  },
  aiActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 4,
    height: 32,
    marginTop: 6,
    marginLeft: -6,
  },
  aiActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.sm,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  thinkingTint: {
    borderRadius: radii.md,
  },
  thinkingText: {
    flexShrink: 1,
    fontSize: 13.5,
    lineHeight: 20,
  },
  thinkingElapsed: {
    fontSize: 12.5,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  failureNotice: {
    alignSelf: 'flex-start',
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
  },
  failureText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  retryButton: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: 44,
  },
  retryText: {
    fontSize: 14,
    fontWeight: '600',
  },
  composerNotice: {
    alignSelf: 'flex-start',
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.sm,
    fontSize: 13.5,
  },
  inlineStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginLeft: 6,
    flexShrink: 1,
  },
  inlineStatus: {
    fontSize: 12,
    flexShrink: 1,
  },
  inlineStatusElapsed: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  attWrap: {
    marginTop: 10,
    gap: 8,
  },
  attImage: {
    width: '100%',
    height: 200,
    borderRadius: 10,
  },
  composerWrap: {
    paddingTop: 6,
    position: 'relative',
  },
  popoverBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
  },
  plusPopover: {
    position: 'absolute',
    zIndex: 30,
    width: 210,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
    paddingHorizontal: 8,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
    gap: 2,
  },
  plusMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 14,
  },
  plusMenuIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusMenuLabel: {
    fontSize: 15.5,
    fontWeight: '500',
  },
  modePopover: {
    position: 'absolute',
    zIndex: 30,
    width: 248,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    paddingHorizontal: 6,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
    gap: 2,
  },
  modeOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    gap: 10,
  },
  modeOptionTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  modeOptionSub: {
    fontSize: 12,
  },
  pendingStrip: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  pendingThumbWrap: {
    width: 56,
    height: 56,
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
  },
  pendingThumb: {
    width: '100%',
    height: '100%',
  },
  pendingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingRemove: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerPillShadow: {
    borderRadius: 28,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  composerPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 28,
    paddingHorizontal: 10,
    paddingVertical: 5,
    minHeight: 48,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  inputRowCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inputRowExpanded: {
    width: '100%',
  },
  pillInput: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 20,
    maxHeight: 36,
    paddingTop: Platform.OS === 'ios' ? 4 : 0,
    paddingBottom: Platform.OS === 'ios' ? 6 : 0,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  composerCardShadow: {
    borderRadius: 22,
    shadowColor: '#000',
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  composerCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    overflow: 'hidden',
  },
  expandedInput: {
    fontSize: 15.5,
    lineHeight: 22,
    minHeight: 36,
    maxHeight: 120,
    paddingTop: 0,
    paddingBottom: 8,
  },
  composerBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  composerLeftActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  plusBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  headerModeText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  modeChevron: {
    transform: [{ rotate: '90deg' }],
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 50,
    overflow: 'hidden',
  },
  drawerBackdropFill: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.32)',
  },
  leftDrawer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    paddingHorizontal: 16,
    shadowColor: '#000',
    shadowRadius: 18,
    shadowOffset: { width: 4, height: 0 },
    elevation: 12,
  },
  drawerSearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 40,
    paddingHorizontal: 12,
    marginTop: 4,
    marginBottom: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drawerSearchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  drawerList: {
    flex: 1,
  },
  drawerSessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: radii.md,
    gap: 10,
  },
  drawerSessionTitle: {
    fontSize: 15.5,
    fontWeight: '500',
  },
  ctxModalRoot: {
    flex: 1,
    position: 'relative',
  },
  ctxContentWrap: {
    flex: 1,
    paddingHorizontal: 18,
    justifyContent: 'center',
    gap: 14,
  },
  ctxPreviewCard: {
    maxHeight: '50%',
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 14,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 10,
  },
  ctxPreviewTitle: {
    fontSize: 16,
    fontWeight: '600',
    lineHeight: 22,
  },
  ctxPreviewDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 10,
  },
  ctxPreviewScroll: {
    flexGrow: 0,
  },
  ctxPreviewUserLine: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  ctxPreviewBody: {
    fontSize: 14.5,
    lineHeight: 22,
  },
  ctxPreviewEmpty: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 18,
  },
  ctxMenuShadow: {
    alignSelf: 'flex-start',
    borderRadius: 22,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  ctxMenuCard: {
    width: 224,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    paddingHorizontal: 8,
    overflow: 'hidden',
    gap: 2,
  },
  ctxMenuDate: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 8,
  },
  ctxMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 14,
  },
  ctxMenuItemText: {
    fontSize: 16,
    fontWeight: '500',
  },
  renameBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  renameCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    gap: 14,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  renameTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  renameInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15.5,
  },
  renameActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  renameBtn: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 12,
  },
  renameBtnText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  drawerFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 12,
  },
  newChatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: radii.pill,
  },
  newChatPillText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  emptyHistory: {
    textAlign: 'center',
    paddingVertical: 24,
    fontSize: 14,
  },
  guestWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guestCard: {
    width: '100%',
    maxWidth: 400,
    padding: 24,
    borderRadius: radii.xl,
    borderWidth: 1,
    alignItems: 'center',
  },
  guestIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  guestTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 8,
  },
  guestDesc: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    marginBottom: 20,
  },
  guestBtn: {
    paddingHorizontal: 28,
    paddingVertical: 11,
    borderRadius: radii.pill,
  },
  guestBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
});

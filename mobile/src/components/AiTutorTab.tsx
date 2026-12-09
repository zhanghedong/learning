import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Image,
  Keyboard,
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
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import {
  buildTutorWSUrl,
  deleteTutorSession,
  fetchTutorMessages,
  fetchTutorMetrics,
  fetchTutorSessions,
  presignTutorImageUpload,
  uploadImageToOSS,
  type TutorEngine,
  type TutorEngineMetric,
  type TutorMessageItem,
  type TutorMode,
  type TutorSessionItem,
  type TutorWSFrame,
} from '../api/tutorApi';
import { useAuth } from '../auth/AuthProvider';
import { useTheme } from '../theme/ThemeProvider';
import { radii, type ThemeColors } from '../theme/tokens';
import { BottomSheetDrawer } from './BottomSheetDrawer';
import { FlatIcon } from './FlatIcon';
import { MathMarkdownView } from './MathMarkdownView';
import { TactilePressable } from './TactilePressable';

interface AiTutorTabProps {
  theme: ThemeColors;
  isPhone: boolean;
  isLandscapePad: boolean;
  onOpenAccount: () => void;
  onKeyboardVisibilityChange?: (visible: boolean) => void;
  onDrawerActiveChange?: (active: boolean) => void;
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
  userId: string;
  sessionId: string;
  messages: TutorMessageItem[];
} = {
  userId: '',
  sessionId: '',
  messages: [],
};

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

export function AiTutorTab({
  theme,
  isPhone,
  isLandscapePad,
  onOpenAccount,
  onKeyboardVisibilityChange,
  onDrawerActiveChange,
}: AiTutorTabProps) {
  const auth = useAuth();
  const { themeMode } = useTheme();
  const isDark = themeMode === 'dark';
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const token = auth.session?.token ?? '';
  const userId = auth.session?.user?.id ?? '';
  const base = auth.base;
  const isParent = auth.session?.user?.role === 'parent';

  // Restore active session from memory cache if same user in current App run.
  const sameCachedUser = Boolean(userId && sessionMemoryCache.userId === userId);
  const [mode, setMode] = useState<TutorMode>('socratic');
  const [preferredEngine, setPreferredEngine] = useState<TutorEngine>('auto');
  const [sessionId, setSessionId] = useState<string>(() =>
    sameCachedUser ? sessionMemoryCache.sessionId : '',
  );
  const [messages, setMessages] = useState<TutorMessageItem[]>(() =>
    sameCachedUser ? sessionMemoryCache.messages : [],
  );
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);

  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [drawerInteractive, setDrawerInteractive] = useState(false);
  const [drawerFilter, setDrawerFilter] = useState<'all' | TutorMode>('all');
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metrics, setMetrics] = useState<TutorEngineMetric[]>([]);
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  const [inputText, setInputText] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  const [activeTaskId, setActiveTaskId] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string>('');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendAckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<TutorMessageItem>>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const contentHeightRef = useRef<number>(0);
  const listHeightRef = useRef<number>(0);
  const pinToBottomUntilRef = useRef<number>(
    sameCachedUser && sessionMemoryCache.messages.length > 0 ? Date.now() + 800 : 0,
  );
  const streamingMsgIdRef = useRef<string>('');
  const lastDeltaSeqRef = useRef<number>(0);
  const sessionIdRef = useRef<string>(sessionId);
  sessionIdRef.current = sessionId;

  const drawerWidth = Math.min(310, Math.round(screenWidth * 0.82));

  // UI-thread Reanimated 4 values for ChatGPT-style crisp popovers, scroll-to-bottom button, and 1:1 swipe drawer.
  const plusAnim = useSharedValue(0);
  const modeAnim = useSharedValue(0);
  const scrollBtnAnim = useSharedValue(0);
  const drawerProgress = useSharedValue(0);
  const dragStartProgress = useSharedValue(0);

  useEffect(() => {
    onDrawerActiveChange?.(drawerInteractive);
  }, [drawerInteractive, onDrawerActiveChange]);

  useEffect(() => {
    return () => {
      onDrawerActiveChange?.(false);
    };
  }, [onDrawerActiveChange]);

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
    if (leftDrawerOpen) {
      setDrawerInteractive(true);
      drawerProgress.set(
        withSpring(1, { duration: 300, dampingRatio: 0.95, reduceMotion: ReduceMotion.System }),
      );
    } else if (drawerInteractive) {
      drawerProgress.set(
        withTiming(0, { duration: 210, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }),
      );
      const t = setTimeout(() => setDrawerInteractive(false), 220);
      return () => clearTimeout(t);
    }
  }, [leftDrawerOpen, drawerInteractive, drawerProgress]);

  const plusPopoverAnimStyle = useAnimatedStyle(() => {
    const p = plusAnim.get();
    return {
      opacity: p,
      transform: [{ translateY: (1 - p) * 12 }, { scale: 0.93 + 0.07 * p }],
    };
  });

  const modePopoverAnimStyle = useAnimatedStyle(() => {
    const p = modeAnim.get();
    return {
      opacity: p,
      transform: [{ translateY: (1 - p) * 10 }, { scale: 0.94 + 0.06 * p }],
    };
  });

  const scrollBtnAnimStyle = useAnimatedStyle(() => {
    const p = scrollBtnAnim.get();
    return {
      opacity: p,
      transform: [{ translateY: (1 - p) * 10 }, { scale: 0.86 + 0.14 * p }],
    };
  });

  const leftDrawerAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (drawerProgress.get() - 1) * drawerWidth }],
  }));

  const drawerBackdropAnimStyle = useAnimatedStyle(() => ({
    opacity: drawerProgress.get(),
  }));

  // Load persisted mode preference once on mount.
  useEffect(() => {
    void SecureStore.getItemAsync(MODE_STORAGE_KEY)
      .then((saved) => {
        if (saved === 'socratic' || saved === 'explain' || saved === 'chat') {
          setMode(saved);
        }
      })
      .catch(() => {});
  }, []);

  // Sync active session into in-memory cache so switching tabs never loses the ongoing chat.
  useEffect(() => {
    if (!userId) return;
    if (sessionMemoryCache.userId && sessionMemoryCache.userId !== userId) {
      sessionMemoryCache.sessionId = '';
      sessionMemoryCache.messages = [];
      setSessionId('');
      setMessages([]);
    }
    sessionMemoryCache.userId = userId;
    sessionMemoryCache.sessionId = sessionId;
    sessionMemoryCache.messages = messages;
  }, [userId, sessionId, messages]);

  const scrollToBottom = useCallback((animated = true) => {
    requestAnimationFrame(() => {
      if (contentHeightRef.current > 0 && listHeightRef.current > 0) {
        const targetOffset = Math.max(0, contentHeightRef.current - listHeightRef.current);
        listRef.current?.scrollToOffset({ offset: targetOffset, animated });
      } else {
        listRef.current?.scrollToEnd({ animated });
      }
    });
  }, []);

  const clearSendAckTimer = useCallback(() => {
    if (sendAckTimerRef.current) {
      clearTimeout(sendAckTimerRef.current);
      sendAckTimerRef.current = null;
    }
  }, []);

  const failPendingStream = useCallback(
    (message: string) => {
      clearSendAckTimer();
      const targetId = streamingMsgIdRef.current;
      streamingMsgIdRef.current = '';
      setActiveTaskId('');
      setStatusBanner('');
      setErrorBanner(message);
      if (targetId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId && m.status === 'streaming'
              ? { ...m, status: 'failed', content: m.content || message }
              : m,
          ),
        );
      }
    },
    [clearSendAckTimer],
  );

  // Track software keyboard height reliably on both iOS and Android.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      const h = e.endCoordinates?.height ?? 0;
      setKeyboardHeight(h);
      setPlusMenuOpen(false);
      setModeMenuOpen(false);
      onKeyboardVisibilityChange?.(true);
      setTimeout(() => scrollToBottom(true), 60);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
      setModeMenuOpen(false);
      onKeyboardVisibilityChange?.(false);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
      onKeyboardVisibilityChange?.(false);
    };
  }, [onKeyboardVisibilityChange, scrollToBottom]);

  const refreshSessions = useCallback(async () => {
    if (!token) return;
    try {
      const list = await fetchTutorSessions(base, token);
      setSessions(list);
    } catch {
      // Ignore transient network errors when refreshing sidebar list.
    }
  }, [base, token]);

  const openMetricsDrawer = useCallback(async () => {
    if (!token || !isParent) return;
    setLeftDrawerOpen(false);
    setMetricsOpen(true);
    setLoadingMetrics(true);
    try {
      const list = await fetchTutorMetrics(base, token);
      setMetrics(list);
    } catch {
      // Keep previous list on transient error.
    } finally {
      setLoadingMetrics(false);
    }
  }, [base, token, isParent]);

  const loadSession = useCallback(
    async (id: string) => {
      if (!token) return;
      try {
        const list = await fetchTutorMessages(base, token, id);
        const matched = sessions.find((s) => s.id === id);
        if (matched && (matched.mode === 'socratic' || matched.mode === 'explain' || matched.mode === 'chat')) {
          setMode(matched.mode);
          void SecureStore.setItemAsync(MODE_STORAGE_KEY, matched.mode).catch(() => {});
        }
        setSessionId(id);
        setMessages(list);
        setLeftDrawerOpen(false);
        setErrorBanner('');
        setStatusBanner('');
        isNearBottomRef.current = true;
        pinToBottomUntilRef.current = Date.now() + 900;
        setShowScrollToBottom(false);
        setTimeout(() => scrollToBottom(false), 60);
        setTimeout(() => scrollToBottom(false), 260);
      } catch (e) {
        setErrorBanner(e instanceof Error ? e.message : '加载历史会话失败');
      }
    },
    [base, token, sessions, scrollToBottom],
  );

  const startNewChat = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSessionId('');
    setMessages([]);
    sessionMemoryCache.sessionId = '';
    sessionMemoryCache.messages = [];
    setActiveTaskId('');
    streamingMsgIdRef.current = '';
    setStatusBanner('');
    setErrorBanner('');
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    setLeftDrawerOpen(false);
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
  }, []);

  const selectMode = useCallback((nextMode: TutorMode) => {
    void Haptics.selectionAsync().catch(() => {});
    setMode(nextMode);
    setModeMenuOpen(false);
    void SecureStore.setItemAsync(MODE_STORAGE_KEY, nextMode).catch(() => {});
  }, []);

  // Native WebSocket connection with automatic reconnect + iOS foreground recovery.
  useEffect(() => {
    if (!token) return;

    let disposed = false;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      let url: string;
      try {
        url = buildTutorWSUrl(base, token);
      } catch (e) {
        setErrorBanner(e instanceof Error ? e.message : '服务器地址无效');
        return;
      }

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed || wsRef.current !== ws) return;
        attempt = 0;
        setErrorBanner('');
      };

      ws.onmessage = (event) => {
        if (disposed || wsRef.current !== ws || typeof event.data !== 'string') return;
        let frame: TutorWSFrame;
        try {
          frame = JSON.parse(event.data) as TutorWSFrame;
        } catch {
          return;
        }

        if (frame.type === 'worker.availability') {
          return;
        }

        clearSendAckTimer();

        if (frame.session_id) {
          setSessionId((prev) => prev || frame.session_id || '');
        }
        if (frame.task_id) {
          setActiveTaskId((prev) => prev || frame.task_id || '');
        }

        switch (frame.type) {
          case 'task.status': {
            if (frame.status === 'queued') {
              setStatusBanner(`前面还有 ${frame.queue_pos ?? 1} 道题，老师马上来看...`);
            } else if (frame.status === 'cancelled') {
              setActiveTaskId('');
              setStatusBanner('');
              const targetId = streamingMsgIdRef.current;
              streamingMsgIdRef.current = '';
              if (targetId) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === targetId ? { ...m, status: 'cancelled' } : m)),
                );
              }
            } else if (frame.detail) {
              setStatusBanner(frame.detail);
            }
            break;
          }
          case 'task.delta': {
            setStatusBanner('');
            const delta = frame.delta ?? '';
            if (!delta) break;
            // Strictly deduplicate by seq so reconnects or duplicate socket frames never repeat text.
            if (typeof frame.seq === 'number' && frame.seq > 0) {
              if (frame.seq <= lastDeltaSeqRef.current) break;
              lastDeltaSeqRef.current = frame.seq;
            }
            const targetId = streamingMsgIdRef.current;
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) => (m.id === targetId ? { ...m, content: m.content + delta } : m)),
              );
              scrollToBottom(true);
            }
            break;
          }
          case 'task.attachment': {
            const targetId = streamingMsgIdRef.current;
            if (targetId && frame.url) {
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
            streamingMsgIdRef.current = '';
            lastDeltaSeqRef.current = 0;
            setActiveTaskId('');
            setStatusBanner('');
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
                        engineUsed: frame.engine_used ?? m.engineUsed,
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
            const targetId = streamingMsgIdRef.current;
            streamingMsgIdRef.current = '';
            setActiveTaskId('');
            setStatusBanner('');
            setErrorBanner(frame.message || '答疑服务暂时不可用，请稍后重试');
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        status: 'failed',
                        content: m.content || (frame.message ?? '生成失败，请重试'),
                      }
                    : m,
                ),
              );
            }
            break;
          }
        }
      };

      ws.onclose = () => {
        if (disposed || wsRef.current !== ws) return;
        wsRef.current = null;
        if (streamingMsgIdRef.current) {
          failPendingStream('连接已中断，请重新发送');
        }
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
        connect();
        if (sessionIdRef.current) {
          void fetchTutorMessages(base, token, sessionIdRef.current)
            .then((list) => {
              if (!disposed && !streamingMsgIdRef.current) setMessages(list);
            })
            .catch(() => {});
        }
      }
      lastAppState = nextState;
    });

    return () => {
      disposed = true;
      appStateSub.remove();
      clearSendAckTimer();
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [base, token, refreshSessions, scrollToBottom, clearSendAckTimer, failPendingStream]);

  const processAndUploadImage = useCallback(
    async (rawUri: string) => {
      if (!token) return;
      const itemId = makeId('img');
      setPendingImages((prev) => [...prev, { id: itemId, localUri: rawUri, uploading: true }]);
      setErrorBanner('');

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
        setErrorBanner(msg);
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
          quality: 0.65,
        });
        if (!res.canceled && res.assets[0]?.uri) {
          void processAndUploadImage(res.assets[0].uri);
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相册权限', '请在系统设置中允许竹简访问相册来选择题目图片。');
          return;
        }
        const res = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.65,
        });
        if (!res.canceled && res.assets[0]?.uri) {
          void processAndUploadImage(res.assets[0].uri);
        }
      }
    },
    [pendingImages.length, processAndUploadImage],
  );

  const handleSend = useCallback(
    (overrideText?: string) => {
      const text = (overrideText ?? inputText).trim();
      const uploadedUrls = pendingImages
        .filter((img) => !img.uploading && img.viewUrl)
        .map((img) => img.viewUrl!);

      if (pendingImages.some((img) => img.uploading)) {
        setErrorBanner('图片仍在上传中，请稍等片刻');
        return;
      }
      if (!text && uploadedUrls.length === 0) return;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        setErrorBanner('实时通道尚未连接，正在重连中...');
        return;
      }

      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      const clientMsgId = makeId('cmsg');
      const userMsgId = makeId('u');
      const assistantPlaceholderId = makeId('a');
      streamingMsgIdRef.current = assistantPlaceholderId;
      lastDeltaSeqRef.current = 0;

      const now = Math.floor(Date.now() / 1000);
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
          engineUsed: '',
          status: 'completed',
          feedback: 0,
          createdAt: now,
        },
        {
          id: assistantPlaceholderId,
          localKey: assistantPlaceholderId,
          role: 'assistant',
          content: '',
          images: [],
          attachments: [],
          mode,
          engineUsed: '',
          status: 'streaming',
          feedback: 0,
          createdAt: now,
        },
      ]);

      setInputText('');
      setPendingImages([]);
      setPlusMenuOpen(false);
      setModeMenuOpen(false);
      setErrorBanner('');
      setStatusBanner('正在思考...');
      isNearBottomRef.current = true;
      pinToBottomUntilRef.current = Date.now() + 600;
      setShowScrollToBottom(false);
      Keyboard.dismiss();
      setTimeout(() => scrollToBottom(true), 60);

      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'chat.send',
            client_msg_id: clientMsgId,
            session_id: sessionId || undefined,
            mode,
            engine: preferredEngine,
            text,
            images: uploadedUrls,
          }),
        );
      } catch {
        failPendingStream('发送失败，正在重连服务器，请重试');
        wsRef.current?.close();
        return;
      }

      clearSendAckTimer();
      sendAckTimerRef.current = setTimeout(() => {
        if (streamingMsgIdRef.current === assistantPlaceholderId) {
          failPendingStream('发送超时，正在重连服务器，请重新发送');
          wsRef.current?.close();
        }
      }, 10_000);
    },
    [
      inputText,
      pendingImages,
      mode,
      preferredEngine,
      sessionId,
      scrollToBottom,
      clearSendAckTimer,
      failPendingStream,
    ],
  );

  const handleCancel = useCallback(() => {
    if (!activeTaskId || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'chat.cancel', task_id: activeTaskId }));
  }, [activeTaskId]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      if (!token) return;
      try {
        await deleteTutorSession(base, token, id);
        setSessions((prev) => prev.filter((s) => s.id !== id));
        if (sessionId === id) {
          startNewChat();
        }
      } catch {
        // Ignore.
      }
    },
    [base, token, sessionId, startNewChat],
  );

  const handleListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    contentHeightRef.current = contentSize.height;
    listHeightRef.current = layoutMeasurement.height;
    if (Date.now() < pinToBottomUntilRef.current) {
      isNearBottomRef.current = true;
      return;
    }
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    isNearBottomRef.current = distanceFromBottom < 90;
    const showThreshold = Math.min(320, Math.max(200, layoutMeasurement.height * 0.42));
    if (distanceFromBottom > showThreshold) {
      setShowScrollToBottom((prev) => (prev ? prev : true));
    } else if (distanceFromBottom < 110) {
      setShowScrollToBottom((prev) => (prev ? false : prev));
    }
  }, []);

  const handleDrawerDragStart = useCallback(() => {
    setDrawerInteractive(true);
    Keyboard.dismiss();
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    if (!leftDrawerOpen) {
      void refreshSessions();
    }
  }, [leftDrawerOpen, refreshSessions]);

  const handleDrawerDragFinish = useCallback((shouldOpen: boolean) => {
    setLeftDrawerOpen(shouldOpen);
    if (!shouldOpen) {
      setTimeout(() => setDrawerInteractive(false), 240);
    }
  }, []);

  const drawerPanGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-18, 18])
        .failOffsetY([-12, 12])
        .onStart(() => {
          dragStartProgress.value = drawerProgress.value;
          runOnJS(handleDrawerDragStart)();
        })
        .onUpdate((e) => {
          const next = Math.max(0, Math.min(1, dragStartProgress.value + e.translationX / drawerWidth));
          drawerProgress.value = next;
        })
        .onEnd((e) => {
          const shouldOpen =
            e.velocityX > 420
              ? true
              : e.velocityX < -420
                ? false
                : drawerProgress.value > 0.32;
          drawerProgress.value = withSpring(shouldOpen ? 1 : 0, {
            duration: 280,
            dampingRatio: 0.94,
            reduceMotion: ReduceMotion.System,
          });
          runOnJS(handleDrawerDragFinish)(shouldOpen);
        }),
    [drawerWidth, drawerProgress, dragStartProgress, handleDrawerDragStart, handleDrawerDragFinish],
  );

  const sessionGroups = useMemo(() => {
    const order: TutorMode[] = ['socratic', 'explain', 'chat'];
    const buckets: Record<TutorMode, TutorSessionItem[]> = {
      socratic: [],
      explain: [],
      chat: [],
    };
    for (const s of sessions) {
      const k: TutorMode =
        s.mode === 'explain' || s.mode === 'chat' ? s.mode : 'socratic';
      buckets[k].push(s);
    }
    return order
      .map((key) => ({
        key,
        title: getModeTitle(key),
        items: buckets[key],
      }))
      .filter((g) => (drawerFilter === 'all' ? g.items.length > 0 : g.key === drawerFilter));
  }, [sessions, drawerFilter]);

  const keyboardOpen = keyboardHeight > 0;
  const bottomDockReserve = isLandscapePad
    ? Math.max(12, insets.bottom)
    : Platform.OS === 'android'
      ? insets.bottom + (isPhone ? 78 : 96)
      : Math.max(76, insets.bottom + (isPhone ? 58 : 74));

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
            onPress={onOpenAccount}
            style={[styles.guestBtn, { backgroundColor: theme.subjectChinese }]}
          >
            <Text style={styles.guestBtnText}>前往登录</Text>
          </TactilePressable>
        </View>
      </View>
    );
  }

  const isBusy = Boolean(activeTaskId) || Boolean(streamingMsgIdRef.current);
  const canSend = Boolean(inputText.trim() || pendingImages.some((p) => p.viewUrl));
  const composerExpanded =
    keyboardOpen || inputFocused || inputText.length > 0 || pendingImages.length > 0 || isBusy;
  const composerOverlayHeight =
    composerBottomPadding + (composerExpanded ? 114 : 62) + (pendingImages.length > 0 ? 66 : 0);

  return (
    <GestureDetector gesture={drawerPanGesture}>
      <View style={styles.root}>
        {/* Full-screen Edge-to-Edge Messages List */}
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.localKey ?? item.id}
          style={styles.fullList}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={handleListScroll}
          onLayout={(e) => {
            listHeightRef.current = e.nativeEvent.layout.height;
            if (messages.length > 0 && (isNearBottomRef.current || Date.now() < pinToBottomUntilRef.current)) {
              scrollToBottom(false);
            }
          }}
          onContentSizeChange={(_w, h) => {
            contentHeightRef.current = h;
            if (messages.length > 0 && (isNearBottomRef.current || Date.now() < pinToBottomUntilRef.current)) {
              scrollToBottom(Date.now() >= pinToBottomUntilRef.current);
            }
          }}
          onScrollBeginDrag={() => {
            pinToBottomUntilRef.current = 0;
            if (plusMenuOpen) setPlusMenuOpen(false);
            if (modeMenuOpen) setModeMenuOpen(false);
          }}
          contentContainerStyle={[
            styles.listContent,
            {
              paddingHorizontal: isPhone ? 16 : 28,
              paddingTop: insets.top + 62,
              paddingBottom: composerOverlayHeight + 28,
            },
          ]}
          ListEmptyComponent={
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
          }
          renderItem={({ item }) => {
            const isUser = item.role === 'user';
            if (isUser) {
              return (
                <View style={styles.userRow}>
                  <View style={[styles.userBubble, { backgroundColor: theme.subjectChinese }]}>
                    {item.images.length > 0 ? (
                      <View style={styles.thumbGrid}>
                        {item.images.map((url, idx) => (
                          <Pressable key={`${url}-${idx}`} onPress={() => setPreviewImageUrl(url)}>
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
                <View
                  style={[
                    styles.aiBubble,
                    { backgroundColor: theme.bgSurface, borderColor: theme.border },
                  ]}
                >
                  {item.content ? (
                    <MathMarkdownView content={item.content} theme={theme} streaming={isStreamingThis} />
                  ) : isStreamingThis ? (
                    <View style={styles.thinkingRow}>
                      <ActivityIndicator size="small" color={theme.subjectChinese} />
                      <Text style={[styles.thinkingText, { color: theme.textSecondary }]}>
                        {statusBanner || '正在思考...'}
                      </Text>
                    </View>
                  ) : null}

                  {isStreamingThis && item.content && statusBanner ? (
                    <Text style={[styles.inlineStatus, { color: theme.textMuted }]}>{statusBanner}</Text>
                  ) : null}

                  {item.attachments.length > 0 ? (
                    <View style={styles.attWrap}>
                      {item.attachments.map((att, idx) => (
                        <Pressable key={`${att.url}-${idx}`} onPress={() => setPreviewImageUrl(att.url)}>
                          <Image source={{ uri: att.url }} style={styles.attImage} resizeMode="contain" />
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          }}
        />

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

        {/* Bottom Gradient Scrim: gentle fade behind composer, fully opaque solid bgPaper across the bottom tab bar */}
        {!keyboardOpen ? (
          <View
            pointerEvents="none"
            style={[styles.bottomGradientWrap, { height: bottomDockReserve + 62 }]}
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
          </View>
        ) : null}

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
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              Keyboard.dismiss();
              setPlusMenuOpen(false);
              setModeMenuOpen(false);
              void refreshSessions();
              setLeftDrawerOpen(true);
            }}
            style={[
              styles.circleBtn,
              { backgroundColor: theme.bgSurface, borderColor: theme.border },
            ]}
          >
            <FlatIcon name="menu" size={19} color={theme.textPrimary} />
          </TactilePressable>

          {messages.length > 0 ? (
            <TactilePressable
              onPress={startNewChat}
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
            { bottom: composerOverlayHeight + 12 },
          ]}
        >
          <TactilePressable
            accessibilityLabel="滚动到底部"
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              isNearBottomRef.current = true;
              pinToBottomUntilRef.current = Date.now() + 450;
              setShowScrollToBottom(false);
              scrollToBottom(true);
            }}
            style={[
              styles.scrollBottomBtn,
              { backgroundColor: theme.bgSurface, borderColor: theme.border },
            ]}
          >
            <FlatIcon name="arrowDown" size={18} color={theme.textPrimary} />
          </TactilePressable>
        </Animated.View>

        {/* Floating Composer Area */}
        <View
          pointerEvents="box-none"
          style={[
            styles.floatingComposerWrap,
            {
              paddingHorizontal: isPhone ? 14 : 24,
              paddingBottom: composerBottomPadding,
            },
          ]}
        >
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

                {/* ChatGPT-style Mode Picker trigger */}
                <Pressable
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setPlusMenuOpen(false);
                    setModeMenuOpen((v) => !v);
                  }}
                  style={({ pressed }) => [
                    styles.inlineModeBtn,
                    { backgroundColor: pressed || modeMenuOpen ? theme.bgSubtle : 'transparent' },
                  ]}
                  hitSlop={6}
                >
                  <Text style={[styles.inlineModePrimary, { color: theme.textSecondary }]}>
                    {getModeTitle(mode)}
                  </Text>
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
      </View>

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
            bottom: composerBottomPadding + (composerExpanded ? 108 : 60),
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
        pointerEvents={modeMenuOpen ? 'auto' : 'none'}
        style={[
          styles.modePopover,
          modePopoverAnimStyle,
          {
            left: isPhone ? 52 : 62,
            bottom: composerBottomPadding + 108,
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

      {/* Left Slide-Over Drawer for Recent Sessions — 1:1 swipeable in-tree overlay with mode grouping */}
      <View
        pointerEvents={drawerInteractive ? 'auto' : 'none'}
        style={styles.drawerOverlay}
      >
        <Animated.View style={[styles.drawerBackdropFill, drawerBackdropAnimStyle]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setLeftDrawerOpen(false)}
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
              paddingBottom: Math.max(20, insets.bottom + 12),
            },
          ]}
        >
          <Text style={[styles.drawerSectionLabel, { color: theme.textMuted }]}>历史会话</Text>

          {/* Category Filter Pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.drawerFilterScroll}
            contentContainerStyle={styles.drawerFilterRow}
          >
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'socratic', label: '启发引导' },
                { key: 'explain', label: '直接精讲' },
                { key: 'chat', label: '自由聊天' },
              ] as const
            ).map((tabItem) => {
              const selected = drawerFilter === tabItem.key;
              return (
                <Pressable
                  key={tabItem.key}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    setDrawerFilter(tabItem.key);
                  }}
                  style={[
                    styles.drawerFilterPill,
                    {
                      backgroundColor: selected ? theme.subjectChinese : theme.bgSurface,
                      borderColor: selected ? theme.subjectChinese : theme.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.drawerFilterPillText,
                      { color: selected ? '#FFFFFF' : theme.textSecondary },
                    ]}
                  >
                    {tabItem.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <ScrollView
            style={styles.drawerList}
            contentContainerStyle={{ gap: 12, paddingBottom: 16 }}
            showsVerticalScrollIndicator={false}
          >
            {sessions.length === 0 ? (
              <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>暂无最近答疑</Text>
            ) : sessionGroups.every((g) => g.items.length === 0) ? (
              <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>
                该分类下暂无会话
              </Text>
            ) : (
              sessionGroups.map((group) => {
                if (group.items.length === 0) return null;
                const dotColor =
                  group.key === 'socratic'
                    ? theme.subjectChinese
                    : group.key === 'explain'
                      ? theme.accentGold
                      : theme.textSecondary;
                return (
                  <View key={group.key} style={styles.drawerGroup}>
                    <View style={styles.drawerGroupHeader}>
                      <View style={[styles.drawerGroupDot, { backgroundColor: dotColor }]} />
                      <Text style={[styles.drawerGroupTitle, { color: theme.textSecondary }]}>
                        {group.title}
                      </Text>
                      <Text style={[styles.drawerGroupCount, { color: theme.textMuted }]}>
                        {group.items.length}
                      </Text>
                    </View>
                    <View style={{ gap: 2 }}>
                      {group.items.map((s) => {
                        const active = s.id === sessionId;
                        return (
                          <View
                            key={s.id}
                            style={[
                              styles.drawerSessionRow,
                              active && { backgroundColor: theme.subjectChineseBg },
                            ]}
                          >
                            <Pressable onPress={() => void loadSession(s.id)} style={{ flex: 1 }}>
                              <Text
                                style={[
                                  styles.drawerSessionTitle,
                                  { color: active ? theme.subjectChinese : theme.textPrimary },
                                ]}
                                numberOfLines={1}
                              >
                                {s.title}
                              </Text>
                            </Pressable>
                            <Pressable onPress={() => void handleDeleteSession(s.id)} hitSlop={8}>
                              <FlatIcon name="trash" size={15} color={theme.textMuted} />
                            </Pressable>
                          </View>
                        );
                      })}
                    </View>
                  </View>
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

            {isParent ? (
              <TactilePressable
                onPress={() => void openMetricsDrawer()}
                style={[
                  styles.drawerGearBtn,
                  { backgroundColor: theme.bgSurface, borderColor: theme.border },
                ]}
              >
                <FlatIcon name="sliders" size={18} color={theme.textPrimary} />
              </TactilePressable>
            ) : null}
          </View>
        </Animated.View>
      </View>

      {/* Parent Engine Evaluation & A/B Drawer */}
      <BottomSheetDrawer
        visible={metricsOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="引擎评估与调度"
        onClose={() => setMetricsOpen(false)}
      >
        <View style={{ gap: 14 }}>
          <View>
            <Text style={[styles.metricSectionTitle, { color: theme.textSecondary }]}>
              指定测试引擎（仅影响当前设备提问）
            </Text>
            <View style={[styles.modeGroup, { backgroundColor: theme.bgSubtle, marginTop: 8 }]}>
              {(['auto', 'magpie', 'codex', 'agy'] as const).map((eng) => {
                const active = preferredEngine === eng;
                return (
                  <Pressable
                    key={eng}
                    onPress={() => setPreferredEngine(eng)}
                    style={[
                      styles.modePill,
                      { flex: 1, alignItems: 'center' },
                      active && { backgroundColor: theme.bgSurface },
                    ]}
                  >
                    <Text
                      style={[
                        styles.modeLabel,
                        { color: active ? theme.subjectChinese : theme.textSecondary },
                      ]}
                    >
                      {eng === 'auto' ? '自动交叉' : eng}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View>
            <Text style={[styles.metricSectionTitle, { color: theme.textSecondary }]}>
              各引擎历史表现对比
            </Text>
            {loadingMetrics ? (
              <ActivityIndicator style={{ marginVertical: 16 }} color={theme.subjectChinese} />
            ) : metrics.length === 0 ? (
              <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>暂无答疑统计数据</Text>
            ) : (
              <View style={{ gap: 8, marginTop: 8 }}>
                {metrics.map((m) => {
                  const rate =
                    m.totalRuns > 0 ? Math.round((m.completedRuns / m.totalRuns) * 100) : 0;
                  return (
                    <View
                      key={m.engine}
                      style={[
                        styles.metricCard,
                        { backgroundColor: theme.bgInset, borderColor: theme.border },
                      ]}
                    >
                      <View style={styles.metricCardTop}>
                        <Text style={[styles.metricEngine, { color: theme.textPrimary }]}>
                          {m.engine}
                        </Text>
                        <Text style={[styles.metricSub, { color: theme.textSecondary }]}>
                          {m.totalRuns} 次 · 成功率 {rate}%
                        </Text>
                      </View>
                      <View style={styles.metricStatsRow}>
                        <Text style={[styles.metricStat, { color: theme.textSecondary }]}>
                          首字 {(m.avgTtftMs / 1000).toFixed(1)}s
                        </Text>
                        <Text style={[styles.metricStat, { color: theme.textSecondary }]}>
                          总耗时 {(m.avgDurationMs / 1000).toFixed(1)}s
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </View>
      </BottomSheetDrawer>

      {/* Fullscreen Image Lightbox */}
      <Modal
        visible={Boolean(previewImageUrl)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewImageUrl(null)}
      >
        <Pressable style={styles.lightboxBackdrop} onPress={() => setPreviewImageUrl(null)}>
          {previewImageUrl ? (
            <Image
              source={{ uri: previewImageUrl }}
              style={styles.lightboxImg}
              resizeMode="contain"
            />
          ) : null}
        </Pressable>
      </Modal>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  root: {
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
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.1,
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
    gap: 14,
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
  aiBubble: {
    width: '94%',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.lg,
    borderTopLeftRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  thinkingText: {
    fontSize: 13.5,
  },
  inlineStatus: {
    fontSize: 12,
    marginTop: 6,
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
    lineHeight: 22,
    maxHeight: 36,
    paddingTop: Platform.OS === 'ios' ? 7 : 6,
    paddingBottom: Platform.OS === 'ios' ? 7 : 6,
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
  inlineModeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  inlineModePrimary: {
    fontSize: 13.5,
    fontWeight: '500',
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
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 4, height: 0 },
    elevation: 12,
  },
  drawerSectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 8,
    marginBottom: 10,
    paddingHorizontal: 6,
  },
  drawerFilterScroll: {
    flexGrow: 0,
    marginBottom: 12,
  },
  drawerFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
  },
  drawerFilterPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drawerFilterPillText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  drawerGroup: {
    gap: 4,
  },
  drawerGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  drawerGroupDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  drawerGroupTitle: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  drawerGroupCount: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  drawerList: {
    flex: 1,
  },
  drawerSessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderRadius: radii.md,
    gap: 10,
  },
  drawerSessionTitle: {
    fontSize: 15.5,
    fontWeight: '500',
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
  drawerGearBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyHistory: {
    textAlign: 'center',
    paddingVertical: 24,
    fontSize: 14,
  },
  modeGroup: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: radii.pill,
  },
  modePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  modeLabel: {
    fontSize: 13,
    fontWeight: '600',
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
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  lightboxImg: {
    width: '100%',
    height: '85%',
  },
  metricSectionTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  metricCard: {
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 6,
  },
  metricCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  metricEngine: {
    fontSize: 15,
    fontWeight: '700',
  },
  metricSub: {
    fontSize: 12.5,
  },
  metricStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  metricStat: {
    fontSize: 12.5,
    fontWeight: '500',
  },
});

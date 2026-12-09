import * as ImagePicker from 'expo-image-picker';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Image,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  buildTutorWSUrl,
  deleteTutorSession,
  fetchTutorMessages,
  fetchTutorMetrics,
  fetchTutorSessions,
  presignTutorImageUpload,
  submitTutorFeedback,
  uploadImageToOSS,
  type TutorEngine,
  type TutorEngineMetric,
  type TutorMessageItem,
  type TutorMode,
  type TutorSessionItem,
  type TutorWSFrame,
} from '../api/tutorApi';
import { useAuth } from '../auth/AuthProvider';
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
}

interface PendingImage {
  id: string;
  localUri: string;
  viewUrl?: string;
  uploading: boolean;
  error?: string;
}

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

export function AiTutorTab({
  theme,
  isPhone,
  isLandscapePad,
  onOpenAccount,
  onKeyboardVisibilityChange,
}: AiTutorTabProps) {
  const auth = useAuth();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const token = auth.session?.token ?? '';
  const base = auth.base;
  const isParent = auth.session?.user?.role === 'parent';

  const [mode, setMode] = useState<TutorMode>('socratic');
  const [preferredEngine, setPreferredEngine] = useState<TutorEngine>('auto');
  const [sessionId, setSessionId] = useState<string>('');
  const [messages, setMessages] = useState<TutorMessageItem[]>([]);
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);

  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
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
  const streamingMsgIdRef = useRef<string>('');
  const sessionIdRef = useRef<string>('');
  sessionIdRef.current = sessionId;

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

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: true });
    });
  }, []);

  // Track software keyboard height reliably on both Android (including Android 15 edge-to-edge) and iOS.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      const h = e.endCoordinates?.height ?? 0;
      setKeyboardHeight(h);
      setPlusMenuOpen(false);
      onKeyboardVisibilityChange?.(true);
      scrollToBottom();
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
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
        setSessionId(id);
        setMessages(list);
        setLeftDrawerOpen(false);
        setErrorBanner('');
        setStatusBanner('');
        scrollToBottom();
      } catch (e) {
        setErrorBanner(e instanceof Error ? e.message : '加载历史会话失败');
      }
    },
    [base, token, scrollToBottom],
  );

  const startNewChat = useCallback(() => {
    setSessionId('');
    setMessages([]);
    setActiveTaskId('');
    streamingMsgIdRef.current = '';
    setStatusBanner('');
    setErrorBanner('');
    setLeftDrawerOpen(false);
    setPlusMenuOpen(false);
  }, []);

  // Native WebSocket connection with automatic exponential backoff reconnect.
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
        if (disposed) return;
        attempt = 0;
        setErrorBanner('');
      };

      ws.onmessage = (event) => {
        if (disposed || typeof event.data !== 'string') return;
        let frame: TutorWSFrame;
        try {
          frame = JSON.parse(event.data) as TutorWSFrame;
        } catch {
          return;
        }

        if (frame.type === 'worker.availability') {
          return;
        }

        // Any task frame confirms the server received our message.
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
            const targetId = streamingMsgIdRef.current;
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) => (m.id === targetId ? { ...m, content: m.content + delta } : m)),
              );
              scrollToBottom();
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
            setActiveTaskId('');
            setStatusBanner('');
            if (targetId) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === targetId
                    ? {
                        ...m,
                        id: frame.message_id || m.id,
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
        if (disposed) return;
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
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

    // iOS suspends WebSockets silently in background; force a fresh connection when returning to foreground.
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
        try {
          old?.close();
        } catch {
          // Ignore close errors on dead socket.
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

      const clientMsgId = makeId('cmsg');
      const userMsgId = makeId('u');
      const assistantPlaceholderId = makeId('a');
      streamingMsgIdRef.current = assistantPlaceholderId;

      const now = Math.floor(Date.now() / 1000);
      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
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
      setErrorBanner('');
      setStatusBanner('正在发送给答疑老师...');
      Keyboard.dismiss();
      scrollToBottom();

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

      // Guard against half-open iOS zombie sockets: if no server ACK arrives within 10s, recover cleanly.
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

  const handleFeedback = useCallback(
    async (msgId: string, next: -1 | 1) => {
      if (!token) return;
      const target = messages.find((m) => m.id === msgId);
      const value: -1 | 0 | 1 = target?.feedback === next ? 0 : next;
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, feedback: value } : m)));
      try {
        await submitTutorFeedback(base, token, msgId, value);
      } catch {
        // Non-blocking feedback error.
      }
    },
    [base, token, messages],
  );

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

  const toggleMode = useCallback(() => {
    setMode((prev) =>
      prev === 'socratic' ? 'explain' : prev === 'explain' ? 'chat' : 'socratic',
    );
  }, []);

  const modeLabel = (m: TutorMode) =>
    m === 'explain' ? '直接精讲' : m === 'chat' ? '自由聊天' : '启发引导';

  const keyboardOpen = keyboardHeight > 0;
  // When keyboard is open, bottom FloatingNav is hidden and composer lifts flush above keyboard.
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
      <View style={[styles.guestWrap, { paddingHorizontal: isPhone ? 20 : 32 }]}>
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
  const drawerWidth = Math.min(310, Math.round(screenWidth * 0.82));

  return (
    <View style={styles.root}>
      {/* Minimal Top Bar: Left menu button (opens left session drawer); Right subtle new-chat when in conversation */}
      <View style={[styles.header, { paddingHorizontal: isPhone ? 16 : 28 }]}>
        <TactilePressable
          onPress={() => {
            Keyboard.dismiss();
            setPlusMenuOpen(false);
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

      {/* Error Banner */}
      {errorBanner ? (
        <View
          style={[
            styles.banner,
            { backgroundColor: theme.stateForgotBg, borderColor: theme.stateForgotBorder },
          ]}
        >
          <Text style={[styles.bannerText, { color: theme.stateForgot }]}>{errorBanner}</Text>
          <Pressable onPress={() => setErrorBanner('')} hitSlop={8}>
            <FlatIcon name="close" size={15} color={theme.stateForgot} />
          </Pressable>
        </View>
      ) : null}

      {/* Messages List or Minimal Centered Greeting */}
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={() => {
          if (plusMenuOpen) setPlusMenuOpen(false);
        }}
        contentContainerStyle={[
          styles.listContent,
          { paddingHorizontal: isPhone ? 16 : 28, paddingBottom: 14 },
        ]}
        ListEmptyComponent={
          <Pressable
            style={styles.emptyWrap}
            onPress={() => {
              setPlusMenuOpen(false);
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
                      {statusBanner || '老师正在思考中...'}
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

                {item.status === 'completed' ? (
                  <View style={[styles.aiFooter, { borderTopColor: theme.border }]}>
                    <Text style={[styles.engineTag, { color: theme.textMuted }]}>
                      {item.engineUsed ? item.engineUsed : 'AI'} · {modeLabel(item.mode)}
                    </Text>
                    <View style={styles.feedbackBtns}>
                      <Pressable
                        onPress={() => void handleFeedback(item.id, 1)}
                        hitSlop={8}
                        style={[
                          styles.fbBtn,
                          item.feedback === 1 && { backgroundColor: theme.stateGoodBg },
                        ]}
                      >
                        <FlatIcon
                          name="thumbsUp"
                          size={14}
                          color={item.feedback === 1 ? theme.stateGood : theme.textMuted}
                        />
                      </Pressable>
                      <Pressable
                        onPress={() => void handleFeedback(item.id, -1)}
                        hitSlop={8}
                        style={[
                          styles.fbBtn,
                          item.feedback === -1 && { backgroundColor: theme.stateForgotBg },
                        ]}
                      >
                        <FlatIcon
                          name="thumbsDown"
                          size={14}
                          color={item.feedback === -1 ? theme.stateForgot : theme.textMuted}
                        />
                      </Pressable>
                    </View>
                  </View>
                ) : null}
              </View>
            </View>
          );
        }}
      />

      {/* Composer Area (lifts smoothly above keyboard; hides FloatingNav when keyboard is open) */}
      <View
        style={[
          styles.composerWrap,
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

        {/* Single persistent multiline TextInput: narrow pill when idle, expands to 2-row card on focus/keyboard.
            Always multiline=true so iOS never recreates UITextField -> UITextView on focus (which would dismiss keyboard). */}
        <View
          style={[
            composerExpanded ? styles.composerCard : styles.composerPill,
            { backgroundColor: theme.bgSurface, borderColor: theme.borderStrong },
          ]}
        >
          <View style={composerExpanded ? styles.inputRowExpanded : styles.inputRowCompact}>
            {!composerExpanded ? (
              <Pressable
                onPress={() => setPlusMenuOpen((v) => !v)}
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
                  onPress={() => setPlusMenuOpen((v) => !v)}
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

                <Pressable
                  onPress={toggleMode}
                  style={({ pressed }) => [
                    styles.inlineModeBtn,
                    { backgroundColor: pressed ? theme.bgSubtle : 'transparent' },
                  ]}
                  hitSlop={6}
                >
                  <Text style={[styles.inlineModePrimary, { color: theme.textPrimary }]}>
                    {modeLabel(mode)}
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

      {/* Floating "+" Attachment Popover — absolutely positioned so it NEVER shifts page content */}
      {plusMenuOpen ? (
        <>
          <Pressable
            style={styles.plusBackdrop}
            onPress={() => setPlusMenuOpen(false)}
          />
          <View
            style={[
              styles.plusPopover,
              {
                left: isPhone ? 14 : 24,
                bottom: composerBottomPadding + (composerExpanded ? 112 : 64),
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
          </View>
        </>
      ) : null}

      {/* Left Slide-Over Drawer for Recent Sessions (Reference Image #4) */}
      <Modal
        visible={leftDrawerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setLeftDrawerOpen(false)}
      >
        <View style={styles.drawerOverlay}>
          <View
            style={[
              styles.leftDrawer,
              {
                width: drawerWidth,
                backgroundColor: theme.bgPaper,
                paddingTop: Math.max(16, insets.top + 8),
                paddingBottom: Math.max(20, insets.bottom + 12),
              },
            ]}
          >
            <Text style={[styles.drawerSectionLabel, { color: theme.textMuted }]}>聊天</Text>

            <ScrollView
              style={styles.drawerList}
              contentContainerStyle={{ gap: 4, paddingBottom: 16 }}
              showsVerticalScrollIndicator={false}
            >
              {sessions.length === 0 ? (
                <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>暂无最近答疑</Text>
              ) : (
                sessions.map((s) => {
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
                })
              )}
            </ScrollView>

            {/* Drawer Footer: Prominent "新建" Pill + Optional Parent Metrics Gear (Reference Image #4) */}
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
          </View>

          <Pressable style={styles.drawerBackdrop} onPress={() => setLeftDrawerOpen(false)} />
        </View>
      </Modal>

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
                        <Text style={[styles.metricStat, { color: theme.stateGood }]}>
                          👍 {m.thumbsUp}
                        </Text>
                        <Text style={[styles.metricStat, { color: theme.stateForgot }]}>
                          👎 {m.thumbsDown}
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
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    width: '100%',
    maxWidth: 960,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    paddingBottom: 6,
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
    gap: 12,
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
    width: '92%',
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
  aiFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  engineTag: {
    fontSize: 11.5,
  },
  feedbackBtns: {
    flexDirection: 'row',
    gap: 6,
  },
  fbBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerWrap: {
    paddingTop: 6,
    position: 'relative',
  },
  plusBackdrop: {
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
  composerPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 28,
    paddingHorizontal: 10,
    paddingVertical: 5,
    minHeight: 48,
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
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
  pillModeChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  pillModeText: {
    fontSize: 13,
    fontWeight: '500',
  },
  composerCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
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
    fontSize: 14,
    fontWeight: '600',
  },
  inlineModeHint: {
    fontSize: 13,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerOverlay: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: 'rgba(0,0,0,0.32)',
  },
  leftDrawer: {
    height: '100%',
    paddingHorizontal: 18,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 4, height: 0 },
    elevation: 12,
  },
  drawerBackdrop: {
    flex: 1,
  },
  drawerSectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 8,
    marginBottom: 12,
    paddingHorizontal: 6,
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

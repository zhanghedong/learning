import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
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
}

interface PendingImage {
  id: string;
  localUri: string;
  viewUrl?: string;
  uploading: boolean;
  error?: string;
}

const EXAMPLE_PROMPTS = [
  '二次函数 y = x² - 4x + 3 的顶点坐标怎么求？',
  '这道物理受力分析题，摩擦力方向我总是判断反，怎么理解？',
];

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function AiTutorTab({ theme, isPhone, isLandscapePad, onOpenAccount }: AiTutorTabProps) {
  const auth = useAuth();
  const insets = useSafeAreaInsets();
  const token = auth.session?.token ?? '';
  const base = auth.base;

  const [mode, setMode] = useState<TutorMode>('socratic');
  const [preferredEngine, setPreferredEngine] = useState<TutorEngine>('auto');
  const [sessionId, setSessionId] = useState<string>('');
  const [messages, setMessages] = useState<TutorMessageItem[]>([]);
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metrics, setMetrics] = useState<TutorEngineMetric[]>([]);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const isParent = auth.session?.user?.role === 'parent';

  const [inputText, setInputText] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [workerEngines, setWorkerEngines] = useState<string[]>([]);
  const [wsConnected, setWsConnected] = useState(false);

  const [activeTaskId, setActiveTaskId] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<string>('');
  const [errorBanner, setErrorBanner] = useState<string>('');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<TutorMessageItem>>(null);
  const streamingMsgIdRef = useRef<string>('');

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: true });
    });
  }, []);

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
        setHistoryOpen(false);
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
    setHistoryOpen(false);
  }, []);

  // Native WebSocket connection with automatic exponential backoff reconnect.
  useEffect(() => {
    if (!token) {
      setWsConnected(false);
      setWorkerOnline(null);
      return;
    }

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
        setWsConnected(true);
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
          setWorkerOnline(Boolean(frame.online));
          setWorkerEngines(frame.engines ?? []);
          return;
        }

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
        setWsConnected(false);
        wsRef.current = null;
        const delay = Math.min(1000 * 2 ** attempt, 15000);
        attempt++;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        // onclose handles reconnect cleanly.
      };
    };

    connect();
    void refreshSessions();

    return () => {
      disposed = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [base, token, refreshSessions, scrollToBottom]);

  const processAndUploadImage = useCallback(
    async (rawUri: string) => {
      if (!token) return;
      const itemId = makeId('img');
      setPendingImages((prev) => [...prev, { id: itemId, localUri: rawUri, uploading: true }]);
      setErrorBanner('');

      try {
        // Compress to max 1600px JPEG 0.8 before direct OSS upload.
        const manipulated = await ImageManipulator.manipulateAsync(
          rawUri,
          [{ resize: { width: 1600 } }],
          { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG },
        );
        const presign = await presignTutorImageUpload(base, token, 'image/jpeg', 0);
        await uploadImageToOSS(presign.uploadUrl, manipulated.uri, presign.contentType);
        setPendingImages((prev) =>
          prev.map((img) =>
            img.id === itemId
              ? { ...img, localUri: manipulated.uri, viewUrl: presign.viewUrl, uploading: false }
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
          quality: 0.9,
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
          quality: 0.9,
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
      setErrorBanner('');
      setStatusBanner('正在发送给答疑老师...');
      scrollToBottom();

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
    },
    [inputText, pendingImages, mode, preferredEngine, sessionId, scrollToBottom],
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

  // Reserve room for the bottom FloatingNav dock on Phone / Portrait Pad.
  const bottomDockReserve = isLandscapePad
    ? Math.max(12, insets.bottom)
    : Platform.OS === 'android'
      ? insets.bottom + (isPhone ? 76 : 96)
      : Math.max(76, insets.bottom + (isPhone ? 58 : 74));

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

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
    >
      {/* Top Header */}
      <View
        style={[
          styles.header,
          {
            paddingHorizontal: isPhone ? 16 : 28,
            borderBottomColor: theme.border,
          },
        ]}
      >
        <View style={styles.headerLeft}>
          <Text style={[styles.headerTitle, { color: theme.textPrimary }]}>AI 答疑</Text>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: workerOnline ? theme.stateGoodBg : theme.bgSubtle,
              },
            ]}
          >
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor: !wsConnected
                    ? theme.stateFuzzy
                    : workerOnline
                      ? theme.stateGood
                      : theme.textMuted,
                },
              ]}
            />
            <Text
              style={[
                styles.statusPillText,
                { color: workerOnline ? theme.stateGood : theme.textSecondary },
              ]}
            >
              {!wsConnected
                ? '连接中'
                : workerOnline
                  ? workerEngines.length > 0
                    ? `在线 · ${workerEngines.join('/')}`
                    : '老师在线'
                  : '老师离线'}
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          {isParent ? (
            <TactilePressable
              onPress={() => void openMetricsDrawer()}
              style={[styles.iconBtn, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
            >
              <FlatIcon name="sliders" size={17} color={theme.textPrimary} />
            </TactilePressable>
          ) : null}
          <TactilePressable
            onPress={() => {
              void refreshSessions();
              setHistoryOpen(true);
            }}
            style={[styles.iconBtn, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
          >
            <FlatIcon name="history" size={18} color={theme.textPrimary} />
          </TactilePressable>
          <TactilePressable
            onPress={startNewChat}
            style={[styles.iconBtn, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
          >
            <FlatIcon name="plus" size={18} color={theme.textPrimary} />
          </TactilePressable>
        </View>
      </View>

      {/* Teaching Mode Switch (2 concise modes; AI auto-detects subject) */}
      <View style={[styles.modeRow, { paddingHorizontal: isPhone ? 16 : 28 }]}>
        <View style={[styles.modeGroup, { backgroundColor: theme.bgSubtle }]}>
          {(
            [
              { key: 'socratic', label: '启发引导', hint: '不直接给答案' },
              { key: 'explain', label: '直接精讲', hint: '批改与完整解析' },
            ] as const
          ).map((item) => {
            const active = mode === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => setMode(item.key)}
                style={[
                  styles.modePill,
                  active && {
                    backgroundColor: theme.bgSurface,
                    shadowColor: '#000',
                    shadowOpacity: 0.06,
                    shadowRadius: 4,
                    shadowOffset: { width: 0, height: 1 },
                  },
                ]}
              >
                <Text
                  style={[
                    styles.modeLabel,
                    { color: active ? theme.subjectChinese : theme.textSecondary },
                  ]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[styles.modeHint, { color: theme.textMuted }]} numberOfLines={1}>
          {mode === 'socratic' ? 'AI 自动识科 · 一步步提示思路' : 'AI 自动识科 · 指出错因并讲透'}
        </Text>
      </View>

      {/* Error Banner */}
      {errorBanner ? (
        <View style={[styles.banner, { backgroundColor: theme.stateForgotBg, borderColor: theme.stateForgotBorder }]}>
          <Text style={[styles.bannerText, { color: theme.stateForgot }]}>{errorBanner}</Text>
          <Pressable onPress={() => setErrorBanner('')} hitSlop={8}>
            <FlatIcon name="close" size={15} color={theme.stateForgot} />
          </Pressable>
        </View>
      ) : null}

      {/* Messages */}
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[
          styles.listContent,
          { paddingHorizontal: isPhone ? 16 : 28, paddingBottom: 16 },
        ]}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <View style={[styles.emptyBadge, { backgroundColor: theme.subjectChineseBg }]}>
              <FlatIcon name="sparkles" size={24} color={theme.subjectChinese} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>遇到卡壳的题目？拍下来一起想</Text>
            <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
              支持初高中数学、物理、化学、英语、语文自动识别，公式清晰排版。
            </Text>
            <View style={styles.exampleList}>
              {EXAMPLE_PROMPTS.map((q) => (
                <TactilePressable
                  key={q}
                  onPress={() => handleSend(q)}
                  style={[styles.exampleChip, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
                >
                  <Text style={[styles.exampleText, { color: theme.textPrimary }]}>{q}</Text>
                </TactilePressable>
              ))}
            </View>
          </View>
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
                      {item.engineUsed ? `${item.engineUsed}` : 'AI'} ·{' '}
                      {item.mode === 'explain' ? '精讲' : '引导'}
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

      {/* Composer */}
      <View
        style={[
          styles.composerWrap,
          {
            paddingHorizontal: isPhone ? 12 : 24,
            paddingBottom: bottomDockReserve,
            borderTopColor: theme.border,
            backgroundColor: theme.bgPaper,
          },
        ]}
      >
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

        <View
          style={[
            styles.composerBox,
            { backgroundColor: theme.bgSurface, borderColor: theme.borderStrong },
          ]}
        >
          <Pressable
            onPress={() => void pickImage('camera')}
            style={styles.mediaBtn}
            hitSlop={6}
            disabled={isBusy}
          >
            <FlatIcon name="camera" size={20} color={isBusy ? theme.textMuted : theme.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => void pickImage('library')}
            style={styles.mediaBtn}
            hitSlop={6}
            disabled={isBusy}
          >
            <FlatIcon name="image" size={20} color={isBusy ? theme.textMuted : theme.textSecondary} />
          </Pressable>

          <TextInput
            value={inputText}
            onChangeText={setInputText}
            placeholder="拍题或输入你的疑问..."
            placeholderTextColor={theme.textMuted}
            multiline
            maxLength={4000}
            style={[styles.input, { color: theme.textPrimary }]}
            editable={!isBusy}
          />

          {isBusy ? (
            <TactilePressable
              onPress={handleCancel}
              style={[styles.sendBtn, { backgroundColor: theme.stateForgot }]}
            >
              <FlatIcon name="stop" size={14} color="#FFFFFF" />
            </TactilePressable>
          ) : (
            <TactilePressable
              onPress={() => handleSend()}
              style={[
                styles.sendBtn,
                {
                  backgroundColor:
                    inputText.trim() || pendingImages.some((p) => p.viewUrl)
                      ? theme.subjectChinese
                      : theme.bgSubtle,
                },
              ]}
            >
              <FlatIcon
                name="send"
                size={16}
                color={
                  inputText.trim() || pendingImages.some((p) => p.viewUrl)
                    ? '#FFFFFF'
                    : theme.textMuted
                }
              />
            </TactilePressable>
          )}
        </View>
      </View>

      {/* History Drawer */}
      <BottomSheetDrawer
        visible={historyOpen}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="历史答疑"
        onClose={() => setHistoryOpen(false)}
      >
        {sessions.length === 0 ? (
          <Text style={[styles.emptyHistory, { color: theme.textMuted }]}>暂无历史答疑记录</Text>
        ) : (
          <View style={{ gap: 8 }}>
            {sessions.map((s) => {
              const active = s.id === sessionId;
              return (
                <View
                  key={s.id}
                  style={[
                    styles.sessionRow,
                    {
                      backgroundColor: active ? theme.subjectChineseBg : theme.bgInset,
                      borderColor: active ? theme.subjectChinese : theme.border,
                    },
                  ]}
                >
                  <Pressable onPress={() => void loadSession(s.id)} style={{ flex: 1 }}>
                    <Text
                      style={[styles.sessionTitle, { color: theme.textPrimary }]}
                      numberOfLines={1}
                    >
                      {s.title}
                    </Text>
                    <Text style={[styles.sessionMeta, { color: theme.textMuted }]}>
                      {s.mode === 'explain' ? '直接精讲' : '启发引导'}
                    </Text>
                  </Pressable>
                  <Pressable onPress={() => void handleDeleteSession(s.id)} hitSlop={8}>
                    <FlatIcon name="trash" size={16} color={theme.textMuted} />
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}
      </BottomSheetDrawer>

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
              {(['auto', 'codex', 'agy'] as const).map((eng) => {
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
                  const rate = m.totalRuns > 0 ? Math.round((m.completedRuns / m.totalRuns) * 100) : 0;
                  return (
                    <View
                      key={m.engine}
                      style={[
                        styles.metricCard,
                        { backgroundColor: theme.bgInset, borderColor: theme.border },
                      ]}
                    >
                      <View style={styles.metricCardTop}>
                        <Text style={[styles.metricEngine, { color: theme.textPrimary }]}>{m.engine}</Text>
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
                        <Text style={[styles.metricStat, { color: theme.stateGood }]}>👍 {m.thumbsUp}</Text>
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
            <Image source={{ uri: previewImageUrl }} style={styles.lightboxImg} resizeMode="contain" />
          ) : null}
        </Pressable>
      </Modal>
    </KeyboardAvoidingView>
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
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  modeGroup: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: radii.pill,
  },
  modePill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radii.pill,
  },
  modeLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  modeHint: {
    fontSize: 12,
    flexShrink: 1,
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
    paddingVertical: 48,
    paddingHorizontal: 16,
  },
  emptyBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 6,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 340,
    marginBottom: 20,
  },
  exampleList: {
    width: '100%',
    maxWidth: 440,
    gap: 8,
  },
  exampleChip: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  exampleText: {
    fontSize: 13.5,
    lineHeight: 19,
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
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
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
  composerBox: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderWidth: 1,
    borderRadius: 22,
    paddingLeft: 8,
    paddingRight: 6,
    paddingVertical: 6,
    gap: 4,
  },
  mediaBtn: {
    width: 34,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    maxHeight: 110,
    paddingVertical: 7,
    paddingHorizontal: 4,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyHistory: {
    textAlign: 'center',
    paddingVertical: 24,
    fontSize: 14,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 10,
  },
  sessionTitle: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  sessionMeta: {
    fontSize: 12,
    marginTop: 2,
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

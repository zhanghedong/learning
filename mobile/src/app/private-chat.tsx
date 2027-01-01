import { useRouter } from 'expo-router';
import { AlertCircle, Calendar, Check, CheckCheck, Clock, Settings, X } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../auth/AuthProvider';
import { BackButton } from '../components/BackButton';
import { TactilePressable } from '../components/TactilePressable';
import { ChatComposer } from '../features/privateChat/components/ChatComposer';
import { DateFilterModal } from '../features/privateChat/components/DateFilterModal';
import { EasterEggGate } from '../features/privateChat/components/EasterEggGate';
import { EasterEggSurpriseView } from '../features/privateChat/components/EasterEggSurpriseView';
import { KeyVaultModal } from '../features/privateChat/components/KeyVaultModal';
import { KeyVerifyModal } from '../features/privateChat/components/KeyVerifyModal';
import { MediaViewerModal, type ViewerMedia } from '../features/privateChat/components/MediaViewerModal';
import { SecureChatView } from '../features/privateChat/components/SecureChatView';
import { base64UrlToStandardBase64 } from '../features/privateChat/crypto/encoding';
import { usePrivateChat } from '../features/privateChat/hooks/usePrivateChat';
import { useVoiceRecorder } from '../features/privateChat/hooks/useVoiceRecorder';
import { formatBytes } from '../features/privateChat/storage/mediaCache';
import type { DisplayMessage } from '../features/privateChat/types';
import {
  collectMessageDateCounts,
  filterMessagesByDate,
  formatMessageDateTime,
} from '../features/privateChat/utils/dateFilter';
import { isMessageRead } from '../features/privateChat/utils/readStatus';
import { useTheme } from '../theme/ThemeProvider';

export default function PrivateChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useTheme();
  const auth = useAuth();
  const token = auth.session?.token;
  const userId = auth.session?.user?.id;

  const chat = usePrivateChat(auth.base, token, userId);
  const voice = useVoiceRecorder();
  const [draft, setDraft] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dateFilterOpen, setDateFilterOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [viewerMedia, setViewerMedia] = useState<ViewerMedia | null>(null);
  const [loadingMediaId, setLoadingMediaId] = useState<string | null>(null);

  const dateCounts = useMemo(() => collectMessageDateCounts(chat.messages), [chat.messages]);
  const filteredMessages = useMemo(
    () => filterMessagesByDate(chat.messages, selectedDate),
    [chat.messages, selectedDate],
  );

  // Close transient modals & playback whenever returning to the passcode gate.
  useEffect(() => {
    if (chat.phase === 'portal') {
      setSettingsOpen(false);
      setDateFilterOpen(false);
      setSelectedDate(null);
      setViewerMedia(null);
      voice.stopPlayback();
    }
  }, [chat.phase, voice]);

  const handleBackgroundLock = useCallback(() => {
    setSettingsOpen(false);
    setDateFilterOpen(false);
    setSelectedDate(null);
    setViewerMedia(null);
    voice.stopPlayback();
    chat.lockOnBackground();
  }, [chat, voice]);

  if (!auth.session || !userId) {
    return (
      <View style={[styles.emptyRoot, { backgroundColor: theme.bgPaper }]}>
        <Text style={{ color: theme.textSecondary, fontSize: 15 }}>请先登录竹简账号。</Text>
        <TactilePressable
          onPress={() => router.back()}
          style={[styles.emptyBtn, { backgroundColor: theme.bgSubtle }]}
        >
          <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>返回</Text>
        </TactilePressable>
      </View>
    );
  }

  if (chat.phase === 'portal') {
    return (
      <SecureChatView>
        <EasterEggGate
          busy={chat.gateBusy}
          error={chat.gateError}
          onSubmitCode={(code) => void chat.enterRoom(code)}
          onBack={() => router.back()}
        />
      </SecureChatView>
    );
  }

  if (chat.phase === 'surprise' && chat.activeEgg) {
    return (
      <SecureChatView
        onBackground={handleBackgroundLock}
        onForegroundReturn={() => chat.refreshState()}
      >
        <EasterEggSurpriseView
          apiBase={auth.base}
          egg={chat.activeEgg}
          onContinue={chat.enterChatFromSurprise}
          onBack={() => {
            void chat.leaveRoom();
            router.back();
          }}
        />
      </SecureChatView>
    );
  }

  const peerReady = Boolean(chat.roomState?.currentKeys.A && chat.roomState?.currentKeys.B);
  const canSendText = Boolean(chat.identity && (!peerReady || chat.peerVerified));
  const canSendMedia = Boolean(chat.identity && (!peerReady || chat.peerVerified));

  function handleSend() {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void chat.sendText(text);
  }

  function handleLongPress(msg: DisplayMessage) {
    if (!msg.isMine || msg.status === 'recalled') return;
    const actions: Array<{ text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }> = [];
    if (msg.status === 'failed') {
      actions.push({ text: '重新发送', onPress: () => void chat.retryFailedMessage(msg.messageId) });
    }
    if (msg.status === 'sent') {
      actions.push({
        text: '撤回消息',
        style: 'destructive',
        onPress: () => void chat.recallMessage(msg.messageId),
      });
    }
    actions.push({ text: '取消', style: 'cancel' });
    const statusHint =
      msg.status === 'sent'
        ? isMessageRead(msg, chat.peerReadSeq)
          ? '对方已阅读'
          : '已送达，对方暂未阅读'
        : undefined;
    Alert.alert('消息操作', statusHint, actions);
  }

  const reversedMessages = [...filteredMessages].reverse();

  return (
    <SecureChatView
      onBackground={handleBackgroundLock}
      onForegroundReturn={() => chat.refreshState()}
    >
      <KeyboardAvoidingView
        style={[styles.root, { backgroundColor: theme.bgPaper }]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        {/* Header */}
        <View
          style={[
            styles.header,
            {
              paddingTop: insets.top + 8,
              backgroundColor: theme.bgSurface,
              borderBottomColor: theme.border,
            },
          ]}
        >
          <BackButton
            onPress={() => {
              void chat.leaveRoom();
              router.back();
            }}
          />
          <View style={styles.headerCenter}>
            <Text style={[styles.headerTitle, { color: theme.textPrimary }]}>小纸条</Text>
            <Text style={[styles.headerSub, { color: theme.textMuted }]}>
              {!peerReady
                ? '等待对方加入'
                : !chat.peerVerified
                  ? '待核对校验码'
                  : chat.wsConnected
                    ? '已连接'
                    : '同步中'}
            </Text>
          </View>
          <View style={styles.headerActions}>
            <TactilePressable
              accessibilityLabel="按日期筛选"
              onPress={() => setDateFilterOpen(true)}
              style={[
                styles.headerIconBtn,
                {
                  backgroundColor: selectedDate ? theme.subjectChinese : theme.bgSubtle,
                },
              ]}
            >
              <Calendar
                size={18}
                color={selectedDate ? '#FFFFFF' : theme.textPrimary}
                strokeWidth={2}
              />
            </TactilePressable>
            <TactilePressable
              accessibilityLabel="更多设置"
              onPress={() => {
                void chat.loadDevices();
                void chat.refreshCacheSize();
                setSettingsOpen(true);
              }}
              style={[styles.headerIconBtn, { backgroundColor: theme.bgSubtle }]}
            >
              <Settings size={18} color={theme.textPrimary} strokeWidth={2} />
            </TactilePressable>
          </View>
        </View>

        {/* Active date filter bar */}
        {selectedDate && (
          <View
            style={[
              styles.filterBar,
              {
                backgroundColor: theme.subjectChineseBg,
                borderBottomColor: theme.border,
              },
            ]}
          >
            <Text style={{ color: theme.subjectChinese, fontSize: 13, fontWeight: '600', flex: 1 }}>
              日期筛选：{selectedDate}（共 {filteredMessages.length} 条）
            </Text>
            <TactilePressable
              onPress={() => setSelectedDate(null)}
              style={[styles.clearFilterBtn, { backgroundColor: theme.bgSurface }]}
            >
              <X size={13} color={theme.subjectChinese} strokeWidth={2.4} />
              <Text style={{ color: theme.subjectChinese, fontSize: 12.5, fontWeight: '600' }}>
                取消过滤
              </Text>
            </TactilePressable>
          </View>
        )}

        {/* Status banners */}
        {!!chat.bannerError && (
          <View style={[styles.banner, { backgroundColor: theme.stateForgotBg }]}>
            <Text style={{ color: theme.stateForgot, fontSize: 13 }}>{chat.bannerError}</Text>
          </View>
        )}

        {peerReady && !chat.peerVerified && chat.identity && (
          <TactilePressable
            onPress={() => chat.setVerifyModalOpen(true)}
            style={[styles.banner, { backgroundColor: theme.subjectChineseBg }]}
          >
            <Text style={{ color: theme.subjectChinese, fontSize: 13.5, fontWeight: '600' }}>
              对方设备信息已变更，请点击确认后继续发送 ›
            </Text>
          </TactilePressable>
        )}

        {/* Messages */}
        <FlatList
          data={reversedMessages}
          inverted
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => item.messageId}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyList}>
              <Text style={{ color: theme.textMuted, fontSize: 14, textAlign: 'center' }}>
                {selectedDate
                  ? `${selectedDate} 暂无聊天记录`
                  : !peerReady
                    ? '现在就可以写下想说的话，对方加入后会自动送达。'
                    : '还没有内容，写下第一条吧。'}
              </Text>
              {selectedDate && (
                <TactilePressable
                  onPress={() => setSelectedDate(null)}
                  style={[styles.emptyClearBtn, { backgroundColor: theme.subjectChineseBg }]}
                >
                  <Text style={{ color: theme.subjectChinese, fontSize: 13.5, fontWeight: '600' }}>
                    查看全部聊天记录
                  </Text>
                </TactilePressable>
              )}
            </View>
          }
          renderItem={({ item }) => (
            <View style={[styles.msgRow, item.isMine ? styles.msgRowMine : styles.msgRowPeer]}>
              <TactilePressable
                haptic="none"
                onLongPress={() => handleLongPress(item)}
                onPress={
                  item.status === 'failed'
                    ? () => void chat.retryFailedMessage(item.messageId)
                    : undefined
                }
                style={[
                  styles.bubble,
                  item.isMine
                    ? { backgroundColor: theme.subjectChinese }
                    : { backgroundColor: theme.bgSurface, borderColor: theme.border, borderWidth: 1 },
                ]}
              >
                {item.status === 'recalled' ? (
                  <Text
                    style={{
                      color: item.isMine ? 'rgba(255,255,255,0.72)' : theme.textMuted,
                      fontStyle: 'italic',
                      fontSize: 14,
                    }}
                  >
                    消息已撤回
                  </Text>
                ) : item.status === 'unrecoverable' || item.status === 'decrypt_failed' ? (
                  <Text
                    style={{
                      color: item.isMine ? 'rgba(255,255,255,0.78)' : theme.textMuted,
                      fontSize: 13.5,
                    }}
                  >
                    {item.status === 'unrecoverable' ? '该条历史消息无法在此设备恢复' : '解密失败'}
                  </Text>
                ) : item.kind === 'image' ? (
                  <TactilePressable
                    onPress={async () => {
                      setLoadingMediaId(item.messageId);
                      const uri = await chat.loadMediaForMessage(item);
                      setLoadingMediaId(null);
                      if (uri) setViewerMedia({ kind: 'image', uri });
                    }}
                  >
                    {item.thumbBase64 ? (
                      <Image
                        source={{
                          uri: `data:image/jpeg;base64,${base64UrlToStandardBase64(item.thumbBase64)}`,
                        }}
                        style={styles.thumbImage}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={[styles.mediaPlaceholder, { backgroundColor: 'rgba(0,0,0,0.12)' }]}>
                        <Text style={{ color: item.isMine ? '#FFFFFF' : theme.textPrimary }}>
                          图片（点击查看）
                        </Text>
                      </View>
                    )}
                    {loadingMediaId === item.messageId && (
                      <ActivityIndicator style={styles.mediaSpinner} color="#FFFFFF" />
                    )}
                  </TactilePressable>
                ) : item.kind === 'audio' ? (
                  <TactilePressable
                    onPress={async () => {
                      if (voice.playingId === item.messageId) {
                        voice.stopPlayback();
                        return;
                      }
                      setLoadingMediaId(item.messageId);
                      const uri = await chat.loadMediaForMessage(item);
                      setLoadingMediaId(null);
                      if (uri) void voice.playAudioFile(item.messageId, uri);
                    }}
                    style={styles.audioRow}
                  >
                    {loadingMediaId === item.messageId ? (
                      <ActivityIndicator size="small" color={item.isMine ? '#FFFFFF' : theme.textPrimary} />
                    ) : (
                      <Text style={{ color: item.isMine ? '#FFFFFF' : theme.textPrimary, fontWeight: '600' }}>
                        {voice.playingId === item.messageId ? '■ 停止播放' : '▶ 语音消息'} ·{' '}
                        {Math.max(1, Math.round((item.durationMs ?? 1000) / 1000))}″
                      </Text>
                    )}
                  </TactilePressable>
                ) : item.kind === 'video' ? (
                  <TactilePressable
                    onPress={async () => {
                      setLoadingMediaId(item.messageId);
                      const uri = await chat.loadMediaForMessage(item);
                      setLoadingMediaId(null);
                      if (uri) setViewerMedia({ kind: 'video', uri });
                    }}
                    style={[styles.mediaPlaceholder, { backgroundColor: 'rgba(0,0,0,0.22)' }]}
                  >
                    {loadingMediaId === item.messageId ? (
                      <ActivityIndicator color="#FFFFFF" />
                    ) : (
                      <Text style={{ color: '#FFFFFF', fontWeight: '700' }}>
                        ▶ 视频 · {Math.max(1, Math.round((item.durationMs ?? 1000) / 1000))}″
                      </Text>
                    )}
                  </TactilePressable>
                ) : (
                  <Text
                    selectable
                    style={[
                      styles.bubbleText,
                      { color: item.isMine ? '#FFFFFF' : theme.textPrimary },
                    ]}
                  >
                    {item.text}
                  </Text>
                )}

                <View style={styles.metaRow}>
                  <Text
                    style={[
                      styles.metaText,
                      { color: item.isMine ? 'rgba(255,255,255,0.72)' : theme.textMuted },
                    ]}
                  >
                    {formatMessageDateTime(item.createdAt)}
                    {item.isMine && item.status === 'waiting_peer' ? ' · 待对方加入后送达' : ''}
                    {item.isMine && item.status === 'failed' ? ' · 发送失败（点此重发）' : ''}
                  </Text>
                  {item.isMine && (item.status === 'sending' || item.status === 'waiting_peer') && (
                    <Clock size={11} color="rgba(255,255,255,0.72)" strokeWidth={2.2} />
                  )}
                  {item.isMine && item.status === 'failed' && (
                    <AlertCircle size={12} color="#FFD6D6" strokeWidth={2.2} />
                  )}
                  {item.isMine && item.status === 'sent' &&
                    (isMessageRead(item, chat.peerReadSeq) ? (
                      <CheckCheck size={14} color="#FFFFFF" strokeWidth={2.3} />
                    ) : (
                      <Check size={13} color="rgba(255,255,255,0.78)" strokeWidth={2.2} />
                    ))}
                </View>
              </TactilePressable>
            </View>
          )}
        />

        {/* Frosted-glass composer matching AiTutorTab style + hold-to-talk voice */}
        <ChatComposer
          value={draft}
          onChangeText={setDraft}
          placeholder={peerReady && !chat.peerVerified ? '请先确认校验码…' : '写点什么…'}
          canSendText={canSendText}
          canSendMedia={canSendMedia}
          uploadingMedia={chat.uploadingMedia}
          uploadProgress={chat.uploadProgress}
          recording={voice.recording}
          recordMs={voice.recordMs}
          bottomInset={insets.bottom}
          onSendText={handleSend}
          onPickImage={() => void chat.sendImage()}
          onTakePhoto={() => void chat.takePhoto()}
          onPickVideo={() => void chat.sendVideo()}
          onRecordVideo={() => void chat.recordVideo()}
          onStartVoice={voice.startRecording}
          onStopVoiceAndSend={async () => {
            const res = await voice.stopRecording();
            if (res) void chat.sendAudio(res.uri, res.durationMs);
          }}
          onCancelVoice={voice.cancelRecording}
        />
      </KeyboardAvoidingView>

      {/* Vault Setup / Unlock / Rewrap / Reset */}
      <KeyVaultModal
        visible={chat.vaultModalMode !== null}
        mode={chat.vaultModalMode ?? 'unlock'}
        busy={chat.vaultBusy}
        error={chat.vaultError}
        onCreate={(p, pwd) => void chat.handleCreateVault(p, pwd)}
        onUnlock={(p) => void chat.handleUnlockVault(p)}
        onRewrap={(p, pwd) => void chat.handleRewrapVault(p, pwd)}
        onReset={(p, pwd) => void chat.handleResetVault(p, pwd)}
        onSwitchToReset={() => chat.setVaultModalMode('reset')}
        onClose={() => {
          if (!chat.identity) {
            void chat.leaveRoom();
          } else {
            chat.setVaultModalMode(null);
          }
        }}
      />

      {/* Safety Number Verification */}
      <KeyVerifyModal
        visible={chat.verifyModalOpen}
        safetyNumber={chat.safetyNumber}
        keyVersionA={chat.roomState?.currentKeys.A?.keyVersion ?? 0}
        keyVersionB={chat.roomState?.currentKeys.B?.keyVersion ?? 0}
        alreadyVerified={chat.peerVerified}
        onConfirm={() => void chat.confirmSafetyNumber()}
        onRefresh={() => void chat.refreshState()}
        onExit={() => {
          chat.setVerifyModalOpen(false);
          if (!chat.peerVerified) {
            void chat.leaveRoom();
          }
        }}
      />

      {/* Security & Devices Sheet */}
      <Modal
        visible={settingsOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setSettingsOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.settingsCard, { backgroundColor: theme.bgSurface }]}>
            <Text style={[styles.settingsTitle, { color: theme.textPrimary }]}>更多设置</Text>
            <TactilePressable
              onPress={() => {
                setSettingsOpen(false);
                chat.setVerifyModalOpen(true);
              }}
              style={[styles.settingsRow, { backgroundColor: theme.bgPaper }]}
            >
              <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>查看 / 核对安全码</Text>
            </TactilePressable>
            <TactilePressable
              onPress={() => {
                setSettingsOpen(false);
                chat.setVaultModalMode('rewrap');
              }}
              style={[styles.settingsRow, { backgroundColor: theme.bgPaper }]}
            >
              <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>
                {chat.roomState?.myVault
                  ? '更换云端恢复密钥（已开启备份）'
                  : '开启云端备份（换机可恢复记录）'}
              </Text>
            </TactilePressable>
            <TactilePressable
              onPress={() => {
                Alert.alert(
                  '清空本地媒体缓存',
                  `当前缓存占用 ${formatBytes(chat.cacheBytes)}。清空仅删除本机缓存文件，不影响云端记录，后续可随时重新查看。`,
                  [
                    { text: '取消', style: 'cancel' },
                    {
                      text: '一键清空',
                      style: 'destructive',
                      onPress: () => {
                        voice.stopPlayback();
                        void chat.clearLocalMediaCache();
                      },
                    },
                  ],
                );
              }}
              style={[styles.settingsRow, { backgroundColor: theme.bgPaper }]}
            >
              <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>
                一键清空本地媒体缓存（{formatBytes(chat.cacheBytes)}）
              </Text>
            </TactilePressable>
            <TactilePressable
              onPress={() => {
                setSettingsOpen(false);
                chat.setVaultModalMode('reset');
              }}
              style={[styles.settingsRow, { backgroundColor: theme.bgPaper }]}
            >
              <Text style={{ color: theme.stateForgot, fontWeight: '600' }}>重置身份密钥</Text>
            </TactilePressable>

            <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 4 }}>
              当前已登记设备（{chat.devices.length}）
            </Text>
            {chat.devices.slice(0, 5).map((d) => (
              <View key={d.deviceId} style={[styles.deviceRow, { borderColor: theme.border }]}>
                <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5 }}>
                  {d.label || d.deviceId.slice(0, 12)} {d.isCurrent ? '（本机）' : ''}
                  {d.revokedAt ? ' · 已撤销' : ''}
                </Text>
                {!d.isCurrent && !d.revokedAt && (
                  <TactilePressable
                    onPress={() => {
                      Alert.prompt?.(
                        '撤销该设备',
                        '请输入竹简登录密码以移除该设备：',
                        (pwd) => {
                          if (pwd) void chat.revokeOtherDevice(d.deviceId, pwd).catch((e) => Alert.alert('撤销失败', e instanceof Error ? e.message : '请重试'));
                        },
                        'secure-text',
                      );
                    }}
                  >
                    <Text style={{ color: theme.stateForgot, fontSize: 13, fontWeight: '600' }}>撤销</Text>
                  </TactilePressable>
                )}
              </View>
            ))}

            <TactilePressable
              onPress={() => setSettingsOpen(false)}
              style={[styles.closeSettingsBtn, { backgroundColor: theme.bgSubtle }]}
            >
              <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>关闭</Text>
            </TactilePressable>
          </View>
        </View>
      </Modal>
      {/* Date filter calendar */}
      <DateFilterModal
        visible={dateFilterOpen}
        selectedDate={selectedDate}
        dateCounts={dateCounts}
        onSelectDate={(dateKey) => {
          setSelectedDate(dateKey);
          setDateFilterOpen(false);
        }}
        onClearFilter={() => {
          setSelectedDate(null);
          setDateFilterOpen(false);
        }}
        onClose={() => setDateFilterOpen(false)}
      />
      {/* In-app protected media viewer */}
      <MediaViewerModal media={viewerMedia} onClose={() => setViewerMedia(null)} />
    </SecureChatView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  emptyRoot: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 },
  emptyBtn: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: 999 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  headerCenter: { flex: 1, alignItems: 'center' },
  headerTitle: { fontSize: 16.5, fontWeight: '700' },
  headerSub: { fontSize: 11.5, marginTop: 2 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  clearFilterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  banner: { paddingHorizontal: 16, paddingVertical: 10 },
  listContent: { paddingHorizontal: 14, paddingVertical: 16, gap: 10 },
  emptyList: { paddingVertical: 48, paddingHorizontal: 24, alignItems: 'center', gap: 12 },
  emptyClearBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999 },
  msgRow: { flexDirection: 'row', marginVertical: 3 },
  msgRowMine: { justifyContent: 'flex-end' },
  msgRowPeer: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '80%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  bubbleText: { fontSize: 15.5, lineHeight: 22 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  metaText: { fontSize: 11 },
  composerWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 8,
  },
  mediaBar: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  mediaChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  thumbImage: { width: 180, height: 180, borderRadius: 10 },
  mediaPlaceholder: {
    width: 180,
    height: 72,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  mediaSpinner: { position: 'absolute', alignSelf: 'center', top: '42%' },
  audioRow: { paddingVertical: 4, paddingHorizontal: 2 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15.5,
  },
  sendBtn: {
    height: 42,
    paddingHorizontal: 18,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
    padding: 16,
  },
  settingsCard: { borderRadius: 20, padding: 20, gap: 10 },
  settingsTitle: { fontSize: 18, fontWeight: '700', marginBottom: 4 },
  settingsRow: { padding: 14, borderRadius: 12 },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  closeSettingsBtn: {
    height: 46,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
});

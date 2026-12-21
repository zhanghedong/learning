import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  archiveCramSession,
  feedCramCardsToSrs,
  upsertCramHistory,
  upsertCramSession,
} from '../api/learningApi';
import type { RemoteNode } from '../api/learningApi';
import {
  advanceCramRound,
  buildDefaultCramTitle,
  createCramSession,
  filterCramCards,
  gradeCramCard,
  summarizeCramSession,
  updateCramCardHistory,
  type CramCardHistory,
  type CramFilterMode,
  type CramGradeResult,
  type CramSession,
} from '../domain/cram';
import { poemRecallPrompt } from '../domain/poemRecall';
import { todayInTimezone, type CardState, type LocalCard } from '../domain/srs';
import { formatStudyDuration } from '../domain/studyTimer';
import { learningStore } from '../storage/database';
import type { LocalTextbookRow } from '../storage/learningDb';
import { radii, spacing, type ThemeColors } from '../theme/tokens';
import { triggerHaptic } from '../utils/haptics';
import { speakSafe } from '../utils/tts';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';

interface CramModalProps {
  visible: boolean;
  onClose: () => void;
  theme: ThemeColors;
  textbooks: LocalTextbookRow[];
  nodes: RemoteNode[];
  cards: LocalCard[];
  states: Record<string, CardState>;
  timezone: string;
  sessions: CramSession[];
  cardHistory: Record<string, CramCardHistory>;
  authBase: string;
  authToken?: string;
  initialSessionId?: string | null;
  onDataChanged: () => Promise<void> | void;
}

type CramView = 'hub' | 'study' | 'round_done' | 'summary';

function tomorrowInTimezone(tz: string): string {
  const today = todayInTimezone(tz);
  const dt = new Date(`${today}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function makeCramId(): string {
  return `cram_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function CramModal({
  visible,
  onClose,
  theme,
  textbooks,
  nodes,
  cards,
  states,
  timezone,
  sessions,
  cardHistory,
  authBase,
  authToken,
  initialSessionId,
  onDataChanged,
}: CramModalProps) {
  const { width } = useWindowDimensions();
  const isWide = width >= 760;

  const [view, setView] = useState<CramView>('hub');
  const [activeSession, setActiveSession] = useState<CramSession | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [fedToSrs, setFedToSrs] = useState(false);
  const [feedingSrs, setFeedingSrs] = useState(false);

  // Setup state in Hub
  const [expandedBookId, setExpandedBookId] = useState<string>('');
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [filterMode, setFilterMode] = useState<CramFilterMode>('all');
  const [shuffle, setShuffle] = useState(false);
  const [customTitle, setCustomTitle] = useState('');

  const cardShownAtRef = useRef<number>(Date.now());
  const touchedInSessionRef = useRef<Set<string>>(new Set());

  const cardMap = useMemo(() => {
    const m = new Map<string, LocalCard>();
    for (const c of cards) m.set(c.id, c);
    return m;
  }, [cards]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, RemoteNode>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  const nodesByBook = useMemo(() => {
    const m = new Map<string, RemoteNode[]>();
    for (const n of nodes) {
      const arr = m.get(n.textbookId) ?? [];
      arr.push(n);
      m.set(n.textbookId, arr);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => a.sortOrder - b.sortOrder);
    }
    return m;
  }, [nodes]);

  const cardCountByNode = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards) {
      if (c.archived) continue;
      m.set(c.nodeId, (m.get(c.nodeId) ?? 0) + 1);
    }
    return m;
  }, [cards]);

  // Open directly into an active session if initialSessionId is passed
  useEffect(() => {
    if (!visible) return;
    setFedToSrs(false);
    if (initialSessionId) {
      const found = sessions.find((s) => s.id === initialSessionId);
      if (found && found.status === 'active') {
        setActiveSession(found);
        setFlipped(false);
        touchedInSessionRef.current = new Set();
        cardShownAtRef.current = Date.now();
        setView(found.roundQueue.length === 0 && found.retryQueue.length > 0 ? 'round_done' : 'study');
        return;
      }
    }
    setView('hub');
    setActiveSession(null);
    if (!expandedBookId && textbooks.length > 0) {
      setExpandedBookId(textbooks[0].id);
    }
  }, [visible, initialSessionId]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions],
  );
  const completedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'completed').slice(0, 15),
    [sessions],
  );

  // Preview cards matching current node selection + filterMode
  const selectedRawCards = useMemo(() => {
    if (selectedNodeIds.length === 0) return [];
    const set = new Set(selectedNodeIds);
    return cards.filter((c) => !c.archived && set.has(c.nodeId));
  }, [cards, selectedNodeIds]);

  const previewCounts = useMemo(() => ({
    all: filterCramCards(selectedRawCards, states, cardHistory, 'all').length,
    weak: filterCramCards(selectedRawCards, states, cardHistory, 'weak').length,
    history_miss: filterCramCards(selectedRawCards, states, cardHistory, 'history_miss').length,
  }), [selectedRawCards, states, cardHistory]);

  const filteredSelectedCards = useMemo(
    () => filterCramCards(selectedRawCards, states, cardHistory, filterMode),
    [selectedRawCards, states, cardHistory, filterMode],
  );

  const persistSession = async (sess: CramSession) => {
    await learningStore.saveCramSession(sess, true);
    if (authToken) {
      upsertCramSession(authBase, authToken, sess)
        .then(() => learningStore.markCramSessionSynced(sess.id))
        .catch(() => {});
    }
  };

  const toggleNode = (nodeId: string) => {
    setSelectedNodeIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
    );
  };

  const toggleWholeBook = (bookId: string) => {
    const bookNodes = (nodesByBook.get(bookId) ?? []).map((n) => n.id);
    if (bookNodes.length === 0) return;
    const allSelected = bookNodes.every((id) => selectedNodeIds.includes(id));
    if (allSelected) {
      setSelectedNodeIds((prev) => prev.filter((id) => !bookNodes.includes(id)));
    } else {
      setSelectedNodeIds((prev) => Array.from(new Set([...prev, ...bookNodes])));
    }
  };

  const startNewSession = async (
    nodeIds: string[],
    targetCards: LocalCard[],
    mode: CramFilterMode,
    useShuffle: boolean,
    explicitTitle?: string,
  ) => {
    if (targetCards.length === 0) {
      Alert.alert('没有符合条件的卡片', '请调整所选单元或切换筛选范围。');
      return;
    }
    const titles = nodeIds.map((id) => nodeMap.get(id)?.title ?? '').filter(Boolean);
    const title = (explicitTitle ?? '').trim() || buildDefaultCramTitle(titles);
    const sess = createCramSession({
      id: makeCramId(),
      title,
      nodeIds,
      cardIds: targetCards.map((c) => c.id),
      filterMode: mode,
      shuffle: useShuffle,
    });
    await persistSession(sess);
    await onDataChanged();
    setActiveSession(sess);
    setFlipped(false);
    setFedToSrs(false);
    touchedInSessionRef.current = new Set();
    cardShownAtRef.current = Date.now();
    setView('study');
  };

  const handleRestartFromSession = async (prev: CramSession, onlyMissed = false) => {
    const nodeSet = new Set(prev.nodeIds);
    let pool = cards.filter((c) => !c.archived && nodeSet.has(c.nodeId));
    if (onlyMissed) {
      const missedSet = new Set(Object.keys(prev.missCounts).filter((k) => prev.missCounts[k] > 0));
      pool = pool.filter((c) => missedSet.has(c.id));
    } else {
      pool = filterCramCards(pool, states, cardHistory, prev.filterMode);
    }
    const suffix = onlyMissed ? '（易错重刷）' : '';
    const baseTitle = prev.title.replace(/（易错重刷）$/, '');
    await startNewSession(prev.nodeIds, pool, onlyMissed ? 'history_miss' : prev.filterMode, prev.shuffle, `${baseTitle}${suffix}`);
  };

  const handleResumeSession = (sess: CramSession) => {
    setActiveSession(sess);
    setFlipped(false);
    setFedToSrs(false);
    touchedInSessionRef.current = new Set();
    cardShownAtRef.current = Date.now();
    setView(sess.roundQueue.length === 0 && sess.retryQueue.length > 0 ? 'round_done' : 'study');
  };

  const handleArchiveSession = async (sessId: string) => {
    await learningStore.archiveCramSessionLocal(sessId);
    if (authToken) {
      archiveCramSession(authBase, authToken, sessId).catch(() => {});
    }
    await onDataChanged();
  };

  const handleGrade = async (result: CramGradeResult) => {
    if (!activeSession) return;
    const currentCardId = activeSession.roundQueue[0];
    if (!currentCardId) return;

    triggerHaptic(result === 'pass' ? 'light' : 'medium');
    const elapsed = Math.min(60_000, Math.max(0, Date.now() - cardShownAtRef.current));
    const nowIso = new Date().toISOString();

    const outcome = gradeCramCard(activeSession, currentCardId, result, nowIso, elapsed);
    const isFirstTouch = !touchedInSessionRef.current.has(currentCardId);
    touchedInSessionRef.current.add(currentCardId);
    const updatedHist = updateCramCardHistory(cardHistory[currentCardId], currentCardId, result, isFirstTouch, nowIso);

    setActiveSession(outcome.session);
    setFlipped(false);
    cardShownAtRef.current = Date.now();

    await Promise.all([
      persistSession(outcome.session),
      learningStore.saveCramCardHistory(updatedHist, true),
    ]);
    if (authToken) {
      upsertCramHistory(authBase, authToken, [updatedHist])
        .then(() => learningStore.markCramHistorySynced([updatedHist.cardId]))
        .catch(() => {});
    }

    if (outcome.completed) {
      await onDataChanged();
      setView('summary');
    } else if (outcome.roundFinished) {
      await onDataChanged();
      setView('round_done');
    }
  };

  const handleAdvanceRound = async () => {
    if (!activeSession) return;
    const next = advanceCramRound(activeSession);
    setActiveSession(next);
    setFlipped(false);
    cardShownAtRef.current = Date.now();
    await persistSession(next);
    await onDataChanged();
    setView('study');
  };

  const handleFeedMissedToSrs = async (missedIds: string[]) => {
    if (missedIds.length === 0 || feedingSrs || fedToSrs) return;
    setFeedingSrs(true);
    try {
      const tomorrow = tomorrowInTimezone(timezone);
      await learningStore.applyCramFeedSrsLocal(missedIds, tomorrow);
      if (authToken) {
        await feedCramCardsToSrs(authBase, authToken, missedIds, tomorrow).catch(() => {});
      }
      setFedToSrs(true);
      await onDataChanged();
    } finally {
      setFeedingSrs(false);
    }
  };

  const currentCard = activeSession && activeSession.roundQueue.length > 0
    ? cardMap.get(activeSession.roundQueue[0]) ?? null
    : null;

  const summary = activeSession ? summarizeCramSession(activeSession) : null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.bgPaper }} edges={['top', 'bottom']}>
        {view === 'hub' && (
          <View style={{ flex: 1 }}>
            <View style={[styles.header, { borderBottomColor: theme.border }]}>
              <TactilePressable haptic="light" onPress={onClose} style={styles.iconBtn}>
                <FlatIcon name="close" size={20} color={theme.textPrimary} />
              </TactilePressable>
              <Text style={[styles.headerTitle, { color: theme.textPrimary }]}>考前单元速刷</Text>
              <View style={{ width: 38 }} />
            </View>

            <ScrollView
              contentContainerStyle={[
                styles.scrollBody,
                isWide && { maxWidth: 720, width: '100%', alignSelf: 'center' },
              ]}
            >
              {/* Active sessions */}
              {activeSessions.length > 0 && (
                <View style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>进行中的速刷</Text>
                  {activeSessions.map((s) => {
                    const left = s.roundQueue.length + s.retryQueue.length;
                    return (
                      <View key={s.id} style={[styles.card, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                        <View style={{ flex: 1, gap: 4 }}>
                          <Text style={[styles.itemTitle, { color: theme.textPrimary }]} numberOfLines={1}>
                            {s.title}
                          </Text>
                          <Text style={[styles.itemSub, { color: theme.textSecondary }]}>
                            第 {s.round} 轮 · 已过 {s.masteredIds.length}/{s.totalCards} · 剩 {left} 张
                          </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <TactilePressable
                            haptic="light"
                            onPress={() => handleResumeSession(s)}
                            style={[styles.primaryChip, { backgroundColor: theme.subjectChinese }]}
                          >
                            <Text style={{ color: '#FFFFFF', fontSize: 13.5, fontWeight: '600' }}>继续</Text>
                          </TactilePressable>
                          <TactilePressable
                            haptic="light"
                            onPress={() => handleArchiveSession(s.id)}
                            style={[styles.ghostIconBtn, { backgroundColor: theme.bgSubtle }]}
                          >
                            <FlatIcon name="trash" size={15} color={theme.textMuted} />
                          </TactilePressable>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}

              {/* Create new cram session */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>按单元新建速刷</Text>
                <View style={[styles.setupCard, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                  {textbooks.length === 0 ? (
                    <Text style={{ color: theme.textSecondary, fontSize: 14, paddingVertical: 12 }}>
                      暂无已下载教材，请先在教材库同步教材。
                    </Text>
                  ) : (
                    textbooks.map((book) => {
                      const bNodes = nodesByBook.get(book.id) ?? [];
                      if (bNodes.length === 0) return null;
                      const expanded = expandedBookId === book.id;
                      const selectedInBook = bNodes.filter((n) => selectedNodeIds.includes(n.id)).length;
                      const allInBook = selectedInBook === bNodes.length;
                      return (
                        <View key={book.id} style={[styles.bookGroup, { borderBottomColor: theme.border }]}>
                          <Pressable
                            onPress={() => setExpandedBookId(expanded ? '' : book.id)}
                            style={styles.bookHeader}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={[styles.bookTitle, { color: theme.textPrimary }]} numberOfLines={1}>
                                {book.title}
                              </Text>
                              <Text style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
                                {selectedInBook > 0 ? `已选 ${selectedInBook}/${bNodes.length} 节` : `共 ${bNodes.length} 节`}
                              </Text>
                            </View>
                            <TactilePressable
                              haptic="light"
                              onPress={() => toggleWholeBook(book.id)}
                              style={[
                                styles.miniToggleBtn,
                                { backgroundColor: allInBook ? theme.subjectChinese : theme.bgSubtle },
                              ]}
                            >
                              <Text style={{ fontSize: 12, fontWeight: '600', color: allInBook ? '#FFFFFF' : theme.textSecondary }}>
                                {allInBook ? '取消全选' : '全选'}
                              </Text>
                            </TactilePressable>
                          </Pressable>

                          {expanded && (
                            <View style={styles.nodeGrid}>
                              {bNodes.map((n) => {
                                const checked = selectedNodeIds.includes(n.id);
                                const cnt = cardCountByNode.get(n.id) ?? 0;
                                return (
                                  <TactilePressable
                                    key={n.id}
                                    haptic="light"
                                    onPress={() => toggleNode(n.id)}
                                    style={[
                                      styles.nodeChip,
                                      {
                                        backgroundColor: checked ? theme.subjectChinese : theme.bgSubtle,
                                        borderColor: checked ? theme.subjectChinese : theme.border,
                                      },
                                    ]}
                                  >
                                    <Text
                                      numberOfLines={1}
                                      style={{
                                        fontSize: 13,
                                        fontWeight: checked ? '600' : '500',
                                        color: checked ? '#FFFFFF' : theme.textPrimary,
                                        flexShrink: 1,
                                      }}
                                    >
                                      {n.title}
                                    </Text>
                                    <Text
                                      style={{
                                        fontSize: 12,
                                        color: checked ? 'rgba(255,255,255,0.85)' : theme.textMuted,
                                      }}
                                    >
                                      {cnt}
                                    </Text>
                                  </TactilePressable>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      );
                    })
                  )}

                  {/* Filter mode */}
                  <View style={{ marginTop: 14, gap: 10 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: theme.textSecondary }}>筛选范围</Text>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {(
                        [
                          ['all', `全部 (${previewCounts.all})`],
                          ['weak', `薄弱卡 (${previewCounts.weak})`],
                          ['history_miss', `历史错卡 (${previewCounts.history_miss})`],
                        ] as Array<[CramFilterMode, string]>
                      ).map(([mode, label]) => {
                        const active = filterMode === mode;
                        return (
                          <TactilePressable
                            key={mode}
                            haptic="light"
                            onPress={() => setFilterMode(mode)}
                            style={[
                              styles.filterPill,
                              {
                                backgroundColor: active ? theme.subjectChinese : theme.bgSubtle,
                              },
                            ]}
                          >
                            <Text style={{ fontSize: 12.5, fontWeight: '600', color: active ? '#FFFFFF' : theme.textPrimary }}>
                              {label}
                            </Text>
                          </TactilePressable>
                        );
                      })}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
                      <Text style={{ fontSize: 14, color: theme.textPrimary }}>随机打乱顺序</Text>
                      <Switch
                        value={shuffle}
                        onValueChange={setShuffle}
                        trackColor={{ false: theme.bgSubtle, true: theme.subjectChinese }}
                      />
                    </View>

                    <TextInput
                      value={customTitle}
                      onChangeText={setCustomTitle}
                      placeholder="可选名称，如：期中英语冲刺（留空自动生成）"
                      placeholderTextColor={theme.textMuted}
                      style={[
                        styles.titleInput,
                        { backgroundColor: theme.bgSubtle, color: theme.textPrimary, borderColor: theme.border },
                      ]}
                    />

                    <TactilePressable
                      haptic="medium"
                      disabled={filteredSelectedCards.length === 0}
                      onPress={() =>
                        void startNewSession(
                          selectedNodeIds,
                          filteredSelectedCards,
                          filterMode,
                          shuffle,
                          customTitle,
                        )
                      }
                      style={[
                        styles.startBtn,
                        {
                          backgroundColor:
                            filteredSelectedCards.length > 0 ? theme.subjectChinese : theme.bgSubtle,
                        },
                      ]}
                    >
                      <FlatIcon
                        name="play"
                        size={16}
                        color={filteredSelectedCards.length > 0 ? '#FFFFFF' : theme.textMuted}
                      />
                      <Text
                        style={{
                          fontSize: 16,
                          fontWeight: '700',
                          color: filteredSelectedCards.length > 0 ? '#FFFFFF' : theme.textMuted,
                        }}
                      >
                        开始速刷（{filteredSelectedCards.length} 张）
                      </Text>
                    </TactilePressable>
                  </View>
                </View>
              </View>

              {/* Completed history for one-tap restart on midterms/finals */}
              {completedSessions.length > 0 && (
                <View style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>历史通关记录（月考 / 期中 / 期末可再刷）</Text>
                  {completedSessions.map((s) => {
                    const sm = summarizeCramSession(s);
                    const dateLabel = (s.completedAt || s.updatedAt).slice(5, 10);
                    return (
                      <View key={s.id} style={[styles.card, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                        <View style={{ flex: 1, gap: 4 }}>
                          <Text style={[styles.itemTitle, { color: theme.textPrimary }]} numberOfLines={1}>
                            {s.title}
                          </Text>
                          <Text style={[styles.itemSub, { color: theme.textSecondary }]}>
                            {dateLabel} · {s.totalCards} 张 · 一遍过 {sm.firstPassRate}%
                          </Text>
                        </View>
                        <TactilePressable
                          haptic="light"
                          onPress={() => void handleRestartFromSession(s, false)}
                          style={[styles.secondaryChip, { borderColor: theme.subjectChinese }]}
                        >
                          <FlatIcon name="refresh" size={13} color={theme.subjectChinese} />
                          <Text style={{ color: theme.subjectChinese, fontSize: 13, fontWeight: '600' }}>再刷一遍</Text>
                        </TactilePressable>
                      </View>
                    );
                  })}
                </View>
              )}
            </ScrollView>
          </View>
        )}

        {view === 'study' && activeSession && currentCard && (
          <View style={[styles.studyWrap, isWide && { maxWidth: 680, width: '100%', alignSelf: 'center' }]}>
            {/* Top progress bar */}
            <View style={styles.studyTopBar}>
              <TactilePressable
                haptic="light"
                onPress={() => {
                  void onDataChanged();
                  setView('hub');
                }}
                style={styles.iconBtn}
              >
                <FlatIcon name="back" size={20} color={theme.textPrimary} />
              </TactilePressable>
              <View style={{ flex: 1, gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '700', color: theme.textPrimary }}>
                    第 {activeSession.round} 轮 · 已过 {activeSession.masteredIds.length}/{activeSession.totalCards}
                  </Text>
                  <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.textSecondary }}>
                    待巩固 {activeSession.retryQueue.length}
                  </Text>
                </View>
                <View style={[styles.progressTrack, { backgroundColor: theme.bgSubtle }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: theme.subjectChinese,
                        width: `${activeSession.totalCards > 0 ? Math.round((activeSession.masteredIds.length / activeSession.totalCards) * 100) : 0}%`,
                      },
                    ]}
                  />
                </View>
              </View>
            </View>

            {/* Card surface */}
            <Pressable
              onPress={() => {
                if (!flipped) {
                  triggerHaptic('light');
                  setFlipped(true);
                }
              }}
              style={[styles.flashcard, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}
            >
              <Text style={[styles.cardMeta, { color: theme.textMuted }]}>
                {String(currentCard.prompt.meta ?? activeSession.title)}
              </Text>

              <ScrollView
                style={{ flex: 1, width: '100%' }}
                contentContainerStyle={styles.cardContent}
                showsVerticalScrollIndicator={false}
              >
                {/* Prompt */}
                {currentCard.templateType === 'english' && (
                  <Text style={[styles.promptText, { color: theme.textPrimary }]}>
                    {String(currentCard.prompt.zh ?? currentCard.prompt.word ?? '')}
                  </Text>
                )}
                {currentCard.templateType === 'word' && (
                  <View style={{ alignItems: 'center', gap: 8 }}>
                    <Text style={[styles.promptText, { color: theme.textPrimary }]}>
                      {String(currentCard.prompt.pinyin ?? '')}
                    </Text>
                    {Boolean(currentCard.prompt.hint) && (
                      <Text style={{ fontSize: 14, color: theme.textSecondary }}>
                        {String(currentCard.prompt.hint)}
                      </Text>
                    )}
                  </View>
                )}
                {currentCard.templateType === 'poem' && (
                  <View style={{ alignItems: 'center', gap: 8 }}>
                    <Text style={[styles.promptText, { color: theme.textPrimary }]}>
                      {flipped
                        ? String(currentCard.prompt.title ?? '')
                        : poemRecallPrompt(
                            String(currentCard.prompt.title ?? ''),
                            Array.isArray(currentCard.prompt.lines) ? (currentCard.prompt.lines as string[]) : [],
                          ).frontTitle}
                    </Text>
                    {flipped && Boolean(currentCard.prompt.author) && (
                      <Text style={{ fontSize: 14, color: theme.textSecondary }}>
                        {String(currentCard.prompt.author)}
                      </Text>
                    )}
                  </View>
                )}
                {currentCard.templateType === 'qa' && (
                  <Text style={[styles.promptText, { fontSize: 22, color: theme.textPrimary }]}>
                    {String(currentCard.prompt.question ?? '')}
                  </Text>
                )}

                {/* Answer section */}
                {flipped ? (
                  <View style={[styles.answerSection, { borderTopColor: theme.border }]}>
                    {currentCard.templateType === 'english' && (() => {
                      const en = String(currentCard.answer.word ?? currentCard.answer.en ?? '').trim();
                      const phonetic = `${String(currentCard.answer.pos ?? '')} ${String(currentCard.answer.phonetic ?? '')}`.trim();
                      const example = String(currentCard.answer.example ?? '').trim();
                      return (
                        <View style={{ alignItems: 'center', gap: 10, width: '100%' }}>
                          <TactilePressable
                            haptic="light"
                            onPress={() => {
                              if (en) void speakSafe(en, 'en');
                            }}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 4 }}
                          >
                            <Text style={[styles.answerMain, { color: theme.subjectEnglish }]}>{en}</Text>
                            <FlatIcon name="volume" size={18} color={theme.subjectEnglish} />
                          </TactilePressable>
                          {Boolean(phonetic) && (
                            <Text style={{ fontSize: 14, color: theme.textSecondary }}>{phonetic}</Text>
                          )}
                          {Boolean(example) && (
                            <View style={[styles.exampleBox, { backgroundColor: theme.bgInset }]}>
                              <Text style={{ fontSize: 14, lineHeight: 21, color: theme.textSecondary }}>
                                {example}
                              </Text>
                            </View>
                          )}
                        </View>
                      );
                    })()}

                    {currentCard.templateType === 'word' && (
                      <View style={{ alignItems: 'center', gap: 8, width: '100%' }}>
                        <Text style={[styles.answerMain, { color: theme.textPrimary }]}>
                          {String(currentCard.answer.hanzi ?? '')}
                        </Text>
                        {Boolean(currentCard.answer.meaning) && (
                          <Text style={{ fontSize: 15, color: theme.textSecondary, textAlign: 'center' }}>
                            {String(currentCard.answer.meaning)}
                          </Text>
                        )}
                        {Boolean(currentCard.answer.example) && (
                          <View style={[styles.exampleBox, { backgroundColor: theme.bgInset }]}>
                            <Text style={{ fontSize: 14, color: theme.textSecondary }}>
                              {String(currentCard.answer.example)}
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {currentCard.templateType === 'poem' && (
                      <View style={{ alignItems: 'center', gap: 10, width: '100%' }}>
                        {Array.isArray(currentCard.prompt.lines) &&
                          (currentCard.prompt.lines as string[]).map((line, i) => (
                            <Text key={i} style={{ fontSize: 18, lineHeight: 28, color: theme.textPrimary, textAlign: 'center' }}>
                              {line}
                            </Text>
                          ))}
                        {Boolean(currentCard.answer.keywordNote) && (
                          <View style={[styles.exampleBox, { backgroundColor: theme.bgInset }]}>
                            <Text style={{ fontSize: 13.5, lineHeight: 20, color: theme.textSecondary }}>
                              {String(currentCard.answer.keywordNote)}
                            </Text>
                          </View>
                        )}
                      </View>
                    )}

                    {currentCard.templateType === 'qa' && (
                      <View style={{ alignItems: 'center', gap: 10, width: '100%' }}>
                        <Text style={[styles.answerMain, { fontSize: 20, color: theme.textPrimary }]}>
                          {String(currentCard.answer.answer ?? '')}
                        </Text>
                        {Boolean(currentCard.answer.detail) && (
                          <Text style={{ fontSize: 14, lineHeight: 21, color: theme.textSecondary }}>
                            {String(currentCard.answer.detail)}
                          </Text>
                        )}
                      </View>
                    )}
                  </View>
                ) : (
                  <Text style={{ fontSize: 14, color: theme.textMuted, marginTop: 28 }}>点击卡片查看答案</Text>
                )}
              </ScrollView>
            </Pressable>

            {/* Bottom 2-button grading bar */}
            <View style={styles.gradeBar}>
              {!flipped ? (
                <TactilePressable
                  haptic="light"
                  onPress={() => setFlipped(true)}
                  style={[styles.revealBtn, { backgroundColor: theme.subjectChinese }]}
                >
                  <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700' }}>显示答案</Text>
                </TactilePressable>
              ) : (
                <View style={{ flexDirection: 'row', gap: 12, width: '100%' }}>
                  <TactilePressable
                    haptic="medium"
                    onPress={() => void handleGrade('retry')}
                    style={[
                      styles.gradeBtn,
                      { backgroundColor: theme.bgSurface, borderWidth: 1.5, borderColor: theme.accentGold },
                    ]}
                  >
                    <Text style={{ color: theme.accentGold, fontSize: 16, fontWeight: '700' }}>不会 · 再来</Text>
                  </TactilePressable>
                  <TactilePressable
                    haptic="light"
                    onPress={() => void handleGrade('pass')}
                    style={[styles.gradeBtn, { backgroundColor: theme.subjectChinese }]}
                  >
                    <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700' }}>会了 · 过</Text>
                  </TactilePressable>
                </View>
              )}
            </View>
          </View>
        )}

        {view === 'round_done' && activeSession && (
          <View style={[styles.centerPane, isWide && { maxWidth: 520, width: '100%', alignSelf: 'center' }]}>
            <FlatIcon name="refresh" size={40} color={theme.subjectChinese} />
            <Text style={[styles.bigTitle, { color: theme.textPrimary }]}>
              第 {activeSession.round} 轮完成
            </Text>
            <Text style={{ fontSize: 15, color: theme.textSecondary, textAlign: 'center', lineHeight: 22 }}>
              已过 {activeSession.masteredIds.length} 张，还有 {activeSession.retryQueue.length} 张待巩固。
              {'\n'}下一轮只刷这 {activeSession.retryQueue.length} 张，直到全部过关。
            </Text>
            <View style={{ width: '100%', gap: 10, marginTop: 12 }}>
              <TactilePressable
                haptic="medium"
                onPress={() => void handleAdvanceRound()}
                style={[styles.startBtn, { backgroundColor: theme.subjectChinese }]}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700' }}>
                  进入第 {activeSession.round + 1} 轮（{activeSession.retryQueue.length} 张）
                </Text>
              </TactilePressable>
              <TactilePressable
                haptic="light"
                onPress={() => setView('hub')}
                style={[styles.startBtn, { backgroundColor: theme.bgSubtle }]}
              >
                <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }}>先暂停，进度已保存</Text>
              </TactilePressable>
            </View>
          </View>
        )}

        {view === 'summary' && activeSession && summary && (
          <ScrollView
            contentContainerStyle={[
              styles.summaryBody,
              isWide && { maxWidth: 640, width: '100%', alignSelf: 'center' },
            ]}
          >
            <View style={{ alignItems: 'center', gap: 8, paddingVertical: 12 }}>
              <FlatIcon name="checkCircle" size={46} color={theme.stateGood} />
              <Text style={[styles.bigTitle, { color: theme.textPrimary }]}>全部过关！</Text>
              <Text style={{ fontSize: 14.5, color: theme.textSecondary }}>{activeSession.title}</Text>
            </View>

            <View style={styles.statRow}>
              <View style={[styles.statBox, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <Text style={[styles.statNum, { color: theme.textPrimary }]}>{summary.totalCards}</Text>
                <Text style={{ fontSize: 12.5, color: theme.textMuted }}>总卡数</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <Text style={[styles.statNum, { color: theme.stateGood }]}>{summary.firstPassRate}%</Text>
                <Text style={{ fontSize: 12.5, color: theme.textMuted }}>一遍通过率</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                <Text style={[styles.statNum, { color: theme.textPrimary }]}>{summary.round} 轮</Text>
                <Text style={{ fontSize: 12.5, color: theme.textMuted }}>{formatStudyDuration(summary.durationMs)}</Text>
              </View>
            </View>

            {summary.topMissed.length > 0 && (
              <View style={{ gap: 8 }}>
                <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>
                  本次卡壳卡片（{summary.topMissed.length} 张 · 考前最后扫一眼）
                </Text>
                {summary.topMissed.slice(0, 12).map(({ cardId, missCount }) => {
                  const c = cardMap.get(cardId);
                  if (!c) return null;
                  const front = String(c.prompt.zh ?? c.prompt.pinyin ?? c.prompt.title ?? c.prompt.question ?? '');
                  const back = String(c.answer.word ?? c.answer.hanzi ?? c.answer.answer ?? '');
                  return (
                    <View key={cardId} style={[styles.missRow, { backgroundColor: theme.bgSurface, borderColor: theme.border }]}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: theme.textPrimary }}>{front}</Text>
                        {Boolean(back) && (
                          <Text style={{ fontSize: 13.5, color: theme.subjectEnglish }}>{back}</Text>
                        )}
                      </View>
                      <Text style={{ fontSize: 12.5, fontWeight: '700', color: theme.accentGold }}>
                        卡 {missCount} 次
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}

            <View style={{ gap: 10, marginTop: 8 }}>
              {summary.missedCardIds.length > 0 && (
                <TactilePressable
                  haptic="medium"
                  disabled={fedToSrs || feedingSrs}
                  onPress={() => void handleFeedMissedToSrs(summary.missedCardIds)}
                  style={[
                    styles.startBtn,
                    {
                      backgroundColor: fedToSrs ? theme.bgSubtle : theme.bgSurface,
                      borderWidth: 1.5,
                      borderColor: fedToSrs ? theme.border : theme.accentGold,
                    },
                  ]}
                >
                  <Text style={{ fontSize: 15, fontWeight: '700', color: fedToSrs ? theme.stateGood : theme.accentGold }}>
                    {fedToSrs
                      ? `已将 ${summary.missedCardIds.length} 张易错卡加入明日复习`
                      : `将这 ${summary.missedCardIds.length} 张易错卡加入明日复习`}
                  </Text>
                </TactilePressable>
              )}

              {summary.missedCardIds.length > 0 && (
                <TactilePressable
                  haptic="light"
                  onPress={() => void handleRestartFromSession(activeSession, true)}
                  style={[styles.startBtn, { backgroundColor: theme.bgSubtle }]}
                >
                  <Text style={{ fontSize: 15, fontWeight: '600', color: theme.textPrimary }}>
                    只再刷这 {summary.missedCardIds.length} 张易错卡
                  </Text>
                </TactilePressable>
              )}

              <TactilePressable
                haptic="light"
                onPress={() => {
                  setView('hub');
                  setActiveSession(null);
                }}
                style={[styles.startBtn, { backgroundColor: theme.subjectChinese }]}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '700' }}>完成</Text>
              </TactilePressable>
            </View>
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollBody: {
    padding: spacing.md,
    gap: 20,
    paddingBottom: 40,
  },
  section: {
    gap: 10,
  },
  sectionTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    paddingHorizontal: 2,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  itemSub: {
    fontSize: 13,
  },
  primaryChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  secondaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  ghostIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  setupCard: {
    padding: 14,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bookGroup: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bookHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  bookTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  miniToggleBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  nodeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  nodeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    maxWidth: '100%',
  },
  filterPill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: 10,
  },
  titleInput: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  startBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: radii.md,
  },
  studyWrap: {
    flex: 1,
    padding: spacing.md,
    gap: 14,
  },
  studyTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  flashcard: {
    flex: 1,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 22,
    alignItems: 'center',
  },
  cardMeta: {
    fontSize: 12.5,
    fontWeight: '600',
    marginBottom: 12,
  },
  cardContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  promptText: {
    fontSize: 24,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 34,
  },
  answerSection: {
    width: '100%',
    marginTop: 22,
    paddingTop: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  answerMain: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 32,
  },
  exampleBox: {
    width: '100%',
    padding: 12,
    borderRadius: radii.md,
    marginTop: 6,
  },
  gradeBar: {
    paddingBottom: 6,
  },
  revealBtn: {
    width: '100%',
    paddingVertical: 15,
    borderRadius: radii.md,
    alignItems: 'center',
  },
  gradeBtn: {
    flex: 1,
    paddingVertical: 15,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerPane: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 14,
  },
  bigTitle: {
    fontSize: 24,
    fontWeight: '800',
  },
  summaryBody: {
    padding: spacing.md,
    gap: 18,
    paddingBottom: 40,
  },
  statRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 14,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  statNum: {
    fontSize: 20,
    fontWeight: '800',
  },
  missRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
});

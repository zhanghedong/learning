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
import { BottomSheetDrawer } from './BottomSheetDrawer';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';

interface CramModalProps {
  visible: boolean;
  isLandscapePad: boolean;
  onClose: () => void;
  theme: ThemeColors;
  textbooks: LocalTextbookRow[];
  enabledBookIds?: Set<string>;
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
type HubTab = 'new' | 'records';

function tomorrowInTimezone(tz: string): string {
  const today = todayInTimezone(tz);
  const dt = new Date(`${today}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
}

function makeCramId(): string {
  return `cram_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function shortBookLabel(title: string): string {
  const trimmed = title.trim();
  const dot = trimmed.indexOf('·');
  if (dot > 0 && dot < trimmed.length - 1) {
    const right = trimmed.slice(dot + 1).trim();
    if (right.length >= 3) return right.length > 14 ? `${right.slice(0, 14)}…` : right;
  }
  return trimmed.length > 14 ? `${trimmed.slice(0, 14)}…` : trimmed;
}

export function CramModal({
  visible,
  isLandscapePad,
  onClose,
  theme,
  textbooks,
  enabledBookIds,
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
  const [hubTab, setHubTab] = useState<HubTab>('new');
  const [activeSession, setActiveSession] = useState<CramSession | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [fedToSrs, setFedToSrs] = useState(false);
  const [feedingSrs, setFeedingSrs] = useState(false);

  // Setup state in BottomSheetDrawer
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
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

  // Sort books so enabled books with nodes appear first
  const availableBooks = useMemo(() => {
    const withNodes = textbooks.filter((b) => (nodesByBook.get(b.id)?.length ?? 0) > 0);
    if (!enabledBookIds || enabledBookIds.size === 0) return withNodes;
    return [...withNodes].sort((a, b) => {
      const ae = enabledBookIds.has(a.id) ? 0 : 1;
      const be = enabledBookIds.has(b.id) ? 0 : 1;
      return ae - be;
    });
  }, [textbooks, nodesByBook, enabledBookIds]);

  const bookMap = useMemo(() => {
    const m = new Map<string, LocalTextbookRow>();
    for (const b of textbooks) m.set(b.id, b);
    return m;
  }, [textbooks]);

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
    setSearchQuery('');
    if ((!selectedBookId || !availableBooks.some((b) => b.id === selectedBookId)) && availableBooks.length > 0) {
      setSelectedBookId(availableBooks[0].id);
    }
  }, [visible, initialSessionId, availableBooks]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions],
  );
  const completedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'completed').slice(0, 15),
    [sessions],
  );

  // Search results across all books when query is non-empty
  const trimmedQuery = searchQuery.trim().toLowerCase();
  const searchedNodes = useMemo(() => {
    if (!trimmedQuery) return [];
    const results: Array<{ node: RemoteNode; bookTitle: string }> = [];
    for (const book of availableBooks) {
      const bMatch = book.title.toLowerCase().includes(trimmedQuery) || book.gradeLabel.toLowerCase().includes(trimmedQuery);
      const bNodes = nodesByBook.get(book.id) ?? [];
      for (const n of bNodes) {
        if (bMatch || n.title.toLowerCase().includes(trimmedQuery)) {
          results.push({ node: n, bookTitle: shortBookLabel(book.title) });
        }
      }
    }
    return results.slice(0, 40);
  }, [trimmedQuery, availableBooks, nodesByBook]);

  const currentBookNodes = useMemo(
    () => (selectedBookId ? nodesByBook.get(selectedBookId) ?? [] : []),
    [selectedBookId, nodesByBook],
  );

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

  const toggleCurrentBookAll = () => {
    if (currentBookNodes.length === 0) return;
    const ids = currentBookNodes.map((n) => n.id);
    const allSelected = ids.every((id) => selectedNodeIds.includes(id));
    if (allSelected) {
      setSelectedNodeIds((prev) => prev.filter((id) => !ids.includes(id)));
    } else {
      setSelectedNodeIds((prev) => Array.from(new Set([...prev, ...ids])));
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
  const totalRecordsCount = activeSessions.length + completedSessions.length;
  const currentBookAllSelected =
    currentBookNodes.length > 0 && currentBookNodes.every((n) => selectedNodeIds.includes(n.id));

  // Drawer sub-header: segment tabs + search bar (when on 'new' tab)
  const hubHeaderExtra = (
    <View style={{ gap: 10, paddingBottom: 10 }}>
      <View style={[styles.segRow, { backgroundColor: theme.bgSubtle }]}>
        <TactilePressable
          haptic="light"
          onPress={() => setHubTab('new')}
          style={[
            styles.segBtn,
            hubTab === 'new' && { backgroundColor: theme.bgSurface },
          ]}
        >
          <Text style={{ fontSize: 13.5, fontWeight: hubTab === 'new' ? '700' : '500', color: hubTab === 'new' ? theme.textPrimary : theme.textSecondary }}>
            选择单元
          </Text>
        </TactilePressable>
        <TactilePressable
          haptic="light"
          onPress={() => setHubTab('records')}
          style={[
            styles.segBtn,
            hubTab === 'records' && { backgroundColor: theme.bgSurface },
          ]}
        >
          <Text style={{ fontSize: 13.5, fontWeight: hubTab === 'records' ? '700' : '500', color: hubTab === 'records' ? theme.textPrimary : theme.textSecondary }}>
            进行中与历史{totalRecordsCount > 0 ? ` (${totalRecordsCount})` : ''}
          </Text>
        </TactilePressable>
      </View>

      {hubTab === 'new' && (
        <View style={[styles.searchBox, { backgroundColor: theme.bgSubtle, borderColor: theme.border }]}>
          <FlatIcon name="search" size={16} color={theme.textMuted} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="搜索教材或单元（如 Unit 1、古诗、三峡）"
            placeholderTextColor={theme.textMuted}
            returnKeyType="search"
            style={{ flex: 1, fontSize: 14, color: theme.textPrimary, paddingVertical: 8 }}
          />
          {searchQuery.length > 0 && (
            <Pressable onPress={() => setSearchQuery('')} hitSlop={8}>
              <FlatIcon name="close" size={15} color={theme.textMuted} />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );

  // Sticky footer in BottomSheetDrawer when on 'new' tab
  const hubFooter = hubTab === 'new' ? (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 13, color: theme.textSecondary }}>
          已选 <Text style={{ fontWeight: '700', color: theme.textPrimary }}>{selectedNodeIds.length}</Text> 节 · 共{' '}
          <Text style={{ fontWeight: '700', color: theme.subjectChinese }}>{filteredSelectedCards.length}</Text> 张
        </Text>
        {selectedNodeIds.length > 0 && (
          <Pressable onPress={() => setSelectedNodeIds([])} hitSlop={8}>
            <Text style={{ fontSize: 13, fontWeight: '600', color: theme.textMuted }}>清空已选</Text>
          </Pressable>
        )}
      </View>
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
            backgroundColor: filteredSelectedCards.length > 0 ? theme.subjectChinese : theme.bgSubtle,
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
  ) : undefined;

  return (
    <>
      {/* 1. Unified BottomSheetDrawer for Hub / Unit Selection */}
      <BottomSheetDrawer
        visible={visible && view === 'hub'}
        isLandscapePad={isLandscapePad}
        theme={theme}
        title="考前单元速刷"
        subtitle="会的一遍过，不会的反复练，不影响日常排期"
        heightRatio={0.84}
        headerExtra={hubHeaderExtra}
        footer={hubFooter}
        onClose={onClose}
      >
        {hubTab === 'new' ? (
          <View style={{ gap: 16, paddingBottom: 12 }}>
            {/* Quick resume banner if there's an active cram session */}
            {activeSessions.length > 0 && !trimmedQuery && (
              <TactilePressable
                haptic="light"
                onPress={() => handleResumeSession(activeSessions[0])}
                style={[
                  styles.resumeBanner,
                  { backgroundColor: theme.bgSubtle, borderColor: theme.border },
                ]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '700', color: theme.textPrimary }} numberOfLines={1}>
                    继续上次：{activeSessions[0].title}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: theme.textSecondary }}>
                    第 {activeSessions[0].round} 轮 · 剩 {activeSessions[0].roundQueue.length + activeSessions[0].retryQueue.length} 张
                  </Text>
                </View>
                <Text style={{ fontSize: 13, fontWeight: '700', color: theme.subjectChinese }}>继续 →</Text>
              </TactilePressable>
            )}

            {availableBooks.length === 0 ? (
              <Text style={{ color: theme.textSecondary, fontSize: 14, textAlign: 'center', paddingVertical: 24 }}>
                暂无已下载教材，请先在教材库同步教材。
              </Text>
            ) : trimmedQuery ? (
              /* Search results mode */
              <View style={{ gap: 8 }}>
                <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>
                  搜索结果（{searchedNodes.length}）
                </Text>
                {searchedNodes.length === 0 ? (
                  <Text style={{ color: theme.textMuted, fontSize: 14, paddingVertical: 16, textAlign: 'center' }}>
                    没有找到包含“{searchQuery.trim()}”的教材或单元
                  </Text>
                ) : (
                  <View style={{ gap: 8 }}>
                    {searchedNodes.map(({ node, bookTitle }) => {
                      const checked = selectedNodeIds.includes(node.id);
                      const cnt = cardCountByNode.get(node.id) ?? 0;
                      return (
                        <TactilePressable
                          key={node.id}
                          haptic="light"
                          onPress={() => toggleNode(node.id)}
                          style={[
                            styles.nodeRow,
                            {
                              backgroundColor: checked ? theme.subjectChinese : theme.bgSubtle,
                              borderColor: checked ? theme.subjectChinese : theme.border,
                            },
                          ]}
                        >
                          <View style={{ flex: 1, gap: 2 }}>
                            <Text
                              numberOfLines={1}
                              style={{ fontSize: 14, fontWeight: '600', color: checked ? '#FFFFFF' : theme.textPrimary }}
                            >
                              {node.title}
                            </Text>
                            <Text
                              numberOfLines={1}
                              style={{ fontSize: 12, color: checked ? 'rgba(255,255,255,0.82)' : theme.textMuted }}
                            >
                              {bookTitle}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 12.5, fontWeight: '600', color: checked ? '#FFFFFF' : theme.textSecondary }}>
                            {cnt} 张
                          </Text>
                        </TactilePressable>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : (
              /* Compact horizontal book switcher + single active book's nodes */
              <>
                <View style={{ gap: 8 }}>
                  <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>切换教材</Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 8, paddingRight: 8 }}
                  >
                    {availableBooks.map((book) => {
                      const active = book.id === selectedBookId;
                      const selCnt = (nodesByBook.get(book.id) ?? []).filter((n) =>
                        selectedNodeIds.includes(n.id),
                      ).length;
                      return (
                        <TactilePressable
                          key={book.id}
                          haptic="light"
                          onPress={() => setSelectedBookId(book.id)}
                          style={[
                            styles.bookPill,
                            {
                              backgroundColor: active ? theme.subjectChinese : theme.bgSubtle,
                              borderColor: active ? theme.subjectChinese : theme.border,
                            },
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 13,
                              fontWeight: active ? '700' : '500',
                              color: active ? '#FFFFFF' : theme.textPrimary,
                            }}
                          >
                            {shortBookLabel(book.title)}
                            {selCnt > 0 ? ` · ${selCnt}` : ''}
                          </Text>
                        </TactilePressable>
                      );
                    })}
                  </ScrollView>
                </View>

                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={[styles.sectionTitle, { color: theme.textSecondary }]} numberOfLines={1}>
                      {bookMap.get(selectedBookId)?.title ?? '选择单元'}
                    </Text>
                    <TactilePressable
                      haptic="light"
                      onPress={toggleCurrentBookAll}
                      style={[
                        styles.miniToggleBtn,
                        { backgroundColor: currentBookAllSelected ? theme.subjectChinese : theme.bgSubtle },
                      ]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: currentBookAllSelected ? '#FFFFFF' : theme.textSecondary }}>
                        {currentBookAllSelected ? '取消本册' : '全选本册'}
                      </Text>
                    </TactilePressable>
                  </View>

                  <View style={styles.nodeGrid}>
                    {currentBookNodes.map((n) => {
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
                          <Text style={{ fontSize: 12, color: checked ? 'rgba(255,255,255,0.85)' : theme.textMuted }}>
                            {cnt}
                          </Text>
                        </TactilePressable>
                      );
                    })}
                  </View>
                </View>
              </>
            )}

            {/* Compact filter + options */}
            <View style={[styles.optionsBox, { backgroundColor: theme.bgSubtle, borderColor: theme.border }]}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {(
                  [
                    ['all', `全部 (${previewCounts.all})`],
                    ['weak', `薄弱 (${previewCounts.weak})`],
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
                        { backgroundColor: active ? theme.subjectChinese : theme.bgSurface },
                      ]}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: active ? '#FFFFFF' : theme.textPrimary }}>
                        {label}
                      </Text>
                    </TactilePressable>
                  );
                })}
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 13.5, color: theme.textPrimary }}>随机打乱顺序</Text>
                <Switch
                  value={shuffle}
                  onValueChange={setShuffle}
                  trackColor={{ false: theme.border, true: theme.subjectChinese }}
                />
              </View>

              <TextInput
                value={customTitle}
                onChangeText={setCustomTitle}
                placeholder="可选任务名（如：期中英语冲刺，留空自动生成）"
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.titleInput,
                  { backgroundColor: theme.bgSurface, color: theme.textPrimary, borderColor: theme.border },
                ]}
              />
            </View>
          </View>
        ) : (
          /* Active + Completed records tab */
          <View style={{ gap: 18, paddingBottom: 16 }}>
            {activeSessions.length === 0 && completedSessions.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 14, textAlign: 'center', paddingVertical: 32 }}>
                还没有考前速刷记录，去“选择单元”开始第一次吧。
              </Text>
            ) : (
              <>
                {activeSessions.length > 0 && (
                  <View style={styles.section}>
                    <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>进行中</Text>
                    {activeSessions.map((s) => {
                      const left = s.roundQueue.length + s.retryQueue.length;
                      return (
                        <View key={s.id} style={[styles.card, { backgroundColor: theme.bgSubtle, borderColor: theme.border }]}>
                          <View style={{ flex: 1, gap: 3 }}>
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
                              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>继续</Text>
                            </TactilePressable>
                            <TactilePressable
                              haptic="light"
                              onPress={() => void handleArchiveSession(s.id)}
                              style={[styles.ghostIconBtn, { backgroundColor: theme.bgSurface }]}
                            >
                              <FlatIcon name="trash" size={15} color={theme.textMuted} />
                            </TactilePressable>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}

                {completedSessions.length > 0 && (
                  <View style={styles.section}>
                    <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>
                      历史通关（期中/期末可一键再刷）
                    </Text>
                    {completedSessions.map((s) => {
                      const sm = summarizeCramSession(s);
                      const dateLabel = (s.completedAt || s.updatedAt).slice(5, 10);
                      return (
                        <View key={s.id} style={[styles.card, { backgroundColor: theme.bgSubtle, borderColor: theme.border }]}>
                          <View style={{ flex: 1, gap: 3 }}>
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
                            <Text style={{ color: theme.subjectChinese, fontSize: 12.5, fontWeight: '600' }}>再刷一遍</Text>
                          </TactilePressable>
                        </View>
                      );
                    })}
                  </View>
                )}
              </>
            )}
          </View>
        )}
      </BottomSheetDrawer>

      {/* 2. Full-screen focused Modal ONLY during active study / round transition / summary */}
      <Modal
        visible={visible && view !== 'hub'}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => {
          void onDataChanged();
          setView('hub');
        }}
      >
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.bgPaper }} edges={['top', 'bottom']}>
          {view === 'study' && activeSession && currentCard && (
            <View style={[styles.studyWrap, isWide && { maxWidth: 680, width: '100%', alignSelf: 'center' }]}>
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
                    onClose();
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
    </>
  );
}

const styles = StyleSheet.create({
  segRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 10,
    gap: 4,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 7,
    borderRadius: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  resumeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bookPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  nodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  optionsBox: {
    padding: 12,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: {
    gap: 10,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 13,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  itemTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  itemSub: {
    fontSize: 12.5,
  },
  primaryChip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
  },
  secondaryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  ghostIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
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
    paddingVertical: 8,
    borderRadius: 8,
  },
  titleInput: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 13.5,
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

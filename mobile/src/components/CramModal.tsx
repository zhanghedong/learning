import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  archiveCramSession,
  upsertCramSession,
  type RemoteNode,
  type RemoteSubject,
} from '../api/learningApi';
import {
  buildDefaultCramTitle,
  createCramSession,
  filterCramCards,
  summarizeCramSession,
  type CramCardHistory,
  type CramFilterMode,
  type CramSession,
} from '../domain/cram';
import type { CardState, LocalCard } from '../domain/srs';
import { learningStore } from '../storage/database';
import type { LocalTextbookRow } from '../storage/learningDb';
import { getSubjectPalette, radii, type ThemeColors } from '../theme/tokens';
import { BottomSheetDrawer } from './BottomSheetDrawer';
import { FlatIcon } from './FlatIcon';
import { TactilePressable } from './TactilePressable';

interface CramModalProps {
  visible: boolean;
  isLandscapePad: boolean;
  onClose: () => void;
  onStartSession: (session: CramSession) => void;
  theme: ThemeColors;
  subjects: RemoteSubject[];
  textbooks: LocalTextbookRow[];
  enabledBookIds?: Set<string>;
  nodes: RemoteNode[];
  cards: LocalCard[];
  states: Record<string, CardState>;
  sessions: CramSession[];
  cardHistory: Record<string, CramCardHistory>;
  authBase: string;
  authToken?: string;
  onDataChanged: () => Promise<void> | void;
}

type HubTab = 'new' | 'records';

function makeCramId(): string {
  return `cram_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Pure BottomSheetDrawer for choosing cram units via Subject -> Textbook -> Unit hierarchy
 * (matching Admin categorization) or managing active/completed cram sessions.
 */
export function CramModal({
  visible,
  isLandscapePad,
  onClose,
  onStartSession,
  theme,
  subjects,
  textbooks,
  enabledBookIds,
  nodes,
  cards,
  states,
  sessions,
  cardHistory,
  authBase,
  authToken,
  onDataChanged,
}: CramModalProps) {
  const [hubTab, setHubTab] = useState<HubTab>('new');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('all');
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [filterMode, setFilterMode] = useState<CramFilterMode>('all');
  const [shuffle, setShuffle] = useState(false);
  const [customTitle, setCustomTitle] = useState('');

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

  // All textbooks with downloaded nodes, enabled ones sorted first
  const availableBooks = useMemo(() => {
    const withNodes = textbooks.filter((b) => (nodesByBook.get(b.id)?.length ?? 0) > 0);
    if (!enabledBookIds || enabledBookIds.size === 0) return withNodes;
    return [...withNodes].sort((a, b) => {
      const ae = enabledBookIds.has(a.id) ? 0 : 1;
      const be = enabledBookIds.has(b.id) ? 0 : 1;
      return ae - be;
    });
  }, [textbooks, nodesByBook, enabledBookIds]);

  const subjectTabs = useMemo(() => {
    const sortedSubjects = [...subjects].sort((a, b) => a.sortOrder - b.sortOrder);
    return [
      { id: 'all', name: '全部', colorKey: 'chinese', count: availableBooks.length },
      ...sortedSubjects.map((s) => ({
        id: s.id,
        name: s.name,
        colorKey: s.colorKey || s.id,
        count: availableBooks.filter((b) => b.subjectId === s.id).length,
      })),
    ];
  }, [subjects, availableBooks]);

  const filteredBooks = useMemo(() => {
    if (selectedSubjectId === 'all') return availableBooks;
    return availableBooks.filter((b) => b.subjectId === selectedSubjectId);
  }, [availableBooks, selectedSubjectId]);

  const bookMap = useMemo(() => {
    const m = new Map<string, LocalTextbookRow>();
    for (const b of textbooks) m.set(b.id, b);
    return m;
  }, [textbooks]);

  // Keep selectedBookId synced with filteredBooks
  useEffect(() => {
    if (!visible) return;
    if (filteredBooks.length === 0) {
      setSelectedBookId('');
    } else if (!filteredBooks.some((b) => b.id === selectedBookId)) {
      setSelectedBookId(filteredBooks[0].id);
    }
  }, [visible, filteredBooks, selectedBookId]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => s.status === 'active'),
    [sessions],
  );
  const completedSessions = useMemo(
    () => sessions.filter((s) => s.status === 'completed').slice(0, 15),
    [sessions],
  );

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

  const launchNewSession = async (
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
    onStartSession(sess);
  };

  const handleRestartFromSession = async (prev: CramSession) => {
    const nodeSet = new Set(prev.nodeIds);
    const pool = filterCramCards(
      cards.filter((c) => !c.archived && nodeSet.has(c.nodeId)),
      states,
      cardHistory,
      prev.filterMode,
    );
    await launchNewSession(prev.nodeIds, pool, prev.filterMode, prev.shuffle, prev.title);
  };

  const handleArchiveSession = async (sessId: string) => {
    await learningStore.archiveCramSessionLocal(sessId);
    if (authToken) {
      archiveCramSession(authBase, authToken, sessId).catch(() => {});
    }
    await onDataChanged();
  };

  const totalRecordsCount = activeSessions.length + completedSessions.length;
  const currentBookAllSelected =
    currentBookNodes.length > 0 && currentBookNodes.every((n) => selectedNodeIds.includes(n.id));

  const hubHeaderExtra = (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      <View style={[styles.segRow, { backgroundColor: theme.bgSubtle }]}>
        <TactilePressable
          haptic="light"
          onPress={() => setHubTab('new')}
          style={[styles.segBtn, hubTab === 'new' && { backgroundColor: theme.bgSurface }]}
        >
          <Text style={{ fontSize: 13.5, fontWeight: hubTab === 'new' ? '700' : '500', color: hubTab === 'new' ? theme.textPrimary : theme.textSecondary }}>
            选择单元
          </Text>
        </TactilePressable>
        <TactilePressable
          haptic="light"
          onPress={() => setHubTab('records')}
          style={[styles.segBtn, hubTab === 'records' && { backgroundColor: theme.bgSurface }]}
        >
          <Text style={{ fontSize: 13.5, fontWeight: hubTab === 'records' ? '700' : '500', color: hubTab === 'records' ? theme.textPrimary : theme.textSecondary }}>
            进行中与历史{totalRecordsCount > 0 ? ` (${totalRecordsCount})` : ''}
          </Text>
        </TactilePressable>
      </View>

      {/* Level 1: Subject category pills matching Admin */}
      {hubTab === 'new' && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingVertical: 2 }}
        >
          {subjectTabs.map((st) => {
            const active = selectedSubjectId === st.id;
            const pal = st.id === 'all' ? null : getSubjectPalette(st.colorKey, theme);
            const activeBg = pal ? pal.fg : theme.subjectChinese;
            return (
              <TactilePressable
                key={st.id}
                haptic="light"
                onPress={() => setSelectedSubjectId(st.id)}
                style={[
                  styles.subjectPill,
                  {
                    backgroundColor: active ? activeBg : theme.bgSubtle,
                    borderColor: active ? activeBg : theme.border,
                  },
                ]}
              >
                <Text
                  style={{
                    fontSize: 13.5,
                    fontWeight: active ? '700' : '600',
                    color: active ? '#FFFFFF' : theme.textPrimary,
                  }}
                >
                  {st.name}
                </Text>
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: '600',
                    color: active ? 'rgba(255,255,255,0.85)' : theme.textMuted,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {st.count}
                </Text>
              </TactilePressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );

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
          void launchNewSession(
            selectedNodeIds,
            filteredSelectedCards,
            filterMode,
            shuffle,
            customTitle,
          )
        }
        style={[
          styles.startBtn,
          { backgroundColor: filteredSelectedCards.length > 0 ? theme.subjectChinese : theme.bgSubtle },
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
    <BottomSheetDrawer
      visible={visible}
      isLandscapePad={isLandscapePad}
      theme={theme}
      title="选择考前速刷"
      subtitle="按学科 → 教材 → 单元选择，不影响日常排期"
      heightRatio={0.84}
      headerExtra={hubHeaderExtra}
      footer={hubFooter}
      onClose={onClose}
    >
      {hubTab === 'new' ? (
        <View style={{ gap: 16, paddingBottom: 12 }}>
          {filteredBooks.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: 14, textAlign: 'center', paddingVertical: 28 }}>
              该分类下暂无已同步教材
            </Text>
          ) : (
            <>
              {/* Level 2: Textbooks in selected subject category */}
              <View style={{ gap: 8 }}>
                <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>选择教材</Text>
                <View style={{ gap: 8 }}>
                  {filteredBooks.map((book) => {
                    const active = book.id === selectedBookId;
                    const bNodes = nodesByBook.get(book.id) ?? [];
                    const selCnt = bNodes.filter((n) => selectedNodeIds.includes(n.id)).length;
                    return (
                      <TactilePressable
                        key={book.id}
                        haptic="light"
                        onPress={() => setSelectedBookId(book.id)}
                        style={[
                          styles.bookRow,
                          {
                            backgroundColor: active ? theme.subjectChineseBg : theme.bgSubtle,
                            borderColor: active ? theme.subjectChinese : theme.border,
                          },
                        ]}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 14,
                              fontWeight: active ? '700' : '600',
                              color: active ? theme.subjectChinese : theme.textPrimary,
                            }}
                          >
                            {book.title}
                          </Text>
                          <Text style={{ fontSize: 12, color: theme.textMuted }}>
                            {book.gradeLabel ? `${book.gradeLabel} · ` : ''}共 {bNodes.length} 节 · {book.cardCount} 张卡
                          </Text>
                        </View>
                        {selCnt > 0 && (
                          <View style={[styles.selBadge, { backgroundColor: theme.subjectChinese }]}>
                            <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>
                              已选 {selCnt}
                            </Text>
                          </View>
                        )}
                      </TactilePressable>
                    );
                  })}
                </View>
              </View>

              {/* Level 3: Units of the selected textbook */}
              {selectedBookId && currentBookNodes.length > 0 && (
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={[styles.sectionTitle, { color: theme.textSecondary }]} numberOfLines={1}>
                      选择单元（{bookMap.get(selectedBookId)?.gradeLabel || '本册'}）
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
                        {currentBookAllSelected ? '取消全选' : '全选本册'}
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
              )}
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
                            onPress={() => onStartSession(s)}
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
                          onPress={() => void handleRestartFromSession(s)}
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
  subjectPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  selBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  optionsBox: {
    padding: 12,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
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
});

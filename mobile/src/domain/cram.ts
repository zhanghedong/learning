import type { CardState, LocalCard } from './srs';

export type CramFilterMode = 'all' | 'weak' | 'history_miss';
export type CramSessionStatus = 'active' | 'completed' | 'archived';
export type CramGradeResult = 'pass' | 'retry';

export interface CramSession {
  id: string;
  title: string;
  status: CramSessionStatus;
  filterMode: CramFilterMode;
  shuffle: boolean;
  nodeIds: string[];
  totalCards: number;
  round: number;
  roundQueue: string[];
  retryQueue: string[];
  masteredIds: string[];
  missCounts: Record<string, number>;
  firstPassCount: number;
  durationMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
}

export interface CramCardHistory {
  cardId: string;
  totalSessions: number;
  totalMissCount: number;
  lastMissedAt: string;
  lastPassedAt: string;
  updatedAt: string;
}

export interface CramGradeOutcome {
  session: CramSession;
  roundFinished: boolean;
  completed: boolean;
}

export interface CramSummary {
  totalCards: number;
  masteredCount: number;
  firstPassCount: number;
  firstPassRate: number;
  round: number;
  durationMs: number;
  missedCardIds: string[];
  topMissed: Array<{ cardId: string; missCount: number }>;
}

const SMALL_TAIL_THRESHOLD = 5;

export function shuffleIds(ids: string[], rng: () => number = Math.random): string[] {
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function filterCramCards(
  cards: LocalCard[],
  statesByCard: Record<string, CardState>,
  historyByCard: Record<string, CramCardHistory>,
  filterMode: CramFilterMode,
): LocalCard[] {
  const active = cards.filter((c) => !c.archived);
  if (filterMode === 'all') {
    return active;
  }
  if (filterMode === 'weak') {
    return active.filter((c) => {
      const st = statesByCard[c.id];
      if (!st) return true; // unlearned cards count as weak/unmastered
      return st.box <= 2 || st.lastRating === 'forgot' || st.lastRating === 'fuzzy';
    });
  }
  // history_miss
  return active.filter((c) => {
    const h = historyByCard[c.id];
    return Boolean(h && h.totalMissCount > 0);
  });
}

export function buildDefaultCramTitle(nodeTitles: string[]): string {
  const cleaned = nodeTitles.map((t) => t.trim()).filter(Boolean);
  if (cleaned.length === 0) return '考前单元速刷';
  if (cleaned.length === 1) return cleaned[0].replace(/（\d+）$/, '');
  const first = cleaned[0].replace(/（\d+）$/, '');
  return `${first} 等 ${cleaned.length} 节`;
}

export function createCramSession(params: {
  id: string;
  title: string;
  nodeIds: string[];
  cardIds: string[];
  filterMode: CramFilterMode;
  shuffle: boolean;
  nowIso?: string;
  rng?: () => number;
}): CramSession {
  const now = params.nowIso ?? new Date().toISOString();
  const dedupedCards = Array.from(new Set(params.cardIds));
  const queue = params.shuffle ? shuffleIds(dedupedCards, params.rng) : dedupedCards;
  return {
    id: params.id,
    title: params.title.trim() || '考前单元速刷',
    status: queue.length === 0 ? 'completed' : 'active',
    filterMode: params.filterMode,
    shuffle: params.shuffle,
    nodeIds: Array.from(new Set(params.nodeIds)),
    totalCards: queue.length,
    round: 1,
    roundQueue: queue,
    retryQueue: [],
    masteredIds: [],
    missCounts: {},
    firstPassCount: 0,
    durationMs: 0,
    createdAt: now,
    updatedAt: now,
    completedAt: queue.length === 0 ? now : '',
  };
}

export function gradeCramCard(
  session: CramSession,
  cardId: string,
  result: CramGradeResult,
  nowIso: string = new Date().toISOString(),
  elapsedMs = 0,
): CramGradeOutcome {
  const remaining = session.roundQueue.filter((id, idx) => !(idx === 0 && id === cardId));
  // Fallback if cardId wasn't at index 0
  const nextRoundQueue = remaining.length === session.roundQueue.length
    ? session.roundQueue.filter((id) => id !== cardId)
    : remaining;

  const nextRetryQueue = [...session.retryQueue];
  const nextMastered = [...session.masteredIds];
  const nextMissCounts = { ...session.missCounts };
  let nextFirstPass = session.firstPassCount;

  if (result === 'pass') {
    if (!nextMastered.includes(cardId)) {
      nextMastered.push(cardId);
    }
    if (session.round === 1 && !(nextMissCounts[cardId] > 0)) {
      nextFirstPass += 1;
    }
  } else {
    nextMissCounts[cardId] = (nextMissCounts[cardId] ?? 0) + 1;
    // Small tail optimization: when <= 5 cards remain in the current round and no retry queue yet,
    // loop directly to the end of current round instead of forcing a round transition.
    if (nextRoundQueue.length + 1 <= SMALL_TAIL_THRESHOLD && nextRetryQueue.length === 0) {
      nextRoundQueue.push(cardId);
    } else if (!nextRetryQueue.includes(cardId)) {
      nextRetryQueue.push(cardId);
    }
  }

  const nextDuration = session.durationMs + Math.max(0, Math.round(elapsedMs));
  const roundEmpty = nextRoundQueue.length === 0;
  const completed = roundEmpty && nextRetryQueue.length === 0;
  const roundFinished = roundEmpty && nextRetryQueue.length > 0;

  const updated: CramSession = {
    ...session,
    status: completed ? 'completed' : 'active',
    roundQueue: nextRoundQueue,
    retryQueue: nextRetryQueue,
    masteredIds: nextMastered,
    missCounts: nextMissCounts,
    firstPassCount: nextFirstPass,
    durationMs: nextDuration,
    updatedAt: nowIso,
    completedAt: completed ? nowIso : session.completedAt,
  };

  return { session: updated, roundFinished, completed };
}

export function advanceCramRound(
  session: CramSession,
  nowIso: string = new Date().toISOString(),
  rng?: () => number,
): CramSession {
  if (session.retryQueue.length === 0) {
    return {
      ...session,
      status: 'completed',
      completedAt: session.completedAt || nowIso,
      updatedAt: nowIso,
    };
  }
  const nextQueue = session.shuffle ? shuffleIds(session.retryQueue, rng) : [...session.retryQueue];
  return {
    ...session,
    status: 'active',
    round: session.round + 1,
    roundQueue: nextQueue,
    retryQueue: [],
    updatedAt: nowIso,
  };
}

export function summarizeCramSession(session: CramSession): CramSummary {
  const topMissed = Object.entries(session.missCounts)
    .filter(([, count]) => count > 0)
    .map(([cardId, missCount]) => ({ cardId, missCount }))
    .sort((a, b) => b.missCount - a.missCount || a.cardId.localeCompare(b.cardId));

  const firstPassRate = session.totalCards > 0
    ? Math.round((session.firstPassCount / session.totalCards) * 100)
    : 100;

  return {
    totalCards: session.totalCards,
    masteredCount: session.masteredIds.length,
    firstPassCount: session.firstPassCount,
    firstPassRate,
    round: session.round,
    durationMs: session.durationMs,
    missedCardIds: topMissed.map((x) => x.cardId),
    topMissed,
  };
}

export function updateCramCardHistory(
  existing: CramCardHistory | undefined,
  cardId: string,
  result: CramGradeResult,
  isFirstTouchInSession: boolean,
  nowIso: string = new Date().toISOString(),
): CramCardHistory {
  const prev: CramCardHistory = existing ?? {
    cardId,
    totalSessions: 0,
    totalMissCount: 0,
    lastMissedAt: '',
    lastPassedAt: '',
    updatedAt: nowIso,
  };
  return {
    cardId,
    totalSessions: prev.totalSessions + (isFirstTouchInSession ? 1 : 0),
    totalMissCount: prev.totalMissCount + (result === 'retry' ? 1 : 0),
    lastMissedAt: result === 'retry' ? nowIso : prev.lastMissedAt,
    lastPassedAt: result === 'pass' ? nowIso : prev.lastPassedAt,
    updatedAt: nowIso,
  };
}

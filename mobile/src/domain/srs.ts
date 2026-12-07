export type ReviewRating = 'forgot' | 'fuzzy' | 'good';

export const SRS_INTERVALS = [0, 1, 3, 7, 14, 30] as const;

export interface CardState {
  cardId: string;
  box: number;
  dueOn: string;
  lastReviewedOn: string;
  firstLearnedOn: string;
  lastRating: string;
  stateVersion: number;
  syncSeq: number;
  updatedAt: string;
}

export interface LocalCard {
  id: string;
  itemId: string;
  textbookId: string;
  subjectId: string;
  nodeId: string;
  templateType: 'word' | 'poem' | 'english' | 'qa';
  cardType: string;
  prompt: Record<string, unknown>;
  answer: Record<string, unknown>;
  sortOrder: number;
  archived: boolean;
}

export interface LearnerSettings {
  stagePreset: 'primary' | 'junior' | 'senior';
  dailyLimit: number;
  newLimit: number;
  timezone: string;
  enabledTextbooks: string[];
  disabledNodes?: string[];
  deferredCards?: string[];
  wishTitle?: string;
  wishCost?: number;
}

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function todayInTimezone(tz = 'Asia/Shanghai', now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * Pure SRS transition — MUST stay 100% identical to server/internal/api/learning.go AdvanceSchedule.
 */
export function advanceSchedule(box: number, rating: ReviewRating, reviewedOn: string): { nextBox: number; dueOn: string; days: number } {
  let nextBox = 1;
  let days = 1;
  if (rating === 'good') {
    nextBox = Math.min(box + 1, 5);
    days = SRS_INTERVALS[nextBox];
  } else if (rating === 'fuzzy') {
    if (box === 0) {
      nextBox = 1;
      days = 1;
    } else {
      nextBox = box;
      days = Math.min(SRS_INTERVALS[box], 2);
    }
  } else {
    nextBox = 1;
    days = 1;
  }
  return { nextBox, dueOn: addDays(reviewedOn, days), days };
}

/**
 * Dynamic rating button subtitles based on current box (fixes hardcoded prototype labels).
 */
export function previewRatingSubtitles(box: number): Record<ReviewRating, string> {
  const f = advanceSchedule(box, 'forgot', '2026-01-01').days;
  const z = advanceSchedule(box, 'fuzzy', '2026-01-01').days;
  const g = advanceSchedule(box, 'good', '2026-01-01').days;
  return {
    forgot: f === 1 ? '明天复测' : `${f} 天后复测`,
    fuzzy: z === 1 ? '明天再看' : `${z} 天后再看`,
    good: g === 1 ? '明天复习' : `${g} 天后复习`,
  };
}

/**
 * Builds today's study queue:
 * 1. Counts cards already reviewed today & new cards already learned today (cross-device accurate).
 * 2. Picks earliest-due learned cards first (regardless of whether their textbook is currently enabled for new cards).
 * 3. Fills remaining quota with round-robin new cards across enabled textbooks' subjects, up to newLimit.
 */
export function buildDailyQueue(
  cards: LocalCard[],
  stateMap: Record<string, CardState>,
  settings: LearnerSettings,
  today: string,
  nodeOrderMap?: Map<string, number>,
): { queue: LocalCard[]; doneToday: number; newLearnedToday: number; dueTotal: number } {
  const activeCards = cards.filter((c) => !c.archived);
  const enabledSet = new Set(settings.enabledTextbooks);
  const disabledNodeSet = new Set(settings.disabledNodes ?? []);
  const deferredCardSet = new Set(settings.deferredCards ?? []);
  const noneEnabled = enabledSet.has('__none__') || enabledSet.size === 0;

  let doneToday = 0;
  let newLearnedToday = 0;
  for (const st of Object.values(stateMap)) {
    if (st.lastReviewedOn === today) doneToday += 1;
    if (st.firstLearnedOn === today) newLearnedToday += 1;
  }

  const remainingTotal = Math.max(0, settings.dailyLimit - doneToday);
  const remainingNew = Math.max(0, settings.newLimit - newLearnedToday);

  const dueCards: Array<{ card: LocalCard; dueOn: string }> = [];
  const newBySubject = new Map<string, LocalCard[]>();

  for (const card of activeCards) {
    const st = stateMap[card.id];
    if (st && st.box > 0) {
      if (st.lastReviewedOn !== today && st.dueOn <= today) {
        dueCards.push({ card, dueOn: st.dueOn });
      }
    } else if (
      !noneEnabled &&
      enabledSet.has(card.textbookId) &&
      !disabledNodeSet.has(card.nodeId) &&
      !deferredCardSet.has(card.id)
    ) {
      const list = newBySubject.get(card.subjectId) ?? [];
      list.push(card);
      newBySubject.set(card.subjectId, list);
    }
  }

  dueCards.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.card.sortOrder - b.card.sortOrder);

  // Strictly order new cards by textbook chapter/unit order first, then card sortOrder
  for (const list of newBySubject.values()) {
    list.sort((a, b) => {
      const na = nodeOrderMap?.get(a.nodeId) ?? 0;
      const nb = nodeOrderMap?.get(b.nodeId) ?? 0;
      if (na !== nb) return na - nb;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.id.localeCompare(b.id);
    });
  }

  const queue: LocalCard[] = [];
  for (const d of dueCards) {
    if (queue.length >= remainingTotal) break;
    queue.push(d.card);
  }

  // Round-robin new cards across subjects
  const subjectKeys = Array.from(newBySubject.keys()).sort();
  const maxNewToAdd = Math.min(remainingNew, Math.max(0, remainingTotal - queue.length));
  let addedNew = 0;
  let progressed = true;
  while (addedNew < maxNewToAdd && progressed) {
    progressed = false;
    for (const key of subjectKeys) {
      if (addedNew >= maxNewToAdd) break;
      const list = newBySubject.get(key);
      if (list && list.length > 0) {
        queue.push(list.shift()!);
        addedNew += 1;
        progressed = true;
      }
    }
  }

  return { queue, doneToday, newLearnedToday, dueTotal: dueCards.length };
}

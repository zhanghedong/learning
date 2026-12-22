import { request } from './client';
import type { CramCardHistory, CramSession } from '../domain/cram';
import type { CardState, LearnerSettings, ReviewRating } from '../domain/srs';

export interface RemoteSubject {
  id: string;
  name: string;
  colorKey: string;
  iconName: string;
  sortOrder: number;
}

export interface RemoteTextbookSummary {
  id: string;
  subjectId: string;
  stage: 'primary' | 'junior' | 'senior' | 'extra';
  gradeLabel: string;
  publisher: string;
  title: string;
  description: string;
  publishedVersion: number;
  status: string;
  cardCount: number;
  sha256: string;
  updatedAt: string;
}

export interface RemoteNode {
  id: string;
  textbookId: string;
  parentId?: string | null;
  title: string;
  sortOrder: number;
}

export interface RemoteCard {
  id: string;
  itemId: string;
  textbookId: string;
  nodeId: string;
  templateType: 'word' | 'poem' | 'english' | 'qa';
  cardType: string;
  prompt: Record<string, unknown>;
  answer: Record<string, unknown>;
  sortOrder: number;
  archived: boolean;
}

export interface TextbookSnapshotResponse {
  textbookId: string;
  version: number;
  sha256: string;
  publishedAt: string;
  snapshot: {
    textbook: RemoteTextbookSummary;
    version: number;
    nodes: RemoteNode[];
    cards: RemoteCard[];
  };
}

export interface ReviewEventPayload {
  eventId: string;
  cardId: string;
  rating: ReviewRating;
  reviewedOn: string;
  baseStateVersion: number;
  durationMs?: number;
}

export interface ReviewEventOutcome {
  eventId: string;
  cardId: string;
  outcome: 'applied' | 'duplicate' | 'conflict_practice' | 'archived';
  archived?: boolean;
  cardState?: CardState;
}

export function fetchLearningCatalog(base: string, token: string) {
  return request<{ subjects: RemoteSubject[]; textbooks: RemoteTextbookSummary[] }>(
    base,
    '/learning/catalog',
    undefined,
    token,
    { method: 'GET' },
  );
}

export function fetchLearningContent(base: string, token: string, textbookId: string, version?: number) {
  const qs = version
    ? `?textbookId=${encodeURIComponent(textbookId)}&version=${version}`
    : `?textbookId=${encodeURIComponent(textbookId)}`;
  return request<TextbookSnapshotResponse>(base, `/learning/content${qs}`, undefined, token, { method: 'GET' });
}

export interface WeeklyDurationPoint {
  date: string;
  durationMs: number;
  reviews: number;
}

export function fetchLearningState(base: string, token: string, sinceSeq = 0) {
  return request<{
    settings: LearnerSettings;
    states: CardState[];
    latestSeq: number;
    todayDurationMs?: number;
    weeklyDurations?: WeeklyDurationPoint[];
  }>(
    base,
    `/learning/state?since_seq=${sinceSeq}`,
    undefined,
    token,
    { method: 'GET' },
  );
}

export function saveLearningSettings(base: string, token: string, settings: LearnerSettings) {
  return request<LearnerSettings>(base, '/learning/settings', settings, token, { method: 'PUT' });
}

export async function submitLearningReviews(base: string, token: string, events: ReviewEventPayload[]) {
  const results: ReviewEventOutcome[] = [];
  let latestSeq = 0;
  let pointsEarned = 0;
  // Chunk to <=100 events per request (respecting 256 KiB server limit)
  for (let i = 0; i < events.length; i += 100) {
    const chunk = events.slice(i, i + 100);
    const res = await request<{ results: ReviewEventOutcome[]; latestSeq: number; pointsEarned?: number }>(
      base,
      '/learning/reviews',
      { events: chunk },
      token,
      { method: 'POST' },
    );
    results.push(...res.results);
    if (res.latestSeq > latestSeq) latestSeq = res.latestSeq;
    pointsEarned += res.pointsEarned ?? 0;
  }
  return { results, latestSeq, pointsEarned };
}

export interface PersonalCardItem {
  id: string;
  front: string;
  back: string;
  note: string;
  starredCardId?: string;
  updatedAt?: string;
}

export interface RewardCatalogItem {
  id: string;
  title: string;
  iconName: string;
  cost: number;
  limitLabel: string;
}

export interface RewardRedemptionItem {
  id: string;
  rewardTitle: string;
  cost: number;
  status: string;
  createdAt: string;
}

export interface RewardLedgerItem {
  id: string;
  delta: number;
  kind: string;
  reason: string;
  createdAt: string;
}

export interface RewardSummaryResponse {
  balance: number;
  weekDaysDone: number;
  rewards: RewardCatalogItem[];
  redemptions: RewardRedemptionItem[];
  ledger: RewardLedgerItem[];
}

export interface RewardHistoryPage<T> {
  type: 'all' | 'redemptions';
  items: T[];
  hasMore: boolean;
  nextOffset: number;
}

export function fetchPersonalCards(base: string, token: string) {
  return request<{ cards: PersonalCardItem[] }>(base, '/learning/personal-cards', undefined, token, { method: 'GET' });
}

export function upsertPersonalCard(base: string, token: string, card: PersonalCardItem) {
  return request<PersonalCardItem>(base, '/learning/personal-cards', card, token, { method: 'POST' });
}

export function submitCardFeedback(
  base: string,
  token: string,
  payload: { id?: string; cardId: string; textbookId?: string; category: string; note: string },
) {
  return request<{ id: string; status: string }>(base, '/learning/feedback', payload, token, { method: 'POST' });
}

export function fetchRewardsSummary(base: string, token: string) {
  return request<RewardSummaryResponse>(base, '/rewards/summary', undefined, token, { method: 'GET' });
}

export function createRewardRedemption(base: string, token: string, rewardId: string) {
  return request<{ id: string; rewardTitle: string; cost: number; status: string; newBalance: number }>(
    base,
    '/rewards/redemptions',
    { rewardId },
    token,
    { method: 'POST' },
  );
}

export function redeemWishGoal(base: string, token: string, payload?: { title?: string; cost?: number }) {
  return request<{ id: string; rewardTitle: string; cost: number; status: string; newBalance: number }>(
    base,
    '/rewards/redeem-wish',
    payload ?? {},
    token,
    { method: 'POST' },
  );
}

export function fetchRewardsHistory(
  base: string,
  token: string,
  type: 'all',
  offset: number,
  limit?: number,
): Promise<RewardHistoryPage<RewardLedgerItem>>;
export function fetchRewardsHistory(
  base: string,
  token: string,
  type: 'redemptions',
  offset: number,
  limit?: number,
): Promise<RewardHistoryPage<RewardRedemptionItem>>;
export function fetchRewardsHistory(
  base: string,
  token: string,
  type: 'all' | 'redemptions',
  offset: number,
  limit = 30,
) {
  return request<RewardHistoryPage<RewardLedgerItem | RewardRedemptionItem>>(
    base,
    `/rewards/history?type=${type}&offset=${offset}&limit=${limit}`,
    undefined,
    token,
    { method: 'GET' },
  );
}

export function fetchCramState(base: string, token: string) {
  return request<{ sessions: CramSession[]; cardHistory: CramCardHistory[] }>(
    base,
    '/learning/cram/state',
    undefined,
    token,
    { method: 'GET' },
  );
}

export function upsertCramSession(base: string, token: string, session: CramSession) {
  return request<{ ok: boolean; ignoredStale?: boolean; session?: CramSession }>(
    base,
    `/learning/cram/sessions/${encodeURIComponent(session.id)}`,
    session,
    token,
    { method: 'PUT' },
  );
}

export function archiveCramSession(base: string, token: string, sessionId: string) {
  return request<{ ok: boolean; archived: boolean }>(
    base,
    `/learning/cram/sessions/${encodeURIComponent(sessionId)}`,
    undefined,
    token,
    { method: 'DELETE' },
  );
}

export function upsertCramHistory(base: string, token: string, items: CramCardHistory[]) {
  return request<{ ok: boolean; count: number }>(
    base,
    '/learning/cram/history/upsert',
    { items },
    token,
    { method: 'POST' },
  );
}

export function feedCramCardsToSrs(base: string, token: string, cardIds: string[], dueOn: string) {
  return request<{ ok: boolean; updated: number; latestSeq?: number }>(
    base,
    '/learning/cram/feed-srs',
    { cardIds, dueOn },
    token,
    { method: 'POST' },
  );
}

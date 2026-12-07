import type { ReviewRating } from './srs';

export interface CardTimingLimits {
  idleMs: number;
  maxMs: number;
}

export const RAPID_TAP_THRESHOLD_MS = 1500;
export const RAPID_STREAK_TRIGGER = 3;
export const NEW_CARD_FLIP_BUFFER_MS = 600;
export const RAPID_BRAKE_COOLDOWN_MS = 2000;

export function getCardTimingLimits(templateType: string): CardTimingLimits {
  switch (templateType) {
    case 'word':
    case 'english':
      return { idleMs: 30_000, maxMs: 60_000 };
    case 'qa':
      return { idleMs: 45_000, maxMs: 90_000 };
    case 'poem':
      return { idleMs: 60_000, maxMs: 180_000 };
    default:
      return { idleMs: 45_000, maxMs: 90_000 };
  }
}

/**
 * Authentic per-card study duration tracker:
 * - Pauses immediately when app backgrounds / screen locks / modal opens.
 * - Caps any single uninterrupted silent gap at `idleMs` (idle auto-pause).
 * - Caps total card duration at `maxMs` per template type.
 * - Guards against negative or jumped wall-clock deltas.
 */
export class CardDurationTracker {
  private limits: CardTimingLimits = getCardTimingLimits('word');
  private activeMs = 0;
  private running = false;
  private lastTickAt = 0;

  start(templateType: string, nowMs: number = Date.now()): void {
    this.limits = getCardTimingLimits(templateType);
    this.activeMs = 0;
    this.running = true;
    this.lastTickAt = nowMs;
  }

  private flushElapsed(nowMs: number): void {
    if (!this.running) return;
    const rawDelta = nowMs - this.lastTickAt;
    if (rawDelta > 0) {
      // Any silent gap longer than idleMs only counts up to idleMs (auto-paused thereafter)
      const effectiveDelta = Math.min(rawDelta, this.limits.idleMs);
      this.activeMs = Math.min(this.limits.maxMs, this.activeMs + effectiveDelta);
    }
    this.lastTickAt = nowMs;
  }

  pause(nowMs: number = Date.now()): void {
    if (!this.running) return;
    this.flushElapsed(nowMs);
    this.running = false;
  }

  resume(nowMs: number = Date.now()): void {
    if (this.running) return;
    this.running = true;
    this.lastTickAt = nowMs;
  }

  recordInteraction(nowMs: number = Date.now()): void {
    if (this.running) {
      this.flushElapsed(nowMs);
    } else {
      this.running = true;
      this.lastTickAt = nowMs;
    }
  }

  finish(nowMs: number = Date.now()): number {
    this.flushElapsed(nowMs);
    this.running = false;
    return Math.max(0, Math.min(this.limits.maxMs, Math.round(this.activeMs)));
  }

  reset(): void {
    this.activeMs = 0;
    this.running = false;
    this.lastTickAt = 0;
  }
}

export function nextRapidStreak(prevStreak: number, durationMs: number, rating: ReviewRating): number {
  if (rating === 'good' && durationMs > 0 && durationMs < RAPID_TAP_THRESHOLD_MS) {
    return prevStreak + 1;
  }
  return 0;
}

export function getRatingLockState(prevBox: number, rapidStreak: number): { lockMs: number; brakeActive: boolean } {
  if (rapidStreak >= RAPID_STREAK_TRIGGER) {
    return { lockMs: RAPID_BRAKE_COOLDOWN_MS, brakeActive: true };
  }
  if (prevBox <= 1) {
    return { lockMs: NEW_CARD_FLIP_BUFFER_MS, brakeActive: false };
  }
  return { lockMs: 0, brakeActive: false };
}

export function formatStudyDuration(ms: number): string {
  if (!ms || ms <= 0) return '';
  if (ms < 60_000) {
    return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  }
  const totalMin = Math.round(ms / 60_000);
  if (totalMin < 60) {
    return `${totalMin} 分钟`;
  }
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
}

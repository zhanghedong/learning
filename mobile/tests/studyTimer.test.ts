import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CardDurationTracker,
  formatStudyDuration,
  getCardTimingLimits,
  getRatingLockState,
  nextRapidStreak,
} from '../src/domain/studyTimer.ts';

test('CardDurationTracker pauses cleanly on background and caps idle gaps & max duration', () => {
  const tracker = new CardDurationTracker();
  tracker.start('word', 1000);
  // Active for 8s, then app goes to background for 5 minutes
  tracker.pause(9000);
  tracker.resume(309_000);
  // Active for 6s more, then rate
  const ms = tracker.finish(315_000);
  assert.equal(ms, 14_000);

  // Idle timeout: user leaves word card open for 3 minutes without touching anything (idle=30s)
  tracker.start('word', 0);
  const idleCapped = tracker.finish(180_000);
  assert.equal(idleCapped, 30_000);

  // Hard cap: user keeps interacting every 20s for 5 minutes on a word card (max=60s)
  tracker.start('word', 0);
  for (let t = 20_000; t <= 300_000; t += 20_000) {
    tracker.recordInteraction(t);
  }
  assert.equal(tracker.finish(310_000), 60_000);

  // Poem card allows longer recitations up to 180s
  assert.deepEqual(getCardTimingLimits('poem'), { idleMs: 60_000, maxMs: 180_000 });
  tracker.start('poem', 0);
  tracker.recordInteraction(50_000);
  tracker.recordInteraction(100_000);
  tracker.recordInteraction(150_000);
  assert.equal(tracker.finish(175_000), 175_000);
});

test('RapidTapGuard allows 0ms on mastered cards and triggers 2s brake after 3 rapid goods', () => {
  assert.deepEqual(getRatingLockState(3, 0), { lockMs: 0, brakeActive: false });
  assert.deepEqual(getRatingLockState(0, 0), { lockMs: 600, brakeActive: false });
  assert.deepEqual(getRatingLockState(3, 2), { lockMs: 0, brakeActive: false });
  assert.deepEqual(getRatingLockState(3, 3), { lockMs: 2000, brakeActive: true });

  let streak = 0;
  streak = nextRapidStreak(streak, 900, 'good');
  assert.equal(streak, 1);
  streak = nextRapidStreak(streak, 1100, 'good');
  assert.equal(streak, 2);
  streak = nextRapidStreak(streak, 800, 'good');
  assert.equal(streak, 3);
  // Normal pace or non-good rating resets streak
  assert.equal(nextRapidStreak(streak, 2500, 'good'), 0);
  assert.equal(nextRapidStreak(streak, 700, 'forgot'), 0);
});

test('formatStudyDuration formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatStudyDuration(0), '');
  assert.equal(formatStudyDuration(12_400), '12 秒');
  assert.equal(formatStudyDuration(185_000), '3 分钟');
  assert.equal(formatStudyDuration(3_600_000), '1 小时');
  assert.equal(formatStudyDuration(4_500_000), '1 小时 15 分钟');
});

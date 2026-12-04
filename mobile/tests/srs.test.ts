import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceSchedule, buildDailyQueue, previewRatingSubtitles, type CardState, type LearnerSettings, type LocalCard } from '../src/domain/srs.ts';

test('SRS golden vectors match Go server AdvanceSchedule', () => {
  const cases: Array<[number, 'forgot' | 'fuzzy' | 'good', string, number, string]> = [
    [0, 'good', '2026-12-01', 1, '2026-12-02'],
    [0, 'fuzzy', '2026-12-01', 1, '2026-12-02'],
    [0, 'forgot', '2026-12-01', 1, '2026-12-02'],
    [1, 'good', '2026-12-02', 2, '2026-12-05'],
    [1, 'fuzzy', '2026-12-02', 1, '2026-12-03'],
    [2, 'good', '2026-12-05', 3, '2026-12-12'],
    [2, 'fuzzy', '2026-12-05', 2, '2026-12-07'],
    [3, 'good', '2026-12-12', 4, '2026-12-26'],
    [4, 'good', '2026-12-01', 5, '2026-12-31'],
    [5, 'good', '2026-12-01', 5, '2026-12-31'],
    [4, 'forgot', '2026-12-05', 1, '2026-12-06'],
    [5, 'fuzzy', '2026-12-05', 5, '2026-12-07'],
  ];
  for (const [box, rating, date, wantBox, wantDue] of cases) {
    const got = advanceSchedule(box, rating, date);
    assert.equal(got.nextBox, wantBox);
    assert.equal(got.dueOn, wantDue);
  }
});

test('previewRatingSubtitles adapts dynamically to box', () => {
  const newCard = previewRatingSubtitles(0);
  assert.equal(newCard.forgot, '明天复测');
  assert.equal(newCard.fuzzy, '明天再看');
  assert.equal(newCard.good, '明天复习');

  const box2 = previewRatingSubtitles(2);
  assert.equal(box2.forgot, '明天复测');
  assert.equal(box2.fuzzy, '2 天后再看');
  assert.equal(box2.good, '7 天后复习');
});

test('buildDailyQueue prioritizes earliest due cards and round-robins new cards across subjects', () => {
  const cards: LocalCard[] = [
    { id: 'c1', itemId: 'i1', textbookId: 'b1', subjectId: 'chinese', nodeId: 'n1', templateType: 'word', cardType: 'default', prompt: {}, answer: {}, sortOrder: 1, archived: false },
    { id: 'c2', itemId: 'i2', textbookId: 'b1', subjectId: 'chinese', nodeId: 'n1', templateType: 'word', cardType: 'default', prompt: {}, answer: {}, sortOrder: 2, archived: false },
    { id: 'e1', itemId: 'i3', textbookId: 'b2', subjectId: 'english', nodeId: 'n2', templateType: 'english', cardType: 'default', prompt: {}, answer: {}, sortOrder: 1, archived: false },
    { id: 'p1', itemId: 'i4', textbookId: 'b3', subjectId: 'poem', nodeId: 'n3', templateType: 'poem', cardType: 'default', prompt: {}, answer: {}, sortOrder: 1, archived: false },
  ];
  const states: Record<string, CardState> = {
    p1: { cardId: 'p1', box: 1, dueOn: '2026-12-03', lastReviewedOn: '2026-12-02', firstLearnedOn: '2026-12-02', lastRating: 'good', stateVersion: 1, syncSeq: 1, updatedAt: '' },
  };
  const settings: LearnerSettings = { stagePreset: 'junior', dailyLimit: 3, newLimit: 2, timezone: 'Asia/Shanghai', enabledTextbooks: ['b1', 'b2'] };
  const res = buildDailyQueue(cards, states, settings, '2026-12-04');

  // p1 is due even though b3 is not in enabledTextbooks; then 2 new cards round-robined: chinese c1, english e1
  assert.deepEqual(res.queue.map((c) => c.id), ['p1', 'c1', 'e1']);
  assert.equal(res.dueTotal, 1);
  assert.equal(res.doneToday, 0);

  // When all textbooks are explicitly disabled (__none__), 0 new cards are added but due learned card p1 remains
  const noneRes = buildDailyQueue(cards, states, { ...settings, enabledTextbooks: ['__none__'] }, '2026-12-04');
  assert.deepEqual(noneRes.queue.map((c) => c.id), ['p1']);
});

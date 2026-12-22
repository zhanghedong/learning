import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceCramRound,
  buildDefaultCramTitle,
  createCramSession,
  filterCramCards,
  gradeCramCard,
  summarizeCramSession,
  updateCramCardHistory,
} from '../src/domain/cram.ts';
import type { CardState, LocalCard } from '../src/domain/srs.ts';

function makeCard(id: string): LocalCard {
  return {
    id,
    itemId: `it_${id}`,
    textbookId: 'tb_1',
    subjectId: 'english',
    nodeId: 'nd_1',
    templateType: 'english',
    cardType: 'default',
    prompt: { zh: `中文 ${id}` },
    answer: { word: `word ${id}` },
    sortOrder: 1,
    archived: false,
  };
}

test('cram completes in round 1 when all cards pass on first try', () => {
  let sess = createCramSession({
    id: 'cram_1',
    title: 'Unit 1 速刷',
    nodeIds: ['nd_1'],
    cardIds: ['c1', 'c2', 'c3'],
    filterMode: 'all',
    shuffle: false,
    nowIso: '2026-12-21T10:00:00Z',
  });

  let out = gradeCramCard(sess, 'c1', 'pass', '2026-12-21T10:00:05Z', 5000);
  assert.equal(out.completed, false);
  assert.equal(out.roundFinished, false);
  sess = out.session;

  out = gradeCramCard(sess, 'c2', 'pass', '2026-12-21T10:00:10Z', 5000);
  sess = out.session;

  out = gradeCramCard(sess, 'c3', 'pass', '2026-12-21T10:00:15Z', 5000);
  assert.equal(out.completed, true);
  assert.equal(out.session.status, 'completed');
  assert.equal(out.session.firstPassCount, 3);

  const summary = summarizeCramSession(out.session);
  assert.equal(summary.firstPassRate, 100);
  assert.deepEqual(summary.missedCardIds, []);
  assert.equal(summary.durationMs, 15000);
});

test('cram converges across multiple rounds when retry queue is used (>5 cards)', () => {
  let sess = createCramSession({
    id: 'cram_2',
    title: 'Unit 1-2',
    nodeIds: ['nd_1', 'nd_2'],
    cardIds: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
    filterMode: 'all',
    shuffle: false,
  });

  sess = gradeCramCard(sess, 'c1', 'retry').session;
  assert.deepEqual(sess.retryQueue, ['c1']);
  sess = gradeCramCard(sess, 'c2', 'retry').session;
  assert.deepEqual(sess.retryQueue, ['c1', 'c2']);
  for (const id of ['c3', 'c4', 'c5']) {
    sess = gradeCramCard(sess, id, 'pass').session;
  }
  const endR1 = gradeCramCard(sess, 'c6', 'pass');
  assert.equal(endR1.roundFinished, true);
  assert.equal(endR1.completed, false);
  assert.equal(endR1.session.firstPassCount, 4);

  sess = advanceCramRound(endR1.session);
  assert.equal(sess.round, 2);
  assert.deepEqual(sess.roundQueue, ['c1', 'c2']);
  assert.deepEqual(sess.retryQueue, []);

  // Small tail (<=5): missing c1 loops it to end of current round directly
  sess = gradeCramCard(sess, 'c1', 'retry').session;
  assert.deepEqual(sess.roundQueue, ['c2', 'c1']);
  assert.equal(sess.missCounts.c1, 2);

  sess = gradeCramCard(sess, 'c2', 'pass').session;
  const done = gradeCramCard(sess, 'c1', 'pass');
  assert.equal(done.completed, true);
  assert.equal(done.session.masteredIds.length, 6);

  const summary = summarizeCramSession(done.session);
  assert.equal(summary.firstPassRate, 67);
  assert.deepEqual(summary.topMissed, [
    { cardId: 'c1', missCount: 2 },
    { cardId: 'c2', missCount: 1 },
  ]);
});

test('cram filters cards by all, weak, and history_miss', () => {
  const cards = ['c1', 'c2', 'c3'].map(makeCard);
  const states: Record<string, CardState> = {
    c1: { cardId: 'c1', box: 4, dueOn: '2027-01-01', lastReviewedOn: '2026-12-20', firstLearnedOn: '2026-12-01', lastRating: 'good', stateVersion: 3, syncSeq: 3, updatedAt: '' },
    c2: { cardId: 'c2', box: 1, dueOn: '2026-12-22', lastReviewedOn: '2026-12-21', firstLearnedOn: '2026-12-20', lastRating: 'forgot', stateVersion: 1, syncSeq: 1, updatedAt: '' },
  };
  const history = {
    c1: updateCramCardHistory(undefined, 'c1', 'retry', true, '2026-12-10T00:00:00Z'),
  };

  assert.deepEqual(filterCramCards(cards, states, history, 'all').map((c) => c.id), ['c1', 'c2', 'c3']);
  assert.deepEqual(filterCramCards(cards, states, history, 'weak').map((c) => c.id), ['c2', 'c3']);
  assert.deepEqual(filterCramCards(cards, states, history, 'history_miss').map((c) => c.id), ['c1']);
});

test('cram builds readable default titles', () => {
  assert.equal(buildDefaultCramTitle(['Unit 1 · 重点句子（47）']), 'Unit 1 · 重点句子');
  assert.equal(buildDefaultCramTitle(['Unit 1 · 短语（6）', 'Unit 2 · 短语（7）']), 'Unit 1 · 短语 等 2 节');
});

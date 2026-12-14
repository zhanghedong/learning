import assert from 'node:assert/strict';
import test from 'node:test';
import type { TutorMessageItem } from '../src/api/tutorApi.ts';
import {
  canTriggerLoadOlderBatch,
  createHistoryLayoutGate,
  mergePreservingLocalKeys,
  mergeRecoveredSessionMessages,
  cachedSyncTarget,
  mergeTutorHistory,
} from '../src/components/tutorHistoryHelpers.ts';

function makeMsg(overrides: Partial<TutorMessageItem> & Pick<TutorMessageItem, 'id' | 'role'>): TutorMessageItem {
  return {
    content: '',
    images: [],
    attachments: [],
    mode: 'socratic',
    status: 'completed',
    feedback: 0,
    createdAt: 1700000000,
    ...overrides,
  };
}

test('sync warms only the destination cache until the fade commits the new session', () => {
  const request = { requestSeq: 3, currentSeq: 3, hasPendingStream: false, activeId: 'A', requestedId: 'B' };
  assert.equal(cachedSyncTarget(request), 'cache');
  assert.equal(cachedSyncTarget({ ...request, activeId: 'B' }), 'active');
  assert.equal(cachedSyncTarget({ ...request, currentSeq: 4 }), 'discard');
  assert.equal(cachedSyncTarget({ ...request, hasPendingStream: true }), 'discard');
});

test('canTriggerLoadOlderBatch prevents bursty multi-batch expansion while a batch is in flight', () => {
  assert.equal(
    canTriggerLoadOlderBatch({ hiddenOlderCount: 40, offsetY: 450, inFlight: false }),
    true,
  );
  assert.equal(
    canTriggerLoadOlderBatch({ hiddenOlderCount: 40, offsetY: 450, inFlight: true }),
    false,
  );
  assert.equal(
    canTriggerLoadOlderBatch({ hiddenOlderCount: 0, offsetY: 100, inFlight: false }),
    false,
  );
  assert.equal(
    canTriggerLoadOlderBatch({ hiddenOlderCount: 40, offsetY: 800, inFlight: false }),
    false,
  );
});

test('mergeRecoveredSessionMessages restores completed server reply and preserves localKey when ids match', () => {
  const prev = [
    makeMsg({ id: 'u_1', localKey: 'u_1', role: 'user', content: '求解 x^2=4' }),
    makeMsg({
      id: 'a_1',
      replyToId: 'u_1',
      localKey: 'a_1',
      role: 'assistant',
      content: '正在',
      status: 'failed',
      failureMessage: '答疑连接中断了，可以稍后重新发送。',
    }),
  ];
  const remoteCompleted = [
    makeMsg({ id: 'msg_1', role: 'user', content: '求解 x^2=4' }),
    makeMsg({ id: 'msg_2', role: 'assistant', content: 'x = ±2', status: 'completed' }),
  ];

  const merged = mergeRecoveredSessionMessages(prev, remoteCompleted, 'a_1');
  assert.ok(merged);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].localKey, 'u_1');
  assert.equal(merged[1].id, 'msg_2');
  assert.equal(merged[1].status, 'completed');
  assert.equal(merged[1].content, 'x = ±2');
});

test('mergeRecoveredSessionMessages keeps local failure notice if server did not save an assistant reply', () => {
  const prev = [
    makeMsg({ id: 'u_1', localKey: 'u_1', role: 'user', content: '求解 x^2=4' }),
    makeMsg({
      id: 'a_1',
      replyToId: 'u_1',
      localKey: 'a_1',
      role: 'assistant',
      content: '',
      status: 'failed',
      failureMessage: '答疑连接中断了，可以稍后重新发送。',
    }),
  ];
  const remoteOnlyUser = [
    makeMsg({ id: 'msg_1', role: 'user', content: '求解 x^2=4' }),
  ];

  assert.equal(mergeRecoveredSessionMessages(prev, remoteOnlyUser, 'a_1'), null);
});

test('mergePreservingLocalKeys retains localKey for matched message ids', () => {
  const prev = [makeMsg({ id: 'm1', localKey: 'lk1', role: 'assistant', content: 'hi' })];
  const next = [makeMsg({ id: 'm1', role: 'assistant', content: 'hi!' })];
  const merged = mergePreservingLocalKeys(prev, next);
  assert.equal(merged[0].localKey, 'lk1');
});

test('background recovery and cached reload keep a failed turn when only older replies exist', () => {
  const history = [
    makeMsg({ id: 'u1', role: 'user', content: '再解释一下' }),
    makeMsg({ id: 'a1', role: 'assistant', content: '旧回复' }),
  ];
  const question = makeMsg({ id: 'u2', role: 'user', content: '再解释一下', images: ['photo'] });
  const failed = makeMsg({ id: 'a2', role: 'assistant', status: 'failed', replyToId: question.id });
  const local = [...history, question, failed];
  assert.equal(mergeRecoveredSessionMessages(local, history, failed.id), null);
  assert.equal(mergeTutorHistory(local, history), local);

  const answer = makeMsg({ id: 'reply', role: 'assistant', content: '新回复' });
  const remote = [...history, { ...question, id: 'saved' }, answer];
  assert.equal(mergeRecoveredSessionMessages(local, remote, 'stale'), null);
  assert.equal(mergeRecoveredSessionMessages(local, [...history, { ...question, images: [] }, answer], failed.id), null);
  assert.equal(mergeRecoveredSessionMessages(local, [...history, { ...question, content: '其他' }, answer], failed.id), null);
  assert.equal(mergeRecoveredSessionMessages(local, [history[0], answer, question, answer], failed.id), null);
  const later = makeMsg({ id: 'u3', role: 'user', content: '下一题' });
  const recovered = mergeTutorHistory(local, [...remote, later]);
  assert.equal(recovered[4], later);
  assert.equal(recovered[3].id, 'reply');
  assert.equal(recovered[3].localKey, failed.id);
});

test('cold history waits for all distinct rich replies, including early measurements', () => {
  let reveals = 0;
  const gate = createHistoryLayoutGate(['first', 'second']);
  gate.ready('second');
  gate.wait(() => reveals++, 1800);
  gate.ready('second');
  gate.ready('stale');
  assert.equal(reveals, 0);
  gate.ready('first');
  gate.ready('first');
  assert.equal(reveals, 1);
  createHistoryLayoutGate([]).wait(() => reveals++, 1800);
  assert.equal(reveals, 2);
});

test('switching cancels a pending reveal and a stalled renderer releases only once', async () => {
  const events: string[] = [];
  const old = createHistoryLayoutGate(['old']);
  const cancel = old.wait(() => events.push('old'), 0);
  cancel();
  old.ready('old');
  const current = createHistoryLayoutGate(['slow']);
  await new Promise<void>((resolve) => {
    current.wait(() => {
      events.push('current');
      resolve();
    }, 0);
  });
  current.ready('slow');
  assert.deepEqual(events, ['current']);
});

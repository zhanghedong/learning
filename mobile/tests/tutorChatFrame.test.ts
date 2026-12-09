import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTutorRequest } from '../src/components/tutorChatFrame.ts';

test('matches the first acknowledgment by client message ID and later deltas by task ID', () => {
  assert.equal(matchesTutorRequest({ client_msg_id: 'current', task_id: 'task1' }, 'current', ''), true);
  assert.equal(matchesTutorRequest({ task_id: 'task1' }, 'current', 'task1'), true);
  assert.equal(matchesTutorRequest({ client_msg_id: 'current' }, 'current', ''), true);
});

test('ignores account-wide frames from another turn or device', () => {
  assert.equal(matchesTutorRequest({ client_msg_id: 'old', task_id: 'task2' }, 'current', ''), false);
  assert.equal(matchesTutorRequest({ task_id: 'task2' }, 'current', 'task1'), false);
  assert.equal(matchesTutorRequest({ client_msg_id: 'current', task_id: 'task2' }, 'current', 'task1'), false);
  assert.equal(matchesTutorRequest({ task_id: 'task1' }, '', 'task1'), false);
  assert.equal(matchesTutorRequest({}, 'current', ''), false);
});

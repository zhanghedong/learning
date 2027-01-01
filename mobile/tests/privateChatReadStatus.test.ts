import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareSeq,
  computeMaxPeerMessageSeq,
  isMessageRead,
  maxSeq,
} from '../src/features/privateChat/utils/readStatus.ts';

test('compareSeq and maxSeq handle multi-digit decimal strings numerically', () => {
  assert.equal(compareSeq('9', '10'), -1);
  assert.equal(compareSeq('10', '9'), 1);
  assert.equal(compareSeq('42', '42'), 0);
  assert.equal(compareSeq(null, '0'), 0);
  assert.equal(compareSeq('invalid', '5'), -1);
  assert.equal(maxSeq('9', '10'), '10');
  assert.equal(maxSeq('12', '3'), '12');
});

test('isMessageRead marks only sent outgoing messages with seq <= peerReadSeq as read', () => {
  assert.equal(isMessageRead({ isMine: true, status: 'sent', seq: '5' }, '5'), true);
  assert.equal(isMessageRead({ isMine: true, status: 'sent', seq: '5' }, '12'), true);
  assert.equal(isMessageRead({ isMine: true, status: 'sent', seq: '12' }, '5'), false);
  assert.equal(isMessageRead({ isMine: true, status: 'sent', seq: '5' }, '0'), false);
  assert.equal(isMessageRead({ isMine: true, status: 'sending', seq: null }, '99'), false);
  assert.equal(isMessageRead({ isMine: true, status: 'recalled', seq: '5' }, '99'), false);
  assert.equal(isMessageRead({ isMine: false, status: 'sent', seq: '5' }, '99'), false);
});

test('computeMaxPeerMessageSeq picks the highest seq among incoming messages only', () => {
  const max = computeMaxPeerMessageSeq([
    { isMine: true, seq: '100' },
    { isMine: false, seq: '9' },
    { isMine: false, seq: '12' },
    { isMine: false, seq: null },
    { isMine: true, seq: '101' },
  ]);
  assert.equal(max, '12');
  assert.equal(computeMaxPeerMessageSeq([{ isMine: true, seq: '50' }]), '0');
});

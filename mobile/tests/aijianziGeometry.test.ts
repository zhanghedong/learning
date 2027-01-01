import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIJIANZI_GEOMETRY_TITLE,
  AIJIANZI_GEOMETRY_URL,
  canAccessAijianziGeometry,
  normalizePhoneDigits,
} from '../src/domain/aijianziGeometry.ts';

test('exposes expected title and URL', () => {
  assert.equal(AIJIANZI_GEOMETRY_TITLE, '爱尖子几何');
  assert.equal(AIJIANZI_GEOMETRY_URL, 'http://192.168.3.16:18765/videos');
});

test('normalizes Chinese mobile numbers with or without +86 prefix', () => {
  assert.equal(normalizePhoneDigits('13075910117'), '13075910117');
  assert.equal(normalizePhoneDigits('+8613075910117'), '13075910117');
  assert.equal(normalizePhoneDigits('+86 137-6389-5603'), '13763895603');
  assert.equal(normalizePhoneDigits('8613763895603'), '13763895603');
  assert.equal(normalizePhoneDigits(''), '');
  assert.equal(normalizePhoneDigits(null), '');
});

test('allows only whitelisted accounts', () => {
  assert.equal(canAccessAijianziGeometry({ phone: '13075910117' }), true);
  assert.equal(canAccessAijianziGeometry({ phone: '+8613075910117' }), true);
  assert.equal(canAccessAijianziGeometry({ phone: '13763895603' }), true);
  assert.equal(canAccessAijianziGeometry({ phone: '+8613763895603' }), true);

  assert.equal(canAccessAijianziGeometry({ phone: '+8613800138000' }), false);
  assert.equal(canAccessAijianziGeometry({ phone: '13075910118' }), false);
  assert.equal(canAccessAijianziGeometry({ email: '13075910117@example.com' }), false);
  assert.equal(canAccessAijianziGeometry({}), false);
  assert.equal(canAccessAijianziGeometry(null), false);
  assert.equal(canAccessAijianziGeometry(undefined), false);
});

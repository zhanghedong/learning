import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAndroidUpdate, describeAndroidUpdate, findAndroidUpdate } from '../src/api/androidUpdate.ts';

const release = { versionCode: 3, versionName: '0.1.2', notes: '修复答疑显示' };

test('finds a newer Android build and constructs the official APK URL', () => {
  assert.deepEqual(findAndroidUpdate({ ...release, downloadUrl: 'https://example.com/other.apk' }, 2), {
    ...release,
    downloadUrl: 'https://review.studynote.me/downloads/android/review-3.apk',
  });
});

test('does not advertise an equal or older Android build', () => {
  assert.equal(findAndroidUpdate(release, 3), null);
  assert.equal(findAndroidUpdate(release, 4), null);
});

test('keeps the update prompt concise while retaining Android install instructions', () => {
  const note = '📚'.repeat(181);
  assert.equal(describeAndroidUpdate(note), `${'📚'.repeat(180)}…\n\n下载完成后，打开 APK 并按 Android 系统提示确认安装。`);
  assert.equal(describeAndroidUpdate(''), '下载完成后，打开 APK 并按 Android 系统提示确认安装。');
});

test('rejects unusable build numbers and invalid release data', () => {
  assert.throws(() => findAndroidUpdate(release, 0));
  assert.throws(() => findAndroidUpdate(null, 2));
  assert.throws(() => findAndroidUpdate({ ...release, versionCode: '3' }, 2));
  assert.throws(() => findAndroidUpdate({ ...release, versionCode: 3.5 }, 2));
  assert.throws(() => findAndroidUpdate({ ...release, versionName: ' ' }, 2));
  assert.throws(() => findAndroidUpdate({ ...release, notes: 'x'.repeat(2001) }, 2));
});

test('checks the official manifest and reports a missing feed as an error', async (t) => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://review.studynote.me/downloads/android/latest.json');
    assert.equal(options.signal, signal);
    assert.equal(options.cache, 'no-store');
    return Response.json(release);
  });
  assert.equal((await checkAndroidUpdate(2, signal))?.versionCode, 3);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(checkAndroidUpdate(2, signal));
});

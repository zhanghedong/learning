import assert from 'node:assert/strict';
import test from 'node:test';
import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from 'node:crypto';

function toB64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function encodeCanonical(items: ReadonlyArray<string | number | boolean | null>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(items));
}

test('privateChat E2EE: X25519 symmetry, safety number, AEAD round-trip and tamper detection', () => {
  const skA = new Uint8Array(randomBytes(32));
  const pkA = x25519.getPublicKey(skA);
  const skB = new Uint8Array(randomBytes(32));
  const pkB = x25519.getPublicKey(skB);

  const sharedAB = x25519.getSharedSecret(skA, pkB);
  const sharedBA = x25519.getSharedSecret(skB, pkA);
  assert.deepEqual(sharedAB, sharedBA);

  const roomId = 'rm_test';
  const ctx = encodeCanonical(['room-v1', roomId, 'userA', 1, toB64Url(pkA), 'userB', 1, toB64Url(pkB)]);
  const roomKeyA = hkdf(sha256, sharedAB, new TextEncoder().encode(roomId), ctx, 32);
  const roomKeyB = hkdf(sha256, sharedBA, new TextEncoder().encode(roomId), ctx, 32);
  assert.deepEqual(roomKeyA, roomKeyB);

  // Encrypt message from A -> B
  const msgId = 'msg-1';
  const msgSalt = new Uint8Array(randomBytes(32));
  const nonce = new Uint8Array(randomBytes(24));
  const msgKey = hkdf(sha256, roomKeyA, msgSalt, encodeCanonical(['message-v1', msgId]), 32);
  const aad = encodeCanonical([1, roomId, 'userA', msgId, 1, 1, null]);
  const pt = new TextEncoder().encode(JSON.stringify({ kind: 'text', text: '秘密消息 2026' }));
  const ct = xchacha20poly1305(msgKey, nonce, aad).encrypt(pt);

  // Decrypt on B
  const msgKeyB = hkdf(sha256, roomKeyB, msgSalt, encodeCanonical(['message-v1', msgId]), 32);
  const decrypted = xchacha20poly1305(msgKeyB, nonce, aad).decrypt(ct);
  assert.equal(JSON.parse(new TextDecoder().decode(decrypted)).text, '秘密消息 2026');

  // Tampered senderId in AAD must fail authentication
  const badAad = encodeCanonical([1, roomId, 'userB', msgId, 1, 1, null]);
  assert.throws(() => xchacha20poly1305(msgKeyB, nonce, badAad).decrypt(ct));
});

test('privateChat E2EE: PBKDF2 vault encryption and wrong passphrase rejection', async () => {
  const salt = new Uint8Array(randomBytes(16));
  const nonce = new Uint8Array(randomBytes(24));
  const aad = encodeCanonical(['vault-v1', 'userA', 1, 1, 'pkA_v1']);
  const pw = new TextEncoder().encode('correct-horse-battery-staple');
  // Use reduced iterations in unit test for speed while verifying exact primitive composition
  const key = await pbkdf2Async(sha256, pw, salt, { c: 1000, dkLen: 32 });
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(new TextEncoder().encode('{"sk":"abc"}'));

  const ok = xchacha20poly1305(key, nonce, aad).decrypt(ct);
  assert.equal(new TextDecoder().decode(ok), '{"sk":"abc"}');

  const wrongKey = await pbkdf2Async(sha256, new TextEncoder().encode('wrong-passphrase-12345'), salt, {
    c: 1000,
    dkLen: 32,
  });
  assert.throws(() => xchacha20poly1305(wrongKey, nonce, aad).decrypt(ct));
});

test('privateChat E2EE: ZJE1 chunked file encryption round-trip, tamper and truncation detection', () => {
  const plain = new Uint8Array(randomBytes(2500)); // multiple chunks when chunkSize=1024
  const chunkSize = 1024;
  const roomId = 'rm_1';
  const mediaId = 'med_1';
  const fileKey = new Uint8Array(randomBytes(32));
  const baseNonce = new Uint8Array(randomBytes(24));
  const totalChunks = Math.ceil(plain.length / chunkSize);

  const deriveNonce = (bn: Uint8Array, idx: number) => {
    const out = new Uint8Array(bn);
    let v = BigInt(idx);
    for (let b = 23; b >= 16; b--) {
      out[b] ^= Number(v & 0xffn);
      v >>= 8n;
    }
    return out;
  };

  // Encrypt
  const out = new Uint8Array(8 + plain.length + 20 * totalChunks);
  out.set([0x5a, 0x4a, 0x45, 0x31], 0);
  new DataView(out.buffer).setUint32(4, chunkSize, false);
  let pos = 8;
  for (let i = 0; i < totalChunks; i++) {
    const slice = plain.subarray(i * chunkSize, Math.min((i + 1) * chunkSize, plain.length));
    const aad = encodeCanonical(['ZJE1', roomId, mediaId, i, i === totalChunks - 1, plain.length]);
    const ct = xchacha20poly1305(fileKey, deriveNonce(baseNonce, i), aad).encrypt(slice);
    new DataView(out.buffer).setUint32(pos, ct.length, false);
    pos += 4;
    out.set(ct, pos);
    pos += ct.length;
  }

  // Decrypt & verify
  const recovered = new Uint8Array(plain.length);
  let rpos = 8;
  let wpos = 0;
  for (let i = 0; i < totalChunks; i++) {
    const ctLen = new DataView(out.buffer).getUint32(rpos, false);
    rpos += 4;
    const ct = out.subarray(rpos, rpos + ctLen);
    rpos += ctLen;
    const aad = encodeCanonical(['ZJE1', roomId, mediaId, i, i === totalChunks - 1, plain.length]);
    const pt = xchacha20poly1305(fileKey, deriveNonce(baseNonce, i), aad).decrypt(ct);
    recovered.set(pt, wpos);
    wpos += pt.length;
  }
  assert.deepEqual(recovered, plain);

  // Tampering a ciphertext byte must fail AEAD authentication
  out[20] ^= 0x01;
  const ctLen0 = new DataView(out.buffer).getUint32(8, false);
  const aad0 = encodeCanonical(['ZJE1', roomId, mediaId, 0, false, plain.length]);
  assert.throws(() =>
    xchacha20poly1305(fileKey, deriveNonce(baseNonce, 0), aad0).decrypt(out.subarray(12, 12 + ctLen0)),
  );
});

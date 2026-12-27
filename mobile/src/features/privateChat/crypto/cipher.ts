import { x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { DecryptedPayload, Envelope } from '../types';
import {
  bytesToUtf8,
  encodeCanonical,
  fromBase64Url,
  secureRandomBytes,
  toBase64Url,
  utf8ToBytes,
} from './encoding';

export type IdentityKeyPair = {
  sk: string; // Base64URL 32B
  pk: string; // Base64URL 32B
};

export function generateIdentityKeyPair(): IdentityKeyPair {
  const skBytes = secureRandomBytes(32);
  const pkBytes = x25519.getPublicKey(skBytes);
  return { sk: toBase64Url(skBytes), pk: toBase64Url(pkBytes) };
}

export function derivePublicKey(skBase64Url: string): string {
  const skBytes = fromBase64Url(skBase64Url);
  if (skBytes.length !== 32) throw new Error('无效的私钥长度');
  return toBase64Url(x25519.getPublicKey(skBytes));
}

function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) acc |= bytes[i];
  return acc === 0;
}

export function buildRoomContext(
  roomId: string,
  userAId: string,
  keyVersionA: number,
  pkA: string,
  userBId: string,
  keyVersionB: number,
  pkB: string,
): Uint8Array {
  return encodeCanonical(['room-v1', roomId, userAId, keyVersionA, pkA, userBId, keyVersionB, pkB]);
}

export function deriveRoomKey(
  mySkBase64Url: string,
  peerPkBase64Url: string,
  roomId: string,
  userAId: string,
  keyVersionA: number,
  pkA: string,
  userBId: string,
  keyVersionB: number,
  pkB: string,
): Uint8Array {
  const skBytes = fromBase64Url(mySkBase64Url);
  const peerPkBytes = fromBase64Url(peerPkBase64Url);
  if (skBytes.length !== 32 || peerPkBytes.length !== 32) {
    throw new Error('无效的密钥长度');
  }
  const shared = x25519.getSharedSecret(skBytes, peerPkBytes);
  if (isAllZero(shared)) {
    throw new Error('无效的密钥协商结果');
  }
  const ctx = buildRoomContext(roomId, userAId, keyVersionA, pkA, userBId, keyVersionB, pkB);
  return hkdf(sha256, shared, utf8ToBytes(roomId), ctx, 32);
}

/**
 * Safety number per spec 3.4:
 * SHA-256(ctx) interpreted as big-endian unsigned integer, last 48 decimal digits,
 * left-padded with zeros, formatted as 12 groups of 4 digits.
 */
export function computeSafetyNumber(
  roomId: string,
  userAId: string,
  keyVersionA: number,
  pkA: string,
  userBId: string,
  keyVersionB: number,
  pkB: string,
): string {
  const ctx = buildRoomContext(roomId, userAId, keyVersionA, pkA, userBId, keyVersionB, pkB);
  const digest = sha256(ctx);
  let num = 0n;
  for (let i = 0; i < digest.length; i++) {
    num = (num << 8n) | BigInt(digest[i]);
  }
  const mod = 10n ** 48n;
  const digits = (num % mod).toString(10).padStart(48, '0');
  const groups: string[] = [];
  for (let i = 0; i < 48; i += 4) {
    groups.push(digits.slice(i, i + 4));
  }
  return groups.join(' ');
}

export type MessageCryptoMeta = {
  roomId: string;
  senderId: string;
  messageId: string;
  keyVersionA: number;
  keyVersionB: number;
  mediaId: string | null;
};

export function encryptMessageEnvelope(
  roomKey: Uint8Array,
  meta: MessageCryptoMeta,
  payload: DecryptedPayload,
): Envelope {
  const msgSaltBytes = secureRandomBytes(32);
  const nonceBytes = secureRandomBytes(24);
  const msgKey = hkdf(sha256, roomKey, msgSaltBytes, encodeCanonical(['message-v1', meta.messageId]), 32);
  const aad = encodeCanonical([
    1,
    meta.roomId,
    meta.senderId,
    meta.messageId,
    meta.keyVersionA,
    meta.keyVersionB,
    meta.mediaId,
  ]);
  const cipher = xchacha20poly1305(msgKey, nonceBytes, aad);
  const ctBytes = cipher.encrypt(utf8ToBytes(JSON.stringify(payload)));
  return {
    v: 1,
    msgSalt: toBase64Url(msgSaltBytes),
    nonce: toBase64Url(nonceBytes),
    ct: toBase64Url(ctBytes),
  };
}

export function decryptMessageEnvelope(
  roomKey: Uint8Array,
  meta: MessageCryptoMeta,
  envelope: Envelope,
): DecryptedPayload {
  if (envelope.v !== 1) {
    throw new Error(`不支持的协议版本 v${String(envelope.v)}`);
  }
  const msgSaltBytes = fromBase64Url(envelope.msgSalt);
  const nonceBytes = fromBase64Url(envelope.nonce);
  const ctBytes = fromBase64Url(envelope.ct);
  if (msgSaltBytes.length !== 32 || nonceBytes.length !== 24) {
    throw new Error('无效的信封参数长度');
  }
  const msgKey = hkdf(sha256, roomKey, msgSaltBytes, encodeCanonical(['message-v1', meta.messageId]), 32);
  const aad = encodeCanonical([
    envelope.v,
    meta.roomId,
    meta.senderId,
    meta.messageId,
    meta.keyVersionA,
    meta.keyVersionB,
    meta.mediaId,
  ]);
  const cipher = xchacha20poly1305(msgKey, nonceBytes, aad);
  const ptBytes = cipher.decrypt(ctBytes);
  const parsed = JSON.parse(bytesToUtf8(ptBytes)) as DecryptedPayload;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('无效的消息载荷');
  }
  if (parsed.kind === 'text') {
    if (typeof parsed.text !== 'string') throw new Error('无效的文本消息');
    return parsed;
  }
  if (parsed.kind === 'image' || parsed.kind === 'audio' || parsed.kind === 'video') {
    if (
      typeof parsed.mediaId !== 'string' ||
      typeof parsed.fileKey !== 'string' ||
      typeof parsed.baseNonce !== 'string' ||
      typeof parsed.mimeType !== 'string' ||
      typeof parsed.size !== 'number' ||
      typeof parsed.sha256 !== 'string'
    ) {
      throw new Error('无效的媒体消息载荷');
    }
    if (meta.mediaId && parsed.mediaId !== meta.mediaId) {
      throw new Error('媒体 ID 内外不一致');
    }
    return parsed;
  }
  throw new Error('不支持的消息类型');
}

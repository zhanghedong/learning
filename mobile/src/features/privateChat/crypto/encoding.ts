import * as ExpoCrypto from 'expo-crypto';

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += B64_CHARS[b2 & 63];
  }
  return out;
}

/** Converts unpadded Base64URL to standard padded Base64 for data: URIs on iOS/Android. */
export function base64UrlToStandardBase64(b64Url: string): string {
  const std = b64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (std.length % 4)) % 4;
  return pad ? std + '='.repeat(pad) : std;
}

export function fromBase64Url(str: string): Uint8Array {
  if (!str || /[^A-Za-z0-9\-_]/.test(str)) {
    throw new Error('无效的 Base64URL 编码');
  }
  const rem = str.length % 4;
  if (rem === 1) throw new Error('无效的 Base64URL 长度');
  const outLen = Math.floor((str.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let j = 0;
  for (let i = 0; i < str.length; i += 4) {
    const c0 = B64_LOOKUP[str.charCodeAt(i)];
    const c1 = B64_LOOKUP[str.charCodeAt(i + 1)];
    const c2 = i + 2 < str.length ? B64_LOOKUP[str.charCodeAt(i + 2)] : 0;
    const c3 = i + 3 < str.length ? B64_LOOKUP[str.charCodeAt(i + 3)] : 0;
    if (c0 === 255 || c1 === 255 || c2 === 255 || c3 === 255) {
      throw new Error('无效的 Base64URL 字符');
    }
    out[j++] = (c0 << 2) | (c1 >> 4);
    if (i + 2 < str.length) out[j++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (i + 3 < str.length) out[j++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function utf8ToBytes(s: string): Uint8Array {
  return textEncoder.encode(s);
}

export function bytesToUtf8(b: Uint8Array): string {
  return textDecoder.decode(b);
}

/**
 * Canonical AAD/info encoding per spec 3.4:
 * Compact JSON array UTF-8 bytes with decimal integers, JSON booleans, and null.
 */
export function encodeCanonical(items: ReadonlyArray<string | number | boolean | null>): Uint8Array {
  return utf8ToBytes(JSON.stringify(items));
}

export function secureRandomBytes(length: number): Uint8Array {
  if (typeof ExpoCrypto.getRandomBytes === 'function') {
    return ExpoCrypto.getRandomBytes(length);
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const out = new Uint8Array(length);
    globalThis.crypto.getRandomValues(out);
    return out;
  }
  throw new Error('当前设备安全随机源不可用');
}

export function generateUuidV4(): string {
  const b = secureRandomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

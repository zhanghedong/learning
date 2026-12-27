import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { encodeCanonical, fromBase64Url, secureRandomBytes, toBase64Url } from './encoding';

export const ZJE1_MAGIC = new Uint8Array([0x5a, 0x4a, 0x45, 0x31]); // "ZJE1"
export const ZJE1_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB
export const MAX_PLAIN_MEDIA_BYTES = 50 * 1024 * 1024; // 50 MiB

export function expectedCiphertextSize(plainSize: number, chunkSize = ZJE1_CHUNK_SIZE): number {
  if (plainSize <= 0) throw new Error('不允许加密空文件');
  const chunks = Math.ceil(plainSize / chunkSize);
  return 8 + plainSize + 20 * chunks;
}

export function deriveChunkNonce(baseNonce: Uint8Array, chunkIndex: number): Uint8Array {
  if (baseNonce.length !== 24) throw new Error('无效的 baseNonce 长度');
  const out = new Uint8Array(24);
  out.set(baseNonce);
  let idx = BigInt(chunkIndex);
  for (let b = 23; b >= 16; b--) {
    out[b] ^= Number(idx & 0xffn);
    idx >>= 8n;
  }
  return out;
}

function writeU32BE(buf: Uint8Array, offset: number, val: number) {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function readU32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>>
    0
  );
}

export type EncryptedChunkedResult = {
  ciphertext: Uint8Array;
  fileKey: string;
  baseNonce: string;
  sha256: string;
  size: number;
};

/**
 * Encrypts plaintext bytes into the ZJE1 chunked AEAD binary format (spec 6.1).
 */
export function encryptChunkedBytes(
  plainBytes: Uint8Array,
  roomId: string,
  mediaId: string,
  chunkSize = ZJE1_CHUNK_SIZE,
): EncryptedChunkedResult {
  const size = plainBytes.length;
  if (size <= 0) throw new Error('文件为空');
  if (size > MAX_PLAIN_MEDIA_BYTES) throw new Error('文件超过 50 MiB 上限');

  const fileKeyBytes = secureRandomBytes(32);
  const baseNonceBytes = secureRandomBytes(24);
  const digest = sha256(plainBytes);

  const totalChunks = Math.ceil(size / chunkSize);
  const out = new Uint8Array(expectedCiphertextSize(size, chunkSize));
  out.set(ZJE1_MAGIC, 0);
  writeU32BE(out, 4, chunkSize);

  let writePos = 8;
  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(start + chunkSize, size);
    const slice = plainBytes.subarray(start, end);
    const isFinal = i === totalChunks - 1;
    const nonce = deriveChunkNonce(baseNonceBytes, i);
    const aad = encodeCanonical(['ZJE1', roomId, mediaId, i, isFinal, size]);
    const ct = xchacha20poly1305(fileKeyBytes, nonce, aad).encrypt(slice);
    writeU32BE(out, writePos, ct.length);
    writePos += 4;
    out.set(ct, writePos);
    writePos += ct.length;
  }

  return {
    ciphertext: out,
    fileKey: toBase64Url(fileKeyBytes),
    baseNonce: toBase64Url(baseNonceBytes),
    sha256: toBase64Url(digest),
    size,
  };
}

/**
 * Decrypts and fully authenticates ZJE1 chunked AEAD bytes (header, chunk bounds, AEAD, EOF, size, sha256).
 */
export function decryptChunkedBytes(
  ciphertext: Uint8Array,
  roomId: string,
  mediaId: string,
  fileKeyBase64Url: string,
  baseNonceBase64Url: string,
  expectedSize: number,
  expectedSha256Base64Url: string,
): Uint8Array {
  if (ciphertext.length < 12) throw new Error('加密文件头损坏');
  for (let i = 0; i < 4; i++) {
    if (ciphertext[i] !== ZJE1_MAGIC[i]) throw new Error('不支持的加密文件格式');
  }
  const chunkSize = readU32BE(ciphertext, 4);
  if (chunkSize <= 0 || chunkSize > 16 * 1024 * 1024) {
    throw new Error('无效的分块大小');
  }
  if (expectedSize <= 0 || expectedSize > MAX_PLAIN_MEDIA_BYTES) {
    throw new Error('无效的文件大小');
  }

  const fileKeyBytes = fromBase64Url(fileKeyBase64Url);
  const baseNonceBytes = fromBase64Url(baseNonceBase64Url);
  const totalChunks = Math.ceil(expectedSize / chunkSize);

  const plainOut = new Uint8Array(expectedSize);
  let readPos = 8;
  let writePos = 0;

  for (let i = 0; i < totalChunks; i++) {
    if (readPos + 4 > ciphertext.length) throw new Error('加密文件截断');
    const ctLen = readU32BE(ciphertext, readPos);
    readPos += 4;
    if (ctLen < 16 || readPos + ctLen > ciphertext.length) {
      throw new Error('加密分块长度异常');
    }
    const ctSlice = ciphertext.subarray(readPos, readPos + ctLen);
    readPos += ctLen;

    const isFinal = i === totalChunks - 1;
    const nonce = deriveChunkNonce(baseNonceBytes, i);
    const aad = encodeCanonical(['ZJE1', roomId, mediaId, i, isFinal, expectedSize]);
    const ptSlice = xchacha20poly1305(fileKeyBytes, nonce, aad).decrypt(ctSlice);
    if (writePos + ptSlice.length > expectedSize) {
      throw new Error('解密后文件大小超限');
    }
    plainOut.set(ptSlice, writePos);
    writePos += ptSlice.length;
  }

  if (readPos !== ciphertext.length || writePos !== expectedSize) {
    throw new Error('加密文件完整性校验失败');
  }

  const actualSha = toBase64Url(sha256(plainOut));
  if (actualSha !== expectedSha256Base64Url) {
    throw new Error('文件 SHA-256 校验失败');
  }
  return plainOut;
}

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { VaultPayload, VaultPlaintext } from '../types';
import { derivePublicKey } from './cipher';
import {
  bytesToUtf8,
  encodeCanonical,
  fromBase64Url,
  secureRandomBytes,
  toBase64Url,
  utf8ToBytes,
} from './encoding';

export const VAULT_KDF_ALG = 'pbkdf2-sha256' as const;
export const VAULT_KDF_ITER = 600_000;

const WEAK_PASSWORDS = new Set([
  '123456789012345',
  '000000000000000',
  '111111111111111',
  'password1234567',
  'qwertyuiopasdfg',
]);

export function normalizePassphrase(raw: string): string {
  return raw.normalize('NFC');
}

export function validatePassphrase(raw: string): string | null {
  const normalized = normalizePassphrase(raw);
  const chars = [...normalized];
  if (chars.length < 15) {
    return '恢复口令至少需要 15 个字符，建议使用随机生成口令。';
  }
  if (new Set(chars).size < 5) {
    return '恢复口令过于简单，请增加字符种类。';
  }
  if (WEAK_PASSWORDS.has(normalized.toLowerCase())) {
    return '不能使用常见弱口令，请更换更强的恢复口令。';
  }
  return null;
}

const PASSPHRASE_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Generates a 20-character high-entropy recovery passphrase grouped as xxxx-xxxx-xxxx-xxxx-xxxx. */
export function generateRecoveryPassphrase(): string {
  const bytes = secureRandomBytes(20);
  const chars: string[] = [];
  for (let i = 0; i < 20; i++) {
    chars.push(PASSPHRASE_ALPHABET[bytes[i] % PASSPHRASE_ALPHABET.length]);
  }
  return [
    chars.slice(0, 4).join(''),
    chars.slice(4, 8).join(''),
    chars.slice(8, 12).join(''),
    chars.slice(12, 16).join(''),
    chars.slice(16, 20).join(''),
  ].join('-');
}

export type Pbkdf2Provider = (
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLen: number,
) => Promise<Uint8Array>;

let customPbkdf2: Pbkdf2Provider | null = null;

/** Allows plugging in a native PBKDF2 bridge (CommonCrypto / SecretKeyFactory) without changing callers. */
export function registerNativePbkdf2(provider: Pbkdf2Provider | null) {
  customPbkdf2 = provider;
}

async function deriveVaultKey(passphrase: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const pwBytes = utf8ToBytes(normalizePassphrase(passphrase));
  if (customPbkdf2) {
    return customPbkdf2(pwBytes, salt, iter, 32);
  }
  return pbkdf2Async(sha256, pwBytes, salt, { c: iter, dkLen: 32, asyncTick: 10 });
}

export async function encryptVault(
  plaintext: VaultPlaintext,
  publicKey: string,
  passphrase: string,
): Promise<VaultPayload> {
  const saltBytes = secureRandomBytes(16);
  const nonceBytes = secureRandomBytes(24);
  const wrappingKey = await deriveVaultKey(passphrase, saltBytes, VAULT_KDF_ITER);
  const aad = encodeCanonical([
    'vault-v1',
    plaintext.userId,
    plaintext.keyVersion,
    plaintext.vaultRevision,
    publicKey,
  ]);
  const cipher = xchacha20poly1305(wrappingKey, nonceBytes, aad);
  const ctBytes = cipher.encrypt(utf8ToBytes(JSON.stringify(plaintext)));
  return {
    keyVersion: plaintext.keyVersion,
    vaultRevision: plaintext.vaultRevision,
    publicKey,
    kdfSalt: toBase64Url(saltBytes),
    kdfParams: { alg: VAULT_KDF_ALG, iter: VAULT_KDF_ITER },
    vaultNonce: toBase64Url(nonceBytes),
    encryptedPrivateKey: toBase64Url(ctBytes),
  };
}

export async function decryptVault(
  vault: VaultPayload,
  expectedUserId: string,
  passphrase: string,
): Promise<VaultPlaintext> {
  if (vault.kdfParams?.alg !== VAULT_KDF_ALG || vault.kdfParams?.iter !== VAULT_KDF_ITER) {
    throw new Error('不支持的保险箱加密参数');
  }
  const saltBytes = fromBase64Url(vault.kdfSalt);
  const nonceBytes = fromBase64Url(vault.vaultNonce);
  const ctBytes = fromBase64Url(vault.encryptedPrivateKey);
  if (saltBytes.length !== 16 || nonceBytes.length !== 24) {
    throw new Error('保险箱参数损坏');
  }
  const wrappingKey = await deriveVaultKey(passphrase, saltBytes, vault.kdfParams.iter);
  const aad = encodeCanonical([
    'vault-v1',
    expectedUserId,
    vault.keyVersion,
    vault.vaultRevision,
    vault.publicKey,
  ]);
  let ptBytes: Uint8Array;
  try {
    const cipher = xchacha20poly1305(wrappingKey, nonceBytes, aad);
    ptBytes = cipher.decrypt(ctBytes);
  } catch {
    throw new Error('恢复口令不正确，请重试');
  }
  const parsed = JSON.parse(bytesToUtf8(ptBytes)) as VaultPlaintext;
  if (
    parsed.userId !== expectedUserId ||
    parsed.keyVersion !== vault.keyVersion ||
    parsed.vaultRevision !== vault.vaultRevision ||
    typeof parsed.sk !== 'string' ||
    !Array.isArray(parsed.archivedKeys)
  ) {
    throw new Error('保险箱内容校验失败');
  }
  if (derivePublicKey(parsed.sk) !== vault.publicKey) {
    throw new Error('私钥与云端公钥不匹配');
  }
  return parsed;
}

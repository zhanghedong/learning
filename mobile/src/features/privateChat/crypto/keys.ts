import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { sha256 } from '@noble/hashes/sha2.js';
import type { ArchivedKey } from '../types';
import { secureRandomBytes, toBase64Url, utf8ToBytes } from './encoding';

const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export type LocalIdentityRecord = {
  installId: string;
  scopeHash: string;
  userId: string;
  deviceId: string;
  keyVersion: number;
  vaultRevision: number;
  publicKey: string;
  sk: string;
  archivedKeys: ArchivedKey[];
};

export type VerifiedPeerRecord = {
  roomId: string;
  userAId: string;
  keyVersionA: number;
  pkA: string;
  userBId: string;
  keyVersionB: number;
  pkB: string;
  verifiedAt: number;
};

export function hashScope(scope: string): string {
  return toBase64Url(sha256(utf8ToBytes(scope))).slice(0, 24);
}

function identityStoreKey(scopeHash: string): string {
  return `pc.id.v1.${scopeHash}`;
}

function stagedStoreKey(scopeHash: string): string {
  return `pc.staged.v1.${scopeHash}`;
}

function verifiedStoreKey(scopeHash: string): string {
  return `pc.verify.v1.${scopeHash}`;
}

/**
 * Installation ID stored in a non-backed-up sandbox directory (Paths.cache)
 * so iOS uninstall/reinstall invalidates any surviving Keychain entries.
 */
export async function getOrCreateInstallId(): Promise<string> {
  const file = new File(Paths.cache, 'private-chat-install.id');
  try {
    if (file.exists) {
      const existing = (await file.text()).trim();
      if (existing.length >= 16) return existing;
    }
  } catch {
    // Recreate if unreadable
  }
  const fresh = toBase64Url(secureRandomBytes(16));
  file.write(fresh);
  return fresh;
}

export async function loadLocalIdentity(scope: string): Promise<LocalIdentityRecord | null> {
  const scopeHash = hashScope(scope);
  const installId = await getOrCreateInstallId();
  const raw = await SecureStore.getItemAsync(identityStoreKey(scopeHash), SECURE_OPTIONS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as LocalIdentityRecord;
    if (parsed.installId !== installId || parsed.scopeHash !== scopeHash) {
      // Stale Keychain item from a previous install — wipe immediately.
      await SecureStore.deleteItemAsync(identityStoreKey(scopeHash), SECURE_OPTIONS);
      return null;
    }
    return parsed;
  } catch {
    await SecureStore.deleteItemAsync(identityStoreKey(scopeHash), SECURE_OPTIONS);
    return null;
  }
}

export async function saveLocalIdentity(
  scope: string,
  record: Omit<LocalIdentityRecord, 'installId' | 'scopeHash'>,
): Promise<LocalIdentityRecord> {
  const scopeHash = hashScope(scope);
  const installId = await getOrCreateInstallId();
  const full: LocalIdentityRecord = { ...record, installId, scopeHash };
  await SecureStore.setItemAsync(identityStoreKey(scopeHash), JSON.stringify(full), SECURE_OPTIONS);
  return full;
}

export async function saveStagedIdentity(
  scope: string,
  record: Omit<LocalIdentityRecord, 'installId' | 'scopeHash'>,
): Promise<void> {
  const scopeHash = hashScope(scope);
  const installId = await getOrCreateInstallId();
  const full: LocalIdentityRecord = { ...record, installId, scopeHash };
  await SecureStore.setItemAsync(stagedStoreKey(scopeHash), JSON.stringify(full), SECURE_OPTIONS);
}

export async function loadStagedIdentity(scope: string): Promise<LocalIdentityRecord | null> {
  const scopeHash = hashScope(scope);
  const installId = await getOrCreateInstallId();
  const raw = await SecureStore.getItemAsync(stagedStoreKey(scopeHash), SECURE_OPTIONS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as LocalIdentityRecord;
    if (parsed.installId !== installId || parsed.scopeHash !== scopeHash) {
      await clearStagedIdentity(scope);
      return null;
    }
    return parsed;
  } catch {
    await clearStagedIdentity(scope);
    return null;
  }
}

export async function clearStagedIdentity(scope: string): Promise<void> {
  const scopeHash = hashScope(scope);
  await SecureStore.deleteItemAsync(stagedStoreKey(scopeHash), SECURE_OPTIONS).catch(() => {});
}

export async function loadVerifiedMap(scope: string): Promise<Record<string, VerifiedPeerRecord>> {
  const scopeHash = hashScope(scope);
  const raw = await SecureStore.getItemAsync(verifiedStoreKey(scopeHash), SECURE_OPTIONS);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, VerifiedPeerRecord>;
  } catch {
    return {};
  }
}

export async function isPeerVerified(
  scope: string,
  roomId: string,
  userAId: string,
  keyVersionA: number,
  pkA: string,
  userBId: string,
  keyVersionB: number,
  pkB: string,
): Promise<boolean> {
  const map = await loadVerifiedMap(scope);
  const rec = map[roomId];
  if (!rec) return false;
  return (
    rec.roomId === roomId &&
    rec.userAId === userAId &&
    rec.keyVersionA === keyVersionA &&
    rec.pkA === pkA &&
    rec.userBId === userBId &&
    rec.keyVersionB === keyVersionB &&
    rec.pkB === pkB
  );
}

export async function markPeerVerified(scope: string, rec: VerifiedPeerRecord): Promise<void> {
  const scopeHash = hashScope(scope);
  const map = await loadVerifiedMap(scope);
  map[rec.roomId] = rec;
  await SecureStore.setItemAsync(verifiedStoreKey(scopeHash), JSON.stringify(map), SECURE_OPTIONS);
}

export async function clearLocalPrivateChatCredentials(scope: string): Promise<void> {
  const scopeHash = hashScope(scope);
  await Promise.all([
    SecureStore.deleteItemAsync(identityStoreKey(scopeHash), SECURE_OPTIONS).catch(() => {}),
    SecureStore.deleteItemAsync(stagedStoreKey(scopeHash), SECURE_OPTIONS).catch(() => {}),
    SecureStore.deleteItemAsync(verifiedStoreKey(scopeHash), SECURE_OPTIONS).catch(() => {}),
  ]);
}

import { Directory, File, Paths } from 'expo-file-system';
import * as SQLite from 'expo-sqlite';
import type { EventItem, PublicKeyInfo, StoredMessageRow } from '../types';
import { hashScope } from '../crypto/keys';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pc_messages (
  message_id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  key_version_a INTEGER NOT NULL,
  key_version_b INTEGER NOT NULL,
  media_id TEXT,
  envelope_json TEXT,
  seq TEXT,
  created_at INTEGER NOT NULL,
  recalled_at INTEGER,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pc_msg_room_seq ON pc_messages(room_id, CAST(seq AS INTEGER) DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS pc_sync_state (
  room_id TEXT PRIMARY KEY NOT NULL,
  last_applied_seq TEXT NOT NULL DEFAULT '0',
  peer_read_seq TEXT NOT NULL DEFAULT '0'
);

CREATE TABLE IF NOT EXISTS pc_key_history (
  user_id TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  public_key TEXT NOT NULL,
  PRIMARY KEY (user_id, key_version)
);
`;

const openDbs = new Map<string, Promise<SQLite.SQLiteDatabase>>();

function dbDir(): Directory {
  // Stored in Paths.cache (excluded from iOS iCloud backup & Android Auto Backup).
  return new Directory(Paths.cache, 'private-chat-db');
}

function dbFileName(scopeHash: string): string {
  return `pc_${scopeHash}.db`;
}

async function ensureDbDir(): Promise<string> {
  const dir = dbDir();
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir.uri;
}

export async function openPrivateChatDb(scope: string): Promise<SQLite.SQLiteDatabase> {
  const scopeHash = hashScope(scope);
  const existing = openDbs.get(scopeHash);
  if (existing) return existing;

  const opening = (async () => {
    const dir = await ensureDbDir();
    const db = await SQLite.openDatabaseAsync(dbFileName(scopeHash), undefined, dir);
    await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    await db.execAsync(SCHEMA);
    const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(pc_sync_state)`);
    if (!cols.some((c) => c.name === 'peer_read_seq')) {
      await db.execAsync(`ALTER TABLE pc_sync_state ADD COLUMN peer_read_seq TEXT NOT NULL DEFAULT '0'`);
    }
    return db;
  })().catch((err) => {
    openDbs.delete(scopeHash);
    throw err;
  });

  openDbs.set(scopeHash, opening);
  return opening;
}

export async function closeAndDeletePrivateChatDb(scope: string): Promise<void> {
  const scopeHash = hashScope(scope);
  const existing = openDbs.get(scopeHash);
  openDbs.delete(scopeHash);
  if (existing) {
    try {
      const db = await existing;
      await db.closeAsync();
    } catch {
      // Ignore close errors
    }
  }
  const dir = dbDir();
  const name = dbFileName(scopeHash);
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      const f = new File(dir, `${name}${suffix}`);
      if (f.exists) f.delete();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function getLastAppliedSeq(scope: string, roomId: string): Promise<string> {
  const db = await openPrivateChatDb(scope);
  const row = await db.getFirstAsync<{ last_applied_seq: string }>(
    `SELECT last_applied_seq FROM pc_sync_state WHERE room_id = ?`,
    roomId,
  );
  return row?.last_applied_seq ?? '0';
}

export async function getPeerReadSeq(scope: string, roomId: string): Promise<string> {
  const db = await openPrivateChatDb(scope);
  const row = await db.getFirstAsync<{ peer_read_seq: string }>(
    `SELECT peer_read_seq FROM pc_sync_state WHERE room_id = ?`,
    roomId,
  );
  return row?.peer_read_seq ?? '0';
}

export async function updatePeerReadSeq(scope: string, roomId: string, peerReadSeq: string): Promise<void> {
  const db = await openPrivateChatDb(scope);
  await db.runAsync(
    `INSERT INTO pc_sync_state(room_id, last_applied_seq, peer_read_seq) VALUES(?, '0', ?)
     ON CONFLICT(room_id) DO UPDATE SET peer_read_seq = CASE
       WHEN CAST(excluded.peer_read_seq AS INTEGER) > CAST(pc_sync_state.peer_read_seq AS INTEGER)
       THEN excluded.peer_read_seq
       ELSE pc_sync_state.peer_read_seq
     END`,
    roomId,
    peerReadSeq,
  );
}

export async function loadCachedPublicKeys(scope: string): Promise<Map<string, string>> {
  const db = await openPrivateChatDb(scope);
  const rows = await db.getAllAsync<{ user_id: string; key_version: number; public_key: string }>(
    `SELECT user_id, key_version, public_key FROM pc_key_history`,
  );
  const map = new Map<string, string>();
  for (const r of rows) {
    map.set(`${r.user_id}:${r.key_version}`, r.public_key);
  }
  return map;
}

export async function upsertPublicKeys(scope: string, keys: PublicKeyInfo[]): Promise<void> {
  if (!keys.length) return;
  const db = await openPrivateChatDb(scope);
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const k of keys) {
      const existing = await tx.getFirstAsync<{ public_key: string }>(
        `SELECT public_key FROM pc_key_history WHERE user_id = ? AND key_version = ?`,
        k.userId,
        k.keyVersion,
      );
      if (existing && existing.public_key !== k.publicKey) {
        throw new Error(`历史公钥不一致：${k.userId} v${k.keyVersion}`);
      }
      if (!existing) {
        await tx.runAsync(
          `INSERT INTO pc_key_history(user_id, key_version, public_key) VALUES(?, ?, ?)`,
          k.userId,
          k.keyVersion,
          k.publicKey,
        );
      }
    }
  });
}

/**
 * Transactionally merges one event page (public keys + messages + recalls + cursor).
 * Only a committed page advances last_applied_seq.
 */
export async function applyEventPage(
  scope: string,
  roomId: string,
  events: EventItem[],
  publicKeys: PublicKeyInfo[],
  nextAfterSeq: string,
): Promise<{ identityChanged: boolean }> {
  const db = await openPrivateChatDb(scope);
  let identityChanged = false;

  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const k of publicKeys) {
      const existing = await tx.getFirstAsync<{ public_key: string }>(
        `SELECT public_key FROM pc_key_history WHERE user_id = ? AND key_version = ?`,
        k.userId,
        k.keyVersion,
      );
      if (existing && existing.public_key !== k.publicKey) {
        throw new Error(`历史公钥不一致：${k.userId} v${k.keyVersion}`);
      }
      if (!existing) {
        await tx.runAsync(
          `INSERT INTO pc_key_history(user_id, key_version, public_key) VALUES(?, ?, ?)`,
          k.userId,
          k.keyVersion,
          k.publicKey,
        );
      }
    }

    for (const ev of events) {
      if (ev.kind === 'identity_changed') {
        identityChanged = true;
        continue;
      }
      if (ev.kind === 'recalled' && ev.messageId) {
        await tx.runAsync(
          `UPDATE pc_messages SET envelope_json = NULL, recalled_at = COALESCE(recalled_at, ?), status = 'recalled' WHERE room_id = ? AND message_id = ?`,
          ev.createdAt,
          roomId,
          ev.messageId,
        );
        continue;
      }
      if (ev.kind === 'message' && ev.message) {
        const m = ev.message;
        const isRecalled = m.recalledAt !== null;
        const envJson = isRecalled || !m.envelope ? null : JSON.stringify(m.envelope);
        const status = isRecalled ? 'recalled' : 'sent';
        const existing = await tx.getFirstAsync<{ recalled_at: number | null }>(
          `SELECT recalled_at FROM pc_messages WHERE message_id = ?`,
          m.messageId,
        );
        if (existing) {
          // Never resurrect an already recalled message.
          if (existing.recalled_at !== null || isRecalled) {
            await tx.runAsync(
              `UPDATE pc_messages SET envelope_json = NULL, recalled_at = COALESCE(recalled_at, ?), seq = COALESCE(seq, ?), status = 'recalled' WHERE message_id = ?`,
              m.recalledAt ?? ev.createdAt,
              ev.seq,
              m.messageId,
            );
          } else {
            await tx.runAsync(
              `UPDATE pc_messages SET envelope_json = ?, seq = ?, created_at = ?, status = 'sent' WHERE message_id = ?`,
              envJson,
              ev.seq,
              m.createdAt,
              m.messageId,
            );
          }
        } else {
          await tx.runAsync(
            `INSERT INTO pc_messages(message_id, room_id, sender_id, key_version_a, key_version_b, media_id, envelope_json, seq, created_at, recalled_at, status)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            m.messageId,
            roomId,
            m.senderId,
            m.keyVersionA,
            m.keyVersionB,
            m.mediaId,
            envJson,
            ev.seq,
            m.createdAt,
            m.recalledAt,
            status,
          );
        }
      }
    }

    await tx.runAsync(
      `INSERT INTO pc_sync_state(room_id, last_applied_seq) VALUES(?, ?)
       ON CONFLICT(room_id) DO UPDATE SET last_applied_seq = excluded.last_applied_seq`,
      roomId,
      nextAfterSeq,
    );
  });

  return { identityChanged };
}

export async function saveLocalPendingMessage(scope: string, row: StoredMessageRow): Promise<void> {
  const db = await openPrivateChatDb(scope);
  await db.runAsync(
    `INSERT OR REPLACE INTO pc_messages(message_id, room_id, sender_id, key_version_a, key_version_b, media_id, envelope_json, seq, created_at, recalled_at, status)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.messageId,
    row.roomId,
    row.senderId,
    row.keyVersionA,
    row.keyVersionB,
    row.mediaId,
    row.envelopeJson,
    row.seq,
    row.createdAt,
    row.recalledAt,
    row.status,
  );
}

export async function updateLocalMessageStatus(
  scope: string,
  messageId: string,
  status: StoredMessageRow['status'],
  seq?: string | null,
  recalledAt?: number | null,
): Promise<void> {
  const db = await openPrivateChatDb(scope);
  if (status === 'recalled') {
    await db.runAsync(
      `UPDATE pc_messages SET status = 'recalled', envelope_json = NULL, recalled_at = COALESCE(recalled_at, ?) WHERE message_id = ?`,
      recalledAt ?? Math.floor(Date.now() / 1000),
      messageId,
    );
    return;
  }
  await db.runAsync(
    `UPDATE pc_messages SET status = ?, seq = COALESCE(?, seq) WHERE message_id = ? AND recalled_at IS NULL`,
    status,
    seq ?? null,
    messageId,
  );
}

export async function listRoomMessages(scope: string, roomId: string, limit = 100): Promise<StoredMessageRow[]> {
  const db = await openPrivateChatDb(scope);
  const rows = await db.getAllAsync<{
    message_id: string;
    room_id: string;
    sender_id: string;
    key_version_a: number;
    key_version_b: number;
    media_id: string | null;
    envelope_json: string | null;
    seq: string | null;
    created_at: number;
    recalled_at: number | null;
    status: StoredMessageRow['status'];
  }>(
    `SELECT * FROM pc_messages WHERE room_id = ?
     ORDER BY CASE WHEN seq IS NULL THEN 1 ELSE 0 END ASC, CAST(COALESCE(seq, '0') AS INTEGER) ASC, created_at ASC
     LIMIT ?`,
    roomId,
    limit,
  );
  return rows.map((r) => ({
    messageId: r.message_id,
    roomId: r.room_id,
    senderId: r.sender_id,
    keyVersionA: r.key_version_a,
    keyVersionB: r.key_version_b,
    mediaId: r.media_id,
    envelopeJson: r.envelope_json,
    seq: r.seq,
    createdAt: r.created_at,
    recalledAt: r.recalled_at,
    status: r.status,
  }));
}

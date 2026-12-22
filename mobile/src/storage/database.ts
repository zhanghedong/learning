import * as SQLite from 'expo-sqlite';
import { createLearningStore, LEARNING_CRAM_LOCAL_SCHEMA, LEARNING_PHASE2_LOCAL_SCHEMA, LEARNING_SCHEMA } from './learningDb';
import { createProgressStore, PROGRESS_SCHEMA } from './progressStore';

const PROBE_KEY = 'p0/device-check';
let opening: Promise<SQLite.SQLiteDatabase> | undefined;

export function getDatabase() {
  if (!opening) {
    opening = openDatabase().catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}

async function openDatabase() {
  const db = await SQLite.openDatabaseAsync('review.db');
  try {
    await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    if ((version?.user_version ?? 0) > 6) {
      throw new Error('本地数据来自较新版本，请升级应用后重试。');
    }
    if (!version?.user_version) {
      await db.withExclusiveTransactionAsync(async (tx) => {
        await tx.execAsync(`
          CREATE TABLE progress (
            deck_key TEXT PRIMARY KEY NOT NULL,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE backups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            deck_key TEXT NOT NULL,
            reason TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          PRAGMA user_version = 1;
        `);
      });
    }
    if ((version?.user_version ?? 0) < 2) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.execAsync(PROGRESS_SCHEMA);
        await tx.execAsync('PRAGMA user_version = 2;');
      });
    }
    if ((version?.user_version ?? 0) < 3) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.execAsync(LEARNING_SCHEMA);
        await tx.execAsync('PRAGMA user_version = 3;');
      });
    }
    if ((version?.user_version ?? 0) < 4) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.execAsync(LEARNING_PHASE2_LOCAL_SCHEMA);
        await tx.execAsync('PRAGMA user_version = 4;');
      });
    }
    if ((version?.user_version ?? 0) < 5) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.execAsync(`ALTER TABLE learning_review_outbox ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;`);
        await tx.execAsync('PRAGMA user_version = 5;');
      });
    }
    if ((version?.user_version ?? 0) < 6) {
      await db.withExclusiveTransactionAsync(async tx => {
        await tx.execAsync(LEARNING_CRAM_LOCAL_SCHEMA);
        await tx.execAsync('PRAGMA user_version = 6;');
      });
    }
    return db;
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

export async function readProbe(): Promise<number> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ payload_json: string }>(
    'SELECT payload_json FROM progress WHERE deck_key = ?', PROBE_KEY,
  );
  if (!row) return 0;
  const value = JSON.parse(row.payload_json).count;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('验证记录格式异常。');
  return value;
}

export async function incrementProbe(): Promise<number> {
  const db = await getDatabase();
  let saved = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const row = await tx.getFirstAsync<{ payload_json: string }>(
      'SELECT payload_json FROM progress WHERE deck_key = ?', PROBE_KEY,
    );
    const count = row ? JSON.parse(row.payload_json).count : 0;
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('验证记录格式异常。');
    saved = count + 1;
    await tx.runAsync(
      `INSERT INTO progress (deck_key, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(deck_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      PROBE_KEY, JSON.stringify({ count: saved }), new Date().toISOString(),
    );
    const check = await tx.getFirstAsync<{ payload_json: string }>(
      'SELECT payload_json FROM progress WHERE deck_key = ?', PROBE_KEY,
    );
    if (!check || JSON.parse(check.payload_json).count !== saved) throw new Error('写入后读取校验失败。');
  });
  return saved;
}

export const progressStore = createProgressStore(getDatabase);
export const learningStore = createLearningStore(getDatabase);

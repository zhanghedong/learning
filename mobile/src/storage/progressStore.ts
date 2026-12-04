import { emptyPlan, PLAN_KEY } from '../domain/plan.ts';
import { emptyRecitations, RECITATION_KEY } from '../domain/recitations.ts';
import { emptyProgress, type Progress } from '../domain/flashcards.ts';

export type Snapshot<P = Progress> = { deckKey: string; revision: number; schemaVersion: number; payload: P | null; updatedAt: string };
export type RecordState<P = Progress> = { scope: string; deckKey: string; payload: P; serverRevision: number; localRevision: number; syncedRevision: number; syncedAt: string; updatedAt: string; reason: string; conflict: Snapshot<P> | null };
export type Outbox<P = Progress> = { mutationId: string; baseRevision: number; payload: P; localRevision: number; reason: string };
type Param = string | number | null;
export interface SQLExecutor {
  runAsync(sql: string, ...params: Param[]): Promise<unknown>;
  getFirstAsync<T>(sql: string, ...params: Param[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: Param[]): Promise<T[]>;
  execAsync(sql: string): Promise<void>;
}
export interface ProgressDatabase extends SQLExecutor { withExclusiveTransactionAsync(fn: (tx: SQLExecutor) => Promise<void>): Promise<void> }
type Row = { scope: string; deck_key: string; payload_json: string; server_revision: number; local_revision: number; synced_revision: number; synced_at: string; updated_at: string; conflict_json: string | null; reason: string };
export const PROGRESS_SCHEMA = `
CREATE TABLE IF NOT EXISTS account_progress (
 scope TEXT NOT NULL, deck_key TEXT NOT NULL, payload_json TEXT NOT NULL,
 server_revision INTEGER NOT NULL DEFAULT 0, local_revision INTEGER NOT NULL DEFAULT 0,
 synced_revision INTEGER NOT NULL DEFAULT 0, synced_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
 conflict_json TEXT, reason TEXT NOT NULL DEFAULT 'update', PRIMARY KEY(scope,deck_key)
);
CREATE TABLE IF NOT EXISTS sync_outbox (
 scope TEXT NOT NULL, deck_key TEXT NOT NULL, mutation_id TEXT NOT NULL,
 base_revision INTEGER NOT NULL, payload_json TEXT NOT NULL, local_revision INTEGER NOT NULL, reason TEXT NOT NULL,
 PRIMARY KEY(scope,deck_key)
);
CREATE TABLE IF NOT EXISTS account_backups (
 id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, deck_key TEXT NOT NULL,
 reason TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS import_sources (
 id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, deck_key TEXT NOT NULL,
 source_text TEXT NOT NULL, created_at TEXT NOT NULL
);`;
export const GUEST_SCOPE = 'guest';
export function accountScope(base: string, userId: string) { return JSON.stringify([base.replace(/\/$/, ''), userId]); }
function fromRow<P = Progress>(row: Row): RecordState<P> { return { scope: row.scope, deckKey: row.deck_key, payload: JSON.parse(row.payload_json), serverRevision: row.server_revision,
  localRevision: row.local_revision, syncedRevision: row.synced_revision, syncedAt: row.synced_at, updatedAt: row.updated_at, reason: row.reason, conflict: row.conflict_json ? JSON.parse(row.conflict_json) : null }; }
function emptyForKey(key: string) { return key === PLAN_KEY ? emptyPlan() : key === RECITATION_KEY ? emptyRecitations() : emptyProgress(); }
export function createProgressStore(open: () => Promise<ProgressDatabase>) {
  let tail: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(scope: string, local: boolean) => void>();
  async function serialized<T>(fn: (db: ProgressDatabase) => Promise<T>): Promise<T> {
    const promise = tail.catch(() => {}).then(async () => fn(await open())); tail = promise; return promise;
  }
  async function ensure(tx: SQLExecutor, scope: string, key: string) { await tx.runAsync('INSERT OR IGNORE INTO account_progress(scope,deck_key,payload_json,updated_at) VALUES(?,?,?,?)', scope, key, JSON.stringify(emptyForKey(key)), new Date().toISOString()); }
  async function row(tx: SQLExecutor, scope: string, key: string) { const value = await tx.getFirstAsync<Row>('SELECT * FROM account_progress WHERE scope=? AND deck_key=?', scope, key); if (!value) throw new Error('找不到本地进度。'); return value; }
  function emit(scope: string, local: boolean) { for (const listener of listeners) listener(scope, local); }
  async function backup(tx: SQLExecutor, scope: string, key: string, reason: string, payload: string) {
    await tx.runAsync('INSERT INTO account_backups(scope,deck_key,reason,payload_json,created_at) VALUES(?,?,?,?,?)', scope, key, reason, payload, new Date().toISOString());
    await tx.runAsync('DELETE FROM account_backups WHERE scope=? AND deck_key=? AND id NOT IN (SELECT id FROM account_backups WHERE scope=? AND deck_key=? ORDER BY id DESC LIMIT 10)', scope, key, scope, key);
  }
  return {
    subscribe(listener: (scope: string, local: boolean) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async read<P = Progress>(scope: string, key: string): Promise<RecordState<P>> { return serialized(async db => { await ensure(db, scope, key); return fromRow<P>(await row(db, scope, key)); }); },
    async edit<P = Progress>(scope: string, key: string, change: (state: P) => P, reason = 'update', source?: string): Promise<RecordState<P>> {
      const value = await serialized(async db => {
        let result!: RecordState<P>;
        await db.withExclusiveTransactionAsync(async tx => {
          await ensure(tx, scope, key); const before = await row(tx, scope, key);
          const payload = change(JSON.parse(before.payload_json)); const encoded = JSON.stringify(payload);
          if (reason !== 'update') await backup(tx, scope, key, reason, before.payload_json);
          if (source !== undefined) await tx.runAsync('INSERT INTO import_sources(scope,deck_key,source_text,created_at) VALUES(?,?,?,?)', scope, key, source, new Date().toISOString());
          await tx.runAsync('UPDATE account_progress SET payload_json=?,local_revision=local_revision+1,updated_at=?,reason=? WHERE scope=? AND deck_key=?', encoded, new Date().toISOString(), reason, scope, key);
          result = fromRow<P>(await row(tx, scope, key));
        }); return result;
      }); emit(scope, true); return value;
    },
    async prepare<P = Progress>(scope: string, key: string): Promise<Outbox<P> | null> {
      return serialized(async db => {
        let result: Outbox<P> | null = null;
        await db.withExclusiveTransactionAsync(async tx => {
          await ensure(tx, scope, key); const current = await row(tx, scope, key);
          if (current.conflict_json) return;
          if (current.local_revision > current.synced_revision) await tx.runAsync(`INSERT OR IGNORE INTO sync_outbox(scope,deck_key,mutation_id,base_revision,payload_json,local_revision,reason) VALUES(?,?,lower(hex(randomblob(16))),?,?,?,?)`, scope, key, current.server_revision, current.payload_json, current.local_revision, current.reason);
          const pending = await tx.getFirstAsync<{ mutation_id: string; base_revision: number; payload_json: string; local_revision: number; reason: string }>('SELECT * FROM sync_outbox WHERE scope=? AND deck_key=?', scope, key);
          if (pending) result = { mutationId: pending.mutation_id, baseRevision: pending.base_revision, payload: JSON.parse(pending.payload_json), localRevision: pending.local_revision, reason: pending.reason };
        }); return result;
      });
    },
    async acknowledge<P = Progress>(scope: string, key: string, sent: Outbox<P>, remote: Snapshot<P>) {
      await serialized(async db => { await db.withExclusiveTransactionAsync(async tx => {
        const pending = await tx.getFirstAsync<{ mutation_id: string }>('SELECT mutation_id FROM sync_outbox WHERE scope=? AND deck_key=?', scope, key);
        if (pending?.mutation_id !== sent.mutationId) return;
        await tx.runAsync('UPDATE account_progress SET server_revision=?,synced_revision=?,synced_at=?,payload_json=CASE WHEN local_revision=? THEN ? ELSE payload_json END WHERE scope=? AND deck_key=?', remote.revision, sent.localRevision, remote.updatedAt, sent.localRevision, JSON.stringify(remote.payload ?? emptyForKey(key)), scope, key);
        await tx.runAsync('DELETE FROM sync_outbox WHERE scope=? AND deck_key=? AND mutation_id=?', scope, key, sent.mutationId);
      }); }); emit(scope, false);
    },
    async acceptRemote<P = Progress>(scope: string, key: string, expectedLocalRevision: number, remote: Snapshot<P>): Promise<boolean> {
      let accepted = false;
      await serialized(async db => { await db.withExclusiveTransactionAsync(async tx => {
        await ensure(tx, scope, key); const current = await row(tx, scope, key);
        const pending = await tx.getFirstAsync('SELECT 1 FROM sync_outbox WHERE scope=? AND deck_key=?', scope, key);
        if (pending || current.conflict_json || current.local_revision !== expectedLocalRevision || current.local_revision !== current.synced_revision) return;
        if (remote.revision < current.server_revision) throw new Error('服务器进度版本回退，请先核对服务器恢复状态。');
        if (remote.revision > current.server_revision) {
          await backup(tx, scope, key, 'server', current.payload_json);
          await tx.runAsync('UPDATE account_progress SET payload_json=?,server_revision=?,synced_at=?,updated_at=? WHERE scope=? AND deck_key=?', JSON.stringify(remote.payload ?? emptyForKey(key)), remote.revision, remote.updatedAt, remote.updatedAt, scope, key);
        } accepted = true;
      }); }); emit(scope, false); return accepted;
    },
    async conflict<P = Progress>(scope: string, key: string, remote: Snapshot<P>) {
      await serialized(async db => { await db.runAsync('UPDATE account_progress SET conflict_json=? WHERE scope=? AND deck_key=?', JSON.stringify(remote), scope, key); }); emit(scope, false);
    },
    async resolve(scope: string, key: string, choice: 'local' | 'server') {
      await serialized(async db => { await db.withExclusiveTransactionAsync(async tx => {
        const current = await row(tx, scope, key); if (!current.conflict_json) return;
        const remote: Snapshot = JSON.parse(current.conflict_json);
        await backup(tx, scope, key, choice === 'server' ? 'conflict-local' : 'conflict-server', choice === 'server' ? current.payload_json : JSON.stringify(remote.payload ?? emptyForKey(key)));
        const revision = current.local_revision + 1;
        await tx.runAsync('UPDATE account_progress SET payload_json=?,server_revision=?,local_revision=?,synced_revision=?,synced_at=?,conflict_json=NULL,reason=?,updated_at=? WHERE scope=? AND deck_key=?',
          choice === 'server' ? JSON.stringify(remote.payload ?? emptyForKey(key)) : current.payload_json, remote.revision, revision,
          choice === 'server' ? revision : current.synced_revision, choice === 'server' ? remote.updatedAt : current.synced_at,
          'conflict', new Date().toISOString(), scope, key);
        await tx.runAsync('DELETE FROM sync_outbox WHERE scope=? AND deck_key=?', scope, key);
      }); }); emit(scope, true);
    },
    async readMany<P = Progress>(scope: string, keys: string[]): Promise<RecordState<P>[]> {
      return serialized(async db => { const result: RecordState<P>[] = []; await db.withExclusiveTransactionAsync(async tx => {
        for (const key of keys) { await ensure(tx, scope, key); result.push(fromRow<P>(await row(tx, scope, key))); }
      }); return result; });
    },
    async replaceMany<P = Progress>(scope: string, entries: { deckKey: string; payload: P }[], reason = 'restore', source?: string) {
      if (new Set(entries.map(e => e.deckKey)).size !== entries.length) throw new Error('备份中有重复教材。');
      await serialized(async db => { await db.withExclusiveTransactionAsync(async tx => {
        for (const entry of entries) {
          const key = entry.deckKey; await ensure(tx, scope, key); const before = await row(tx, scope, key);
          await backup(tx, scope, key, reason, before.payload_json);
          if (source !== undefined) await tx.runAsync('INSERT INTO import_sources(scope,deck_key,source_text,created_at) VALUES(?,?,?,?)', scope, key, source, new Date().toISOString());
          await tx.runAsync('UPDATE account_progress SET payload_json=?,local_revision=local_revision+1,updated_at=?,reason=? WHERE scope=? AND deck_key=?', JSON.stringify(entry.payload), new Date().toISOString(), reason, scope, key);
        }
      }); }); emit(scope, true);
    },
    async pendingCount(scope: string): Promise<number> { return serialized(async db => { const result = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM account_progress p WHERE scope=? AND (local_revision>synced_revision OR conflict_json IS NOT NULL OR EXISTS(SELECT 1 FROM sync_outbox o WHERE o.scope=p.scope AND o.deck_key=p.deck_key))`, scope); return result?.n ?? 0; }); },
    async sources(scope: string, key: string) { return serialized(db => db.getAllAsync<{ source_text: string; created_at: string }>('SELECT source_text,created_at FROM import_sources WHERE scope=? AND deck_key=? ORDER BY id DESC LIMIT 1', scope, key)); },
    async backups(scope: string, key: string) { return serialized(db => db.getAllAsync<{ id: number; reason: string; payload_json: string; created_at: string }>('SELECT id,reason,payload_json,created_at FROM account_backups WHERE scope=? AND deck_key=? ORDER BY id DESC LIMIT 10', scope, key)); },
  };
}
export type ProgressStore = ReturnType<typeof createProgressStore>;

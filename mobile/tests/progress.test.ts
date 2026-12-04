import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDeck, counts, emptyProgress, flatten, markWord, previewImport, resetScope, type Deck } from '../src/domain/flashcards.ts';
import { createProgressStore, PROGRESS_SCHEMA, type Outbox, type ProgressDatabase, type Snapshot, type SQLExecutor } from '../src/storage/progressStore.ts';
import { synchronize } from '../src/sync/engine.ts';
import { ApiError } from '../src/api/errors.ts';
const deck: Deck = JSON.parse(readFileSync(new URL('../src/content/grade3b.json', import.meta.url), 'utf8'));
const key = deck.deckKey;
function adapter(raw: DatabaseSync): ProgressDatabase {
  const executor: SQLExecutor = {
    async runAsync(sql, ...params) { return raw.prepare(sql).run(...params); },
    async getFirstAsync<T>(sql: string, ...params: (string | number | null)[]) { return (raw.prepare(sql).get(...params) as T) ?? null; },
    async getAllAsync<T>(sql: string, ...params: (string | number | null)[]) { return raw.prepare(sql).all(...params) as T[]; },
    async execAsync(sql) { raw.exec(sql); },
  };
  return { ...executor, async withExclusiveTransactionAsync(fn) { raw.exec('BEGIN IMMEDIATE'); try { await fn(executor); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } } };
}
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'review-progress-test-')); const path = join(dir, 'local.db'); let raw = new DatabaseSync(path); raw.exec(PROGRESS_SCHEMA);
  let db = adapter(raw); const store = createProgressStore(async () => db);
  t.after(() => { raw.close(); rmSync(dir, { recursive: true }); });
  return { store, get raw() { return raw; }, reopen() { raw.close(); raw = new DatabaseSync(path); db = adapter(raw); return createProgressStore(async () => db); } };
}
function remote(revision = 0, payload: Snapshot['payload'] = null): Snapshot { return { deckKey: key, revision, payload, schemaVersion: 1, updatedAt: revision ? '2026-10-26T10:00:00Z' : '' }; }
const mark = (value: 'got' | 'review', word = '0|单词|kill') => (state: ReturnType<typeof emptyProgress>) => ({ ...state, status: { ...state.status, [word]: value } });

test('教材键、Web 队列、导入预览与范围重置', () => {
  assert.equal(flatten(deck).length, 138); assert.equal(new Set(flatten(deck).map(w => w.key)).size, 138);
  const initial = emptyProgress(); const model = buildDeck(deck, initial); assert.equal(model.words[0].key, '0|单词|kill'); assert.equal(model.words.length, 3);
  const after = markWord(deck, initial, model.words[0], 'got', model.words, 0); assert.equal(after.pref.lastKey, '0|单词|put'); assert.equal(buildDeck(deck, after).words[0].en, 'put');
  const imported = previewImport(deck, JSON.stringify({ app: deck.app, version: 1, status: { '0|单词|kill': 'got', '1|单词|our': 'review', 'unknown': 'got', '0|单词|put': 'invalid' } }));
  assert.deepEqual(counts(imported.state), { got: 1, review: 1 }); assert.equal(imported.unknown, 1); assert.equal(imported.invalid, 1);
  assert.equal(resetScope(deck, imported.state).status['1|单词|our'], 'review'); assert.equal(resetScope(deck, imported.state).status['0|单词|kill'], undefined);
  assert.throws(() => previewImport(deck, JSON.stringify({ app: 'other-book', status: {} })));
});
test('离线写入持久化、账号与服务器空间隔离', async t => {
  const f = setup(t); await f.store.edit('server/A', key, mark('got')); await f.store.edit('server/B', key, mark('review'));
  assert.equal((await f.store.read('server/A', key)).payload.status['0|单词|kill'], 'got');
  assert.equal((await f.store.read('server/B', key)).payload.status['0|单词|kill'], 'review');
  assert.deepEqual((await f.store.read('other-server/A', key)).payload.status, {});
  const pending = await f.store.prepare('server/A', key); const restored = f.reopen();
  assert.deepEqual(await restored.prepare('server/A', key), pending); assert.equal(await restored.pendingCount('server/A'), 1);
});
test('上传过程中继续学习，不清除新修改', async t => {
  const { store } = setup(t); await store.edit('A', key, mark('got')); let sends = 0;
  let server = remote();
  await synchronize(store, 'A', deck, { get: async () => server, put: async sent => {
    sends++; if (sends === 1) await store.edit('A', key, mark('review', '0|单词|put'));
    server = remote(sent.baseRevision + 1, sent.payload); return server;
  } }, () => true);
  assert.equal(sends, 2); const state = await store.read('A', key);
  assert.equal(state.localRevision, state.syncedRevision); assert.equal(state.payload.status['0|单词|put'], 'review'); assert.equal(state.serverRevision, 2);
});
test('服务器已提交但丢响应，重启重试同一请求只写一次', async t => {
  const f = setup(t); await f.store.edit('A', key, mark('got')); let server = remote(); const seen = new Map<string, Snapshot>(); let writes = 0; let lose = true;
  const transport = { get: async () => server, put: async (sent: Outbox) => {
    if (seen.has(sent.mutationId)) return seen.get(sent.mutationId)!;
    writes++; server = remote(server.revision + 1, sent.payload); seen.set(sent.mutationId, server);
    if (lose) { lose = false; throw new Error('lost response'); } return server;
  } };
  await assert.rejects(synchronize(f.store, 'A', deck, transport, () => true));
  const restored = f.reopen(); await synchronize(restored, 'A', deck, transport, () => true);
  assert.equal(writes, 1); assert.equal(await restored.pendingCount('A'), 0);
});
test('拉取期间本地新修改不能被服务器快照覆盖', async t => {
  const { store } = setup(t); let gets = 0; const server = remote(1, { ...emptyProgress(), status: { '0|单词|put': 'review' } });
  const result = await synchronize(store, 'A', deck, { get: async () => { gets++; await store.edit('A', key, mark('got')); return server; }, put: async () => { throw new ApiError(409, 'revision_conflict', 'conflict', { current: server }); } }, () => true);
  assert.equal(result, 'conflict'); assert.equal(gets, 1); assert.equal((await store.read('A', key)).payload.status['0|单词|kill'], 'got');
});
test('冲突保留双份；选择服务器先备份；本机替换须基于最新版本', async t => {
  const { store } = setup(t); await store.edit('A', key, mark('got')); const server = remote(2, { ...emptyProgress(), status: { '0|单词|put': 'review' } });
  const result = await synchronize(store, 'A', deck, { get: async () => server, put: async () => { throw new ApiError(409, 'revision_conflict', 'conflict', { current: server }); } }, () => true);
  assert.equal(result, 'conflict'); await store.resolve('A', key, 'server');
  assert.equal((await store.read('A', key)).payload.status['0|单词|put'], 'review'); assert.equal(await store.pendingCount('A'), 0);
  assert.equal(JSON.parse((await store.backups('A', key))[0].payload_json).status['0|单词|kill'], 'got');
  await store.edit('A', key, mark('got')); await store.conflict('A', key, server); await store.resolve('A', key, 'local');
  const pending = await store.prepare('A', key); assert.equal(pending?.baseRevision, 2); assert.equal(pending?.reason, 'conflict');
});
test('账号切换后旧回调失效，原账号保留可重试队列', async t => {
  const { store } = setup(t); await store.edit('A', key, mark('got')); let active = true;
  const result = await synchronize(store, 'A', deck, { get: async () => remote(), put: async sent => { active = false; return remote(1, sent.payload); } }, () => active);
  assert.equal(result, 'stale'); assert.equal(await store.pendingCount('A'), 1); assert.deepEqual((await store.read('B', key)).payload.status, {});
});
test('导入与备份同一事务，写入异常完整回滚', async t => {
  const { store, raw } = setup(t); await store.edit('A', key, mark('got'));
  raw.exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON account_progress BEGIN SELECT RAISE(ABORT,'disk test'); END;`);
  await assert.rejects(store.edit('A', key, mark('review'), 'import', '{"unknown":"got"}'));
  assert.equal((await store.read('A', key)).payload.status['0|单词|kill'], 'got'); assert.equal((await store.backups('A', key)).length, 0); assert.equal((await store.sources('A', key)).length, 0);
});
test('导入原文保留、最近十份备份及版本回退保护', async t => {
  const { store } = setup(t); for (let i = 0; i < 12; i++) await store.edit('A', key, mark('got'), 'import', `original-${i}`);
  assert.equal((await store.backups('A', key)).length, 10); assert.equal((await store.sources('A', key))[0].source_text, 'original-11');
  const sent = (await store.prepare('A', key))!; await store.acknowledge('A', key, sent, remote(3, sent.payload));
  await assert.rejects(store.acceptRemote('A', key, (await store.read('A', key)).localRevision, remote(2, emptyProgress())), /版本回退/);
});

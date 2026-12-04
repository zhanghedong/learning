import { planData, planDays } from '../src/domain/plan.ts';
// Starts a disposable real Go API and two independent SQLite clients. No live server or real accounts.
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { ApiError } from '../src/api/errors.ts';
import { synchronize } from '../src/sync/engine.ts';
import { createProgressStore, PROGRESS_SCHEMA, accountScope, type Outbox, type ProgressDatabase, type SQLExecutor } from '../src/storage/progressStore.ts';
import { createCore, RECITATION_KEY, type RecitationState } from '../src/domain/recitations.ts';
import { encodeBackup, previewBackup, type Payload } from '../src/domain/backup.ts';
import { flatten, emptyProgress, type Deck, type Progress } from '../src/domain/flashcards.ts';
const root = fileURLToPath(new URL('../../', import.meta.url));
const deck: Deck = JSON.parse(readFileSync(new URL('../src/content/grade3b.json', import.meta.url), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'review-system-test-'));
const binary = join(dir, 'review-api');
execFileSync('go', ['build', '-o', binary, './cmd/review-api'], { cwd: join(root, 'server') });
const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
const port = (server.address() as { port: number }).port; await new Promise<void>(resolve => server.close(() => resolve()));
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, REVIEW_DB: join(dir, 'server.db'), REVIEW_ADDR: `127.0.0.1:${port}`, REVIEW_CODE_SECRET: 'disposable-test-secret-at-least-32-bytes', REVIEW_SMTP_ADDR: '' };
let process_: ChildProcess | undefined;
async function stop() { if (process_ && process_.exitCode === null) { const done = once(process_, 'exit'); process_.kill('SIGTERM'); await done; } process_ = undefined; }
async function start() {
  process_ = spawn(binary, [], { env, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) return; } catch {}
    if (process_.exitCode !== null) throw new Error('test API exited during startup'); await delay(100);
  } throw new Error('test API did not start');
}
async function api(path: string, method = 'GET', body?: unknown, token?: string) {
  const response = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json() as Record<string, any>;
  if (!response.ok) throw new ApiError(response.status, data.error.code, data.error.message, data);
  return data;
}
function local(name: string) {
  const db = new DatabaseSync(join(dir, name)); db.exec(PROGRESS_SCHEMA);
  const executor: SQLExecutor = {
    async runAsync(sql, ...params) { return db.prepare(sql).run(...params); },
    async getFirstAsync<T>(sql: string, ...params: (string | number | null)[]) { return db.prepare(sql).get(...params) as T ?? null; },
    async getAllAsync<T>(sql: string, ...params: (string | number | null)[]) { return db.prepare(sql).all(...params) as T[]; },
    async execAsync(sql) { db.exec(sql); },
  };
  const adapter: ProgressDatabase = { ...executor, async withExclusiveTransactionAsync(fn) { db.exec('BEGIN IMMEDIATE'); try { await fn(executor); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } } };
  return { db, store: createProgressStore(async () => adapter) };
}
const A = local('device-a.db'); const B = local('device-b.db');
try {
  execFileSync(binary, ['create-user'], { env: { ...env, REVIEW_BOOTSTRAP_IDENTIFIER: 'system-test@example.com', REVIEW_BOOTSTRAP_PASSWORD: 'initial-test-password' }, stdio: 'ignore' });
  await start();
  let login = await api('/auth/login', 'POST', { identifier: 'system-test@example.com', password: 'initial-test-password' });
  await api('/auth/change-password', 'POST', { oldPassword: 'initial-test-password', password: 'changed-test-password' }, login.token);
  login = await api('/auth/login', 'POST', { identifier: 'system-test@example.com', password: 'changed-test-password' });
  const scope = accountScope(base, login.user.id); const key = deck.deckKey; const path = `/progress?deckKey=${encodeURIComponent(key)}`;
  const transport = { get: () => api(path, 'GET', undefined, login.token), put: (sent: Outbox) => api(path, 'PUT', { baseRevision: sent.baseRevision, mutationId: sent.mutationId, schemaVersion: 1, payload: sent.payload, reason: sent.reason }, login.token) };
  const edit = (key: string, value: 'got' | 'review') => (state: Progress) => ({ ...state, status: { ...state.status, [key]: value } });
  await A.store.edit(scope, key, edit('0|单词|kill', 'got')); await synchronize(A.store, scope, deck, transport, () => true);
  await synchronize(B.store, scope, deck, transport, () => true); assert.equal((await B.store.read(scope, key)).payload.status['0|单词|kill'], 'got');
  console.log('PASS real API: device B restores progress uploaded by device A');
  await stop(); await A.store.edit(scope, key, edit('0|单词|put', 'review'));
  await assert.rejects(synchronize(A.store, scope, deck, transport, () => true)); assert.equal(await A.store.pendingCount(scope), 1);
  await start(); await synchronize(A.store, scope, deck, transport, () => true); await synchronize(B.store, scope, deck, transport, () => true);
  assert.equal((await B.store.read(scope, key)).payload.status['0|单词|put'], 'review');
  console.log('PASS real API: offline queue retries after server restart, session/data preserved');
  await A.store.edit(scope, key, edit('0|单词|when', 'got')); await B.store.edit(scope, key, edit('0|单词|put', 'got'));
  await synchronize(A.store, scope, deck, transport, () => true);
  assert.equal(await synchronize(B.store, scope, deck, transport, () => true), 'conflict');
  assert.equal((await B.store.read(scope, key)).payload.status['0|单词|put'], 'got');
  await B.store.resolve(scope, key, 'server'); await synchronize(B.store, scope, deck, transport, () => true);
  assert.equal((await B.store.read(scope, key)).payload.status['0|单词|put'], 'review'); assert.ok((await B.store.backups(scope, key)).length);
  console.log('PASS real API: concurrent devices conflict; resolution preserves a local backup');
  await A.store.edit(scope, key, edit('0|单词|put', 'got')); let lose = true;
  const lossy = { ...transport, put: async (sent: Outbox) => { const result = await transport.put(sent); if (lose) { lose = false; throw new Error('response lost'); } return result; } };
  await assert.rejects(synchronize(A.store, scope, deck, lossy, () => true)); const version = (await transport.get()).revision;
  await synchronize(A.store, scope, deck, lossy, () => true); assert.equal((await transport.get()).revision, version);
  console.log('PASS real API: committed write with lost response replays without another revision');
  const curriculum:Deck[]=['grade3b','grade4a','grade7b','grade8s','characters','other'].map(id=>JSON.parse(readFileSync(new URL(`../src/content/${id}.json`,import.meta.url),'utf8')));
  curriculum.push({deckKey:RECITATION_KEY,kind:'recitations',title:'古诗文',app:'pep-chinese-grade8a-recitations',total:312,units:[]},planData);
  for(const d of curriculum.slice(1)) {
    const p=`/progress?deckKey=${encodeURIComponent(d.deckKey)}`;
    const transport={get:()=>api(p,'GET',undefined,login.token),put:(sent:Outbox<Payload>)=>api(p,'PUT',{baseRevision:sent.baseRevision,mutationId:sent.mutationId,schemaVersion:1,payload:sent.payload,reason:sent.reason},login.token)};
    await A.store.edit<Payload>(scope,d.deckKey,state=>{
      if(d.kind==='plan')return {version:1,checks:{[planDays[0].tasks[0].id]:true}};
      if(d.kind==='recitations'){const c=createCore(state as RecitationState);c.getPieceState('l1-p1').learned=true;c.exposePiece(c.model.pieces[0]);c.startRound();c.answerReview('good',false,true);return c.state;}
      const next=emptyProgress();next.status[flatten(d)[0].key]='got';return next;
    });
    await synchronize<Payload>(A.store,scope,d,transport,()=>true);await synchronize<Payload>(B.store,scope,d,transport,()=>true);
    assert.deepEqual((await A.store.read<Payload>(scope,d.deckKey)).payload,(await B.store.read<Payload>(scope,d.deckKey)).payload);
  }
  const rows=await A.store.readMany<Payload>(scope,curriculum.map(d=>d.deckKey));const backupText=encodeBackup(rows.map(r=>({deckKey:r.deckKey,payload:r.payload})),curriculum);
  await B.store.replaceMany<Payload>('restored-offline',previewBackup(backupText,curriculum),'restore',backupText);
  assert.equal(await B.store.pendingCount('restored-offline'),8);
  console.log('PASS all 8 modules: native payloads round-trip through Go; full mixed backup restores offline');
  execFileSync(binary, ['create-user'], { env: { ...env, REVIEW_BOOTSTRAP_IDENTIFIER: 'other-test@example.com', REVIEW_BOOTSTRAP_PASSWORD: 'other-initial-password' }, stdio: 'ignore' });
  let other = await api('/auth/login', 'POST', { identifier: 'other-test@example.com', password: 'other-initial-password' });
  await api('/auth/change-password', 'POST', { oldPassword: 'other-initial-password', password: 'other-changed-password' }, other.token);
  other = await api('/auth/login', 'POST', { identifier: 'other-test@example.com', password: 'other-changed-password' });
  assert.equal((await api(path, 'GET', undefined, other.token)).revision, 0);
  console.log('PASS real API: another account cannot read the first account progress');
  const backupPath=join(dir,'consistent-backup.db');execFileSync(binary,['backup',backupPath],{env,stdio:'ignore'});
  const snap=new DatabaseSync(backupPath);assert.equal(snap.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok');assert.equal(snap.prepare('SELECT COUNT(*) n FROM progress').get()!.n,8);
  snap.exec('DELETE FROM sessions; DELETE FROM verification_challenges;');snap.close();
  const oldToken=login.token;await stop();env.REVIEW_DB=backupPath;await start();
  await assert.rejects(api(path,'GET',undefined,oldToken));login=await api('/auth/login','POST',{identifier:'system-test@example.com',password:'changed-test-password'});
  assert.equal((await api('/progress','GET',undefined,login.token)).decks.length,8);
  console.log('PASS production backup command: consistent snapshot restores 8 modules; revoked sessions stay revoked');
} finally { await stop(); A.db.close(); B.db.close(); rmSync(dir, { recursive: true, force: true }); }

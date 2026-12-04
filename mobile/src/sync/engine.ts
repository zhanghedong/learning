import { parsePlan } from '../domain/plan.ts';
import { parseRecitations } from '../domain/recitations.ts';
import { ApiError } from '../api/errors.ts';
import { parseProgress, type Deck, type Progress } from '../domain/flashcards.ts';
import type { Outbox, ProgressStore, Snapshot } from '../storage/progressStore.ts';
export type Transport<P = Progress> = { get: () => Promise<unknown>; put: (sent: Outbox<P>) => Promise<unknown> };
export function parseSnapshot<P = Progress>(deck: Deck, value: unknown): Snapshot<P> {
  const snapshot = value as Snapshot<P>;
  if (!snapshot || snapshot.deckKey !== deck.deckKey || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 || snapshot.schemaVersion !== 1
    || typeof snapshot.updatedAt !== 'string' || (snapshot.revision > 0 && (!snapshot.updatedAt || Number.isNaN(Date.parse(snapshot.updatedAt))))) throw new Error('服务器进度响应格式不正确。');
  if (snapshot.revision === 0) { if (snapshot.payload !== null) throw new Error('空进度响应不正确。'); return snapshot; }
  return { ...snapshot, payload: (deck.kind === 'plan' ? parsePlan(snapshot.payload) : deck.kind === 'recitations' ? parseRecitations(snapshot.payload) : parseProgress(deck, snapshot.payload)) as P };
}
export async function synchronize<P = Progress>(store: ProgressStore, scope: string, deck: Deck, transport: Transport<P>, active: () => boolean) {
  // Resume immutable requests before fetching, including requests whose success response was lost.
  for (let round = 0; round < 5 && active(); round++) {
    const state = await store.read<P>(scope, deck.deckKey); if (!active()) return 'stale';
    if (state.conflict) return 'conflict';
    const pending = await store.prepare<P>(scope, deck.deckKey); if (!active()) return 'stale';
    if (pending) {
      try {
        const remote = parseSnapshot<P>(deck, await transport.put(pending)); if (!active()) return 'stale';
        if (remote.revision !== pending.baseRevision + 1) throw new Error('服务器返回了不匹配的进度版本。');
        await store.acknowledge(scope, deck.deckKey, pending, remote);
      } catch (e) {
        if (!active()) return 'stale';
        if (e instanceof ApiError && e.status === 409 && e.code === 'revision_conflict') {
          const remote = parseSnapshot<P>(deck, (e.data as { current: unknown }).current);
          await store.conflict(scope, deck.deckKey, remote); return 'conflict';
        }
        throw e;
      }
    } else {
      const remote = parseSnapshot<P>(deck, await transport.get()); if (!active()) return 'stale';
      if (await store.acceptRemote(scope, deck.deckKey, state.localRevision, remote)) return 'synced';
    }
  }
  return active() ? 'pending' : 'stale';
}

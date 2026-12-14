import type { TutorMessageItem } from '../api/tutorApi';

export function cachedSyncTarget(params: {
  requestSeq: number;
  currentSeq: number;
  hasPendingStream: boolean;
  activeId: string;
  requestedId: string;
}): 'discard' | 'cache' | 'active' {
  if (params.requestSeq !== params.currentSeq || params.hasPendingStream) return 'discard';
  return params.activeId === params.requestedId ? 'active' : 'cache';
}

export function canTriggerLoadOlderBatch(params: {
  hiddenOlderCount: number;
  offsetY: number;
  threshold?: number;
  inFlight: boolean;
}): boolean {
  const threshold = params.threshold ?? 600;
  return params.hiddenOlderCount > 0 && params.offsetY < threshold && !params.inFlight;
}

export function mergePreservingLocalKeys(
  prev: TutorMessageItem[],
  next: TutorMessageItem[],
): TutorMessageItem[] {
  if (prev.length === 0) return next;
  const keyById = new Map<string, string>();
  for (const m of prev) {
    if (m.localKey) keyById.set(m.id, m.localKey);
  }
  return next.map((m) => {
    const existingKey = keyById.get(m.id);
    return existingKey && !m.localKey ? { ...m, localKey: existingKey } : m;
  });
}

// History does not expose task IDs. Require the same preceding turn and an
// exact question match, including images, before replacing a failed reply.
export function mergeRecoveredSessionMessages(
  prev: TutorMessageItem[],
  remote: TutorMessageItem[],
  placeholderId: string,
): TutorMessageItem[] | null {
  if (prev.length < 2 || remote.length < prev.length) return null;
  const last = prev.length - 1;
  const failed = prev[last];
  const question = prev[last - 1];
  const saved = remote[last - 1];
  const reply = remote[last];
  if (
    failed.id !== placeholderId || failed.role !== 'assistant' || failed.status !== 'failed' ||
    question.role !== 'user' || failed.replyToId !== question.id ||
    saved.role !== 'user' || saved.content !== question.content ||
    saved.images.length !== question.images.length ||
    saved.images.some((url, index) => url !== question.images[index]) ||
    (last > 1 && prev[last - 2].id !== remote[last - 2].id) ||
    reply.role !== 'assistant' || reply.status !== 'completed' ||
    (!reply.content && !reply.attachments.length)
  ) return null;

  return [
    ...prev.slice(0, -2),
    { ...saved, localKey: question.localKey ?? question.id },
    { ...reply, localKey: failed.localKey ?? failed.id },
    ...remote.slice(prev.length),
  ];
}

export function mergeTutorHistory(prev: TutorMessageItem[], remote: TutorMessageItem[]): TutorMessageItem[] {
  const last = prev[prev.length - 1];
  if (last?.status === 'failed' && last.replyToId) {
    return mergeRecoveredSessionMessages(prev, remote, last.id) ?? prev;
  }
  return mergePreservingLocalKeys(prev, remote);
}

// One gate per cold load. Rows can finish before the parent's effect starts,
// and duplicate height reports must not release another row's reservation.
export function createHistoryLayoutGate(ids: string[]) {
  const pending = new Set(ids);
  let notify: (() => void) | undefined;

  return {
    ready(id: string) {
      if (pending.delete(id) && pending.size === 0) notify?.();
    },
    wait(onReady: () => void, timeoutMs: number) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        notify = undefined;
        clearTimeout(timer);
      };
      notify = () => {
        cancel();
        onReady();
      };
      if (pending.size === 0) notify();
      else timer = setTimeout(notify, timeoutMs);
      return cancel;
    },
  };
}

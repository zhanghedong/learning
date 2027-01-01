export function parseSeq(seq: string | null | undefined): bigint {
  if (!seq) return 0n;
  const trimmed = seq.trim();
  if (!/^\d+$/.test(trimmed)) return 0n;
  try {
    return BigInt(trimmed);
  } catch {
    return 0n;
  }
}

export function compareSeq(a: string | null | undefined, b: string | null | undefined): number {
  const va = parseSeq(a);
  const vb = parseSeq(b);
  if (va < vb) return -1;
  if (va > vb) return 1;
  return 0;
}

export function maxSeq(a: string | null | undefined, b: string | null | undefined): string {
  return compareSeq(a, b) >= 0 ? String(parseSeq(a)) : String(parseSeq(b));
}

export function isMessageRead(
  msg: { isMine: boolean; status: string; seq: string | null },
  peerReadSeq: string | null | undefined,
): boolean {
  if (!msg.isMine || msg.status !== 'sent' || !msg.seq) return false;
  const msgSeq = parseSeq(msg.seq);
  const readSeq = parseSeq(peerReadSeq);
  return msgSeq > 0n && readSeq >= msgSeq;
}

export function computeMaxPeerMessageSeq(
  messages: ReadonlyArray<{ isMine: boolean; seq: string | null }>,
): string {
  let maxVal = 0n;
  for (const m of messages) {
    if (m.isMine || !m.seq) continue;
    const v = parseSeq(m.seq);
    if (v > maxVal) maxVal = v;
  }
  return maxVal.toString();
}

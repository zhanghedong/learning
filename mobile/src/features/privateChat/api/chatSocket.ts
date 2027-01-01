import { normalizeServer } from '../../../api/client';

type RNWebSocketCtor = new (
  url: string,
  protocols?: string | string[] | null,
  options?: { headers?: Record<string, string> },
) => WebSocket;

export type ChatSocketCallbacks = {
  onChanged: (roomId: string, latestSeq: string) => void;
  onReadReceipt?: (roomId: string, userId: string, lastReadSeq: string) => void;
  onGrantRejected?: () => void;
  onStatusChange?: (connected: boolean) => void;
};

export class PrivateChatSocket {
  private ws: WebSocket | null = null;
  private closed = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly roomGrant: string,
    private readonly callbacks: ChatSocketCallbacks,
  ) {}

  connect() {
    this.closed = false;
    this.openSocket();
  }

  close() {
    this.closed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.callbacks.onStatusChange?.(false);
  }

  private openSocket() {
    if (this.closed) return;
    const origin = normalizeServer(this.base);
    const wsUrl = origin.replace(/^http/, 'ws') + '/api/v1/private-chat/ws';
    const Ctor = WebSocket as unknown as RNWebSocketCtor;
    const ws = new Ctor(wsUrl, null, {
      headers: {
        Authorization: `Bearer ${this.token}`,
        'X-Room-Grant': this.roomGrant,
      },
    });
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      this.callbacks.onStatusChange?.(true);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as {
          type?: string;
          roomId?: string;
          latestSeq?: string;
          userId?: string;
          lastReadSeq?: string;
        };
        if (data.type === 'changed' && data.roomId && data.latestSeq) {
          this.callbacks.onChanged(data.roomId, data.latestSeq);
        } else if (data.type === 'read_receipt' && data.roomId && data.userId && data.lastReadSeq) {
          this.callbacks.onReadReceipt?.(data.roomId, data.userId, data.lastReadSeq);
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = (ev) => {
      this.callbacks.onStatusChange?.(false);
      if (this.closed) return;
      if (ev.code === 1008) {
        // Policy violation: grant expired or revoked.
        this.closed = true;
        this.callbacks.onGrantRejected?.();
        return;
      }
      const baseDelay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5));
      const jitter = Math.floor(Math.random() * 600);
      this.attempt += 1;
      this.retryTimer = setTimeout(() => this.openSocket(), baseDelay + jitter);
    };

    ws.onerror = () => {
      // onclose will trigger backoff reconnect
    };
  }
}

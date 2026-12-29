import { File, UploadTask, UploadType } from 'expo-file-system';
import { ApiError, normalizeServer } from '../../../api/client';
import type {
  DeviceInfo,
  EnterResponse,
  Envelope,
  EventsResponse,
  PortalResponse,
  RoomStateResponse,
  VaultPayload,
} from '../types';

type FetchOpts = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token: string;
  roomGrant?: string;
  reauthProof?: string;
  signal?: AbortSignal;
};

async function pcFetch<T>(base: string, path: string, opts: FetchOpts): Promise<T> {
  const origin = normalizeServer(base);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort);
  if (opts.signal?.aborted) controller.abort();
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${opts.token}`,
    };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.roomGrant) headers['X-Room-Grant'] = opts.roomGrant;
    if (opts.reauthProof) headers['X-Reauth-Proof'] = opts.reauthProof;

    const response = await fetch(`${origin}/api/v1/private-chat${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      signal: controller.signal,
      redirect: 'error',
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(
        response.status,
        value?.error?.code ?? 'request_failed',
        value?.error?.message ?? `请求失败（${response.status}）`,
        value,
      );
    }
    if (!value) throw new Error('服务器响应格式不正确');
    return value as T;
  } finally {
    clearTimeout(timeout);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export function fetchPortal(base: string, token: string, signal?: AbortSignal) {
  return pcFetch<PortalResponse>(base, '/portal', { token, signal });
}

export function enterRoomApi(base: string, token: string, code: string, deviceLabel: string) {
  return pcFetch<EnterResponse>(base, '/enter', {
    method: 'POST',
    token,
    body: { code, deviceLabel },
  });
}

export function fetchRoomState(base: string, token: string, roomGrant: string, roomId: string) {
  return pcFetch<RoomStateResponse>(base, `/rooms/${encodeURIComponent(roomId)}/state`, {
    token,
    roomGrant,
  });
}

export function revokeRoomGrantApi(base: string, token: string, roomGrant: string, roomId: string) {
  return pcFetch<{ ok: boolean }>(base, `/rooms/${encodeURIComponent(roomId)}/grant`, {
    method: 'DELETE',
    token,
    roomGrant,
  });
}

export function requestReauth(
  base: string,
  token: string,
  roomGrant: string,
  action: 'create' | 'rewrap' | 'rotate' | 'reset' | 'revoke',
  targetId: string,
  accountPassword: string,
) {
  return pcFetch<{ proof: string; expiresAt: number }>(base, '/reauth', {
    method: 'POST',
    token,
    roomGrant,
    body: { action, targetId, accountPassword },
  });
}

export function createKeysApi(
  base: string,
  token: string,
  roomGrant: string,
  proof: string,
  myVault: VaultPayload,
) {
  return pcFetch<{ keyVersion: number; vaultRevision: number; publicKey: string }>(base, '/keys', {
    method: 'POST',
    token,
    roomGrant,
    body: { proof, expectedKeyVersion: 0, expectedVaultRevision: 0, myVault },
  });
}

export function initKeysSilentApi(
  base: string,
  token: string,
  roomGrant: string,
  publicKey: string,
) {
  return pcFetch<{ keyVersion: number; publicKey: string }>(base, '/keys/init', {
    method: 'POST',
    token,
    roomGrant,
    body: { publicKey },
  });
}

export function rewrapBackupApi(
  base: string,
  token: string,
  roomGrant: string,
  proof: string,
  expectedKeyVersion: number,
  expectedVaultRevision: number,
  myVault: VaultPayload,
) {
  return pcFetch<{ keyVersion: number; vaultRevision: number; publicKey: string }>(
    base,
    '/keys/backup',
    {
      method: 'PUT',
      token,
      roomGrant,
      body: { proof, expectedKeyVersion, expectedVaultRevision, myVault },
    },
  );
}

export function resetKeysApi(
  base: string,
  token: string,
  roomGrant: string,
  proof: string,
  mode: 'rotate' | 'reset',
  expectedKeyVersion: number,
  expectedVaultRevision: number,
  myVault: VaultPayload,
) {
  return pcFetch<{ keyVersion: number; vaultRevision: number; publicKey: string }>(
    base,
    '/keys/reset',
    {
      method: 'POST',
      token,
      roomGrant,
      body: {
        proof,
        mode,
        confirmed: true,
        expectedKeyVersion,
        expectedVaultRevision,
        myVault,
      },
    },
  );
}

export function listDevicesApi(base: string, token: string, roomGrant: string) {
  return pcFetch<{ devices: DeviceInfo[] }>(base, '/devices', { token, roomGrant });
}

export function revokeDeviceApi(
  base: string,
  token: string,
  roomGrant: string,
  reauthProof: string,
  deviceId: string,
) {
  return pcFetch<{ ok: boolean }>(base, `/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
    token,
    roomGrant,
    reauthProof,
  });
}

export function fetchEventsApi(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  afterSeq: string,
  untilSeq?: string,
  limit = 50,
) {
  const params = new URLSearchParams({ afterSeq, limit: String(limit) });
  if (untilSeq) params.set('untilSeq', untilSeq);
  return pcFetch<EventsResponse>(base, `/rooms/${encodeURIComponent(roomId)}/events?${params.toString()}`, {
    token,
    roomGrant,
  });
}

export function sendMessageApi(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  body: {
    messageId: string;
    keyVersionA: number;
    keyVersionB: number;
    mediaId: string | null;
    envelope: Envelope;
  },
) {
  return pcFetch<{ messageId: string; seq: string; createdAt: number; recalledAt: number | null }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/messages`,
    { method: 'POST', token, roomGrant, body },
  );
}

export function getReceiptApi(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  messageId: string,
) {
  return pcFetch<{ messageId: string; seq: string; createdAt: number; recalledAt: number | null }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/receipt`,
    { token, roomGrant },
  );
}

export function recallMessageApi(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  messageId: string,
) {
  return pcFetch<{ messageId: string; seq: string; recalledAt: number }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
    { method: 'DELETE', token, roomGrant },
  );
}

export function markRoomReadApi(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  lastReadSeq: string,
) {
  return pcFetch<{ lastReadSeq: string }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/read`,
    { method: 'POST', token, roomGrant, body: { lastReadSeq } },
  );
}

export function reserveMediaUploadUrl(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  ciphertextSize: number,
  mediaId?: string,
) {
  return pcFetch<{
    mediaId: string;
    putUrl: string;
    requiredHeaders: Record<string, string>;
    expiresAt: number;
  }>(base, `/rooms/${encodeURIComponent(roomId)}/media/upload-url`, {
    method: 'POST',
    token,
    roomGrant,
    body: { ciphertextSize, ...(mediaId ? { mediaId } : {}) },
  });
}

export function completeMediaUpload(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  mediaId: string,
) {
  return pcFetch<{ mediaId: string; state: string }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/media/${encodeURIComponent(mediaId)}/complete`,
    { method: 'POST', token, roomGrant, body: {} },
  );
}

export function fetchMediaDownloadUrl(
  base: string,
  token: string,
  roomGrant: string,
  roomId: string,
  mediaId: string,
) {
  return pcFetch<{ getUrl: string; expiresAt: number }>(
    base,
    `/rooms/${encodeURIComponent(roomId)}/media/${encodeURIComponent(mediaId)}/download-url`,
    { token, roomGrant },
  );
}

/**
 * Uploads a local .enc file via native expo-file-system UploadTask so iOS & Android
 * preserve exact signed headers (Content-Type & x-oss-forbid-overwrite).
 */
export async function uploadEncryptedFile(
  putUrl: string,
  requiredHeaders: Record<string, string>,
  localFile: File,
  onProgress?: (percent: number) => void,
): Promise<{ alreadyExists: boolean }> {
  const task = new UploadTask(localFile, putUrl, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers: requiredHeaders,
    onProgress: onProgress
      ? ({ bytesSent, totalBytes }) => {
          if (totalBytes > 0) {
            onProgress(Math.min(100, Math.round((bytesSent / totalBytes) * 100)));
          }
        }
      : undefined,
  });
  try {
    const result = await task.uploadAsync();
    if (result.status === 409) {
      return { alreadyExists: true };
    }
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`加密媒体上传失败（HTTP ${result.status}）`);
    }
    return { alreadyExists: false };
  } finally {
    task.release();
  }
}

export async function downloadEncryptedBlob(getUrl: string): Promise<Uint8Array> {
  const res = await fetch(getUrl, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`加密媒体下载失败（${res.status}）`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

import { File, UploadTask, UploadType } from 'expo-file-system';
import { normalizeServer, request } from './client';

export type TutorMode = 'socratic' | 'explain' | 'chat';
export type TutorEngine = 'auto' | 'magpie' | 'codex' | 'agy';

export interface TutorAttachment {
  kind: string;
  url: string;
}

export interface TutorSessionItem {
  id: string;
  title: string;
  mode: TutorMode;
  pinned?: boolean;
  pinnedAt?: number;
  preview?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TutorMessageItem {
  id: string;
  /** Stable React list key that never changes when server assigns final message_id (prevents WebView remount jump). */
  localKey?: string;
  role: 'user' | 'assistant';
  content: string;
  images: string[];
  attachments: TutorAttachment[];
  mode: TutorMode;
  engineUsed: string;
  status: 'streaming' | 'completed' | 'cancelled' | 'failed';
  /** Local request state for recovering a failed turn. */
  replyToId?: string;
  failureMessage?: string;
  feedback: -1 | 0 | 1;
  createdAt: number;
}

export interface TutorStatusResponse {
  online: boolean;
  workers: number;
  engines: string[];
  queueLen: number;
}

export interface PresignUploadResponse {
  uploadUrl: string;
  viewUrl: string;
  objectKey: string;
  contentType: string;
  expiresIn: number;
}

export interface TutorEngineMetric {
  engine: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  avgTtftMs: number;
  avgDurationMs: number;
  thumbsUp: number;
  thumbsDown: number;
}

export interface TutorWSFrame {
  type:
    | 'worker.availability'
    | 'task.status'
    | 'task.delta'
    | 'task.attachment'
    | 'task.done'
    | 'task.error';
  client_msg_id?: string;
  task_id?: string;
  session_id?: string;
  message_id?: string;
  status?: string;
  detail?: string;
  queue_pos?: number;
  seq?: number;
  delta?: string;
  content?: string;
  kind?: string;
  url?: string;
  engine_used?: string;
  ttft_ms?: number;
  duration_ms?: number;
  code?: string;
  message?: string;
  online?: boolean;
  workers?: number;
  engines?: string[];
  attachments?: TutorAttachment[];
}

export function buildTutorWSUrl(base: string, token: string): string {
  const origin = normalizeServer(base);
  const wsOrigin = origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
  return `${wsOrigin}/api/v1/ai/ws?token=${encodeURIComponent(token)}`;
}

export async function fetchTutorStatus(base: string, token: string): Promise<TutorStatusResponse> {
  return request<TutorStatusResponse>(base, '/ai/status', undefined, token);
}

export async function fetchTutorSessions(
  base: string,
  token: string,
  query?: string,
): Promise<TutorSessionItem[]> {
  const q = query?.trim();
  const path = q ? `/ai/sessions?q=${encodeURIComponent(q)}` : '/ai/sessions';
  const res = await request<{ sessions: TutorSessionItem[] }>(base, path, undefined, token);
  return res.sessions ?? [];
}

export async function fetchTutorMessages(
  base: string,
  token: string,
  sessionId: string,
): Promise<TutorMessageItem[]> {
  const res = await request<{ messages: TutorMessageItem[] }>(
    base,
    `/ai/sessions/${encodeURIComponent(sessionId)}/messages`,
    undefined,
    token,
  );
  return res.messages ?? [];
}

export async function updateTutorSession(
  base: string,
  token: string,
  sessionId: string,
  patch: { title?: string; pinned?: boolean },
): Promise<TutorSessionItem> {
  const res = await request<{ session: TutorSessionItem }>(
    base,
    `/ai/sessions/${encodeURIComponent(sessionId)}`,
    patch,
    token,
    { method: 'PATCH' },
  );
  return res.session;
}

export async function deleteTutorSession(base: string, token: string, sessionId: string): Promise<void> {
  await request<{ ok: boolean }>(base, `/ai/sessions/${encodeURIComponent(sessionId)}`, undefined, token, {
    method: 'DELETE',
  });
}

export async function submitTutorFeedback(
  base: string,
  token: string,
  messageId: string,
  feedback: -1 | 0 | 1,
): Promise<void> {
  await request<{ ok: boolean }>(
    base,
    `/ai/messages/${encodeURIComponent(messageId)}/feedback`,
    { feedback },
    token,
  );
}

export async function presignTutorImageUpload(
  base: string,
  token: string,
  contentType: string,
  sizeBytes: number,
): Promise<PresignUploadResponse> {
  return request<PresignUploadResponse>(base, '/ai/uploads/presign', { contentType, sizeBytes }, token);
}

export async function fetchTutorMetrics(base: string, token: string): Promise<TutorEngineMetric[]> {
  const res = await request<{ metrics: TutorEngineMetric[] }>(base, '/ai/metrics', undefined, token);
  return res.metrics ?? [];
}

/**
 * Direct binary PUT upload of a local compressed image URI to Aliyun OSS presigned URL.
 * Uses native expo-file-system UploadTask so Android OkHttp preserves the exact signed Content-Type
 * header (avoiding fetch+Blob Content-Type mutation that triggers OSS 403 SignatureDoesNotMatch).
 */
export async function uploadImageToOSS(
  uploadUrl: string,
  localUri: string,
  contentType: string,
): Promise<void> {
  const task = new UploadTask(new File(localUri), uploadUrl, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers: { 'Content-Type': contentType },
  });
  try {
    const result = await task.uploadAsync();
    if (result.status < 200 || result.status >= 300) {
      const codeMatch = result.body?.match(/<Code>([^<]+)<\/Code>/);
      const detail = codeMatch ? ` · ${codeMatch[1]}` : '';
      throw new Error(`图片上传失败（HTTP ${result.status}${detail}）`);
    }
  } finally {
    task.release();
  }
}

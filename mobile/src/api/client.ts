import Constants from 'expo-constants';

import { ApiError } from './errors';
export { ApiError } from './errors';

export function normalizeServer(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入完整的 HTTPS 服务器地址。'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const allowLocal = Constants.expoConfig?.extra?.allowLocalApi === true;
  if (url.protocol !== 'https:' && !(allowLocal && local && url.protocol === 'http:')) {
    throw new Error('服务器必须使用 HTTPS。');
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('请只填写服务器根地址，例如 https://review.example.com。');
  }
  return url.origin;
}

export async function request<T>(base: string, path: string, body?: unknown, token?: string, options?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; signal?: AbortSignal }): Promise<T> {
  const origin = normalizeServer(base);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const abort = () => controller.abort();
  options?.signal?.addEventListener('abort', abort);
  if (options?.signal?.aborted) controller.abort();
  try {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method: options?.method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
      redirect: 'error',
    });
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new ApiError(response.status, value?.error?.code ?? 'request_failed',
      value?.error?.message ?? `服务器请求失败（${response.status}）`, value);
    if (!value) throw new Error('服务器响应格式不正确。');
    return value as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof Error && e.message === '服务器响应格式不正确。') throw e;
    throw new Error('无法连接服务器，请检查网络和服务器地址后重试。');
  } finally { clearTimeout(timeout); options?.signal?.removeEventListener('abort', abort); }
}

export async function readLegacy(base: string, code: string, deckKey: string): Promise<unknown> {
  const origin = normalizeServer(base);
  const normalized = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(normalized)) throw new Error('同步码格式不正确。');
  const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(`${origin}/api/sync/progress?code=${encodeURIComponent(normalized)}&deck_key=${encodeURIComponent(deckKey)}`, { signal: controller.signal, redirect: 'error' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? '读取旧进度失败。');
    if (!body.data) throw new Error('此同步码没有这套教材的进度。');
    return body.data;
  } catch (e) { if (e instanceof Error && e.name !== 'AbortError') throw e; throw new Error('读取旧进度超时，请重试。'); }
  finally { clearTimeout(timeout); }
}

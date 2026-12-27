import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { ApiError, normalizeServer, request } from '../api/client';
import { submitLearningReviews } from '../api/learningApi';
import { cleanupPrivateChatForScope } from '../features/privateChat/cleanup';
import { learningStore, progressStore } from '../storage/database';
import { accountScope } from '../storage/progressStore';

export type User = { id: string; email?: string; phone?: string; role?: 'parent' | 'student'; mustChangePassword: boolean };
type Session = { token: string; expiresAt: number; user: User };
type Saved = { base: string; session: Session | null };
export type Capabilities = { emailRegistration: boolean; emailRecovery: boolean; phoneRegistration: boolean };
type AuthContextValue = {
  base: string; session: Session | null; ready: boolean; busy: boolean; verified: boolean;
  error: string; notice: string; capabilities: Capabilities | null;
  configure: (base: string) => Promise<void>; refresh: () => Promise<void>;
  login: (identifier: string, password: string) => Promise<void>;
  logout: (keepPending?: boolean) => Promise<void>;
  invalidateSession: (token: string) => Promise<void>;
  challenge: (identifier: string, purpose: 'register' | 'reset' | 'bind') => Promise<string | undefined>;
  register: (identifier: string, password: string, challengeId: string, code: string) => Promise<void>;
  resetPassword: (identifier: string, password: string, challengeId: string, code: string) => Promise<void>;
  changePassword: (oldPassword: string, password: string) => Promise<void>;
  bind: (identifier: string, challengeId: string, code: string) => Promise<void>;
};
const STORAGE_KEY = 'review.account.v1';
const AuthContext = createContext<AuthContextValue | null>(null);
const DEFAULT_API_BASE =
  process.env.EXPO_PUBLIC_API_URL?.trim() ||
  (typeof Constants.expoConfig?.extra?.defaultApiUrl === 'string' ? Constants.expoConfig.extra.defaultApiUrl.trim() : '') ||
  'https://review.studynote.me';
const defaults: Saved = { base: DEFAULT_API_BASE, session: null };

function validSession(value: Session | null): boolean {
  return !!value && typeof value.token === 'string' && value.token.length > 0 && value.token.length <= 128
    && typeof value.expiresAt === 'number' && value.expiresAt * 1000 > Date.now()
    && typeof value.user?.id === 'string' && typeof value.user?.mustChangePassword === 'boolean';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useState<Saved>(defaults);
  const current = useRef(saved);
  const locked = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);

  async function persist(next: Saved) {
    const prev = current.current;
    if (
      prev.session?.user?.id &&
      (prev.base !== next.base || prev.session.user.id !== next.session?.user?.id)
    ) {
      await cleanupPrivateChatForScope(accountScope(prev.base, prev.session.user.id)).catch(() => {});
    }
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    current.current = next; setSaved(next);
  }
  async function handleFailure(e: unknown) {
    if (e instanceof ApiError && e.status === 401 && current.current.session) {
      await persist({ base: current.current.base, session: null }); setVerified(false);
    }
    setError(e instanceof Error ? e.message : '操作失败，请重试。');
  }
  async function run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(''); setNotice('');
    try { return await operation(); }
    catch (e) { await handleFailure(e).catch(() => setError('无法更新安全凭据，请重试。')); }
    finally { locked.current = false; setBusy(false); }
  }
  async function loadCapabilities(base: string) {
    const result = await request<Capabilities>(base, '/auth/capabilities'); setCapabilities(result);
  }
  async function verifySession() {
    setVerified(false);
    const value = current.current;
    if (!value.base) return;
    if (value.session) {
      if (!validSession(value.session)) {
        await persist({ base: value.base, session: null }); setVerified(false); throw new Error('登录已过期，请重新登录。');
      }
      const user = await request<User>(value.base, '/me', undefined, value.session.token);
      await persist({ ...value, session: { ...value.session, user } }); setVerified(true);
    }
    await loadCapabilities(value.base);
  }
  useEffect(() => {
    void run(async () => {
      const raw = await SecureStore.getItemAsync(STORAGE_KEY);
      if (raw) {
        const value = JSON.parse(raw) as Saved;
        const sameEnv = typeof value.base === 'string' && value.base === DEFAULT_API_BASE;
        const next: Saved = {
          base: DEFAULT_API_BASE,
          session: sameEnv && validSession(value.session) ? value.session : null,
        };
        await persist(next);
      } else {
        await persist(defaults);
      }
      await verifySession();
    }).finally(() => setReady(true));
  }, []);

  const value: AuthContextValue = {
    base: saved.base, session: saved.session, ready, busy, verified, error, notice, capabilities,
    configure: async (base) => { await run(async () => {
      if (current.current.session) throw new Error('请先退出当前账号，再更换服务器。');
      const normalized = normalizeServer(base);
      // Verify the destination before committing its address.
      await loadCapabilities(normalized); await persist({ base: normalized, session: null });
      setNotice('服务器已连接。');
    }); },
    refresh: async () => { await run(async () => { await verifySession(); setNotice('连接检查完成。'); }); },
    login: async (identifier, password) => { await run(async () => {
      const base = current.current.base;
      const session = await request<Session>(base, '/auth/login', { identifier: identifier.trim(), password });
      if (!validSession(session)) throw new Error('服务器登录响应格式不正确。');
      try { await persist({ base, session }); }
      catch (e) { await request(base, '/auth/logout', {}, session.token).catch(() => {}); throw e; }
      setVerified(true); setNotice('登录成功');
    }); },
    invalidateSession: async token => { await run(async () => {
      if (current.current.session?.token !== token) return;
      await persist({ base: current.current.base, session: null }); setVerified(false); setError('登录已失效，未同步进度已保留，请重新登录原账号。');
    }); },
    logout: async (keepPending = false) => { await run(async () => {
      const { base, session } = current.current;
      if (session) {
        if (!keepPending && await progressStore.pendingCount(accountScope(base, session.user.id)) > 0) throw new Error('还有未同步的学习进度，请先同步或选择保留本机后退出。');
        // Best-effort flush any unsynced card reviews before revoking the session token
        try {
          const outbox = await learningStore.readOutbox();
          if (outbox.length > 0) {
            await submitLearningReviews(base, session.token, outbox);
          }
        } catch {
          // Ignore network errors during best-effort flush
        }
        try { await request(base, '/auth/logout', {}, session.token); }
        catch (e) { if (!(e instanceof ApiError && e.status === 401)) throw e; }
      }
      await learningStore.clearAllUserData();
      await persist({ base, session: null }); setVerified(false); setNotice('已退出登录，本地数据已清理并还原为游客状态。');
    }); },
    challenge: (identifier, purpose) => run(async () => {
      const { base, session } = current.current;
      const result = await request<{ challengeId: string }>(base, '/auth/challenges',
        { identifier: identifier.trim(), purpose }, purpose === 'bind' ? session?.token : undefined);
      setNotice('验证码已发送，10 分钟内有效。'); return result.challengeId;
    }),
    register: async (identifier, password, challengeId, code) => { await run(async () => {
      await request(current.current.base, '/auth/register', { identifier: identifier.trim(), password, challengeId, code });
      setNotice('注册成功，请切换到登录。');
    }); },
    resetPassword: async (identifier, password, challengeId, code) => { await run(async () => {
      await request(current.current.base, '/auth/reset-password', { identifier: identifier.trim(), password, challengeId, code });
      setNotice('密码已重置，旧会话已失效，请使用新密码登录。');
    }); },
    changePassword: async (oldPassword, password) => { await run(async () => {
      const { base, session } = current.current;
      if (!session) throw new Error('请先登录。');
      await request(base, '/auth/change-password', { oldPassword, password }, session.token);
      await learningStore.clearAllUserData();
      await persist({ base, session: null }); setVerified(false); setNotice('密码已修改，请重新登录。');
    }); },
    bind: async (identifier, challengeId, code) => { await run(async () => {
      const { base, session } = current.current;
      if (!session) throw new Error('请先登录。');
      await request(base, '/me/identities', { identifier: identifier.trim(), challengeId, code }, session.token);
      await verifySession(); setNotice('邮箱已绑定，可用邮箱或手机号登录同一账号。');
    }); },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('AuthProvider missing');
  return context;
}

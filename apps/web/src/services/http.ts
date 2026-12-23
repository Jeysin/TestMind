import { getActiveLocale, type Locale } from '@/i18n/locale';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  locale?: Locale | null;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  user: SessionUser;
}

const API_BASE = (() => {
  if (typeof window === 'undefined') return '';
  const injected = (window as unknown as { __TESTMIND_API_BASE__?: string }).__TESTMIND_API_BASE__;
  if (injected) return injected.replace(/\/$/, '');
  // Umi dev server runs on 8000; the API server runs on 3000 with CORS enabled.
  if (window.location.port === '8000') return 'http://localhost:3000';
  return '';
})();

const ACCESS_TOKEN_KEY = 'tm_access_token';
const REFRESH_TOKEN_KEY = 'tm_refresh_token';
const USER_KEY = 'tm_user';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getStoredUser(): SessionUser | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as SessionUser) : null;
  } catch {
    return null;
  }
}

export function setSession(session: SessionTokens): void {
  window.localStorage.setItem(ACCESS_TOKEN_KEY, session.accessToken);
  window.localStorage.setItem(REFRESH_TOKEN_KEY, session.refreshToken);
  window.localStorage.setItem(USER_KEY, JSON.stringify(session.user));
}

export function patchStoredUser(patch: Partial<SessionUser>): void {
  if (typeof window === 'undefined') return;
  const current = getStoredUser();
  if (!current) return;
  window.localStorage.setItem(USER_KEY, JSON.stringify({ ...current, ...patch }));
}

export function clearSession(): void {
  window.localStorage.removeItem(ACCESS_TOKEN_KEY);
  window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
}

let refreshPromise: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const refreshToken = window.localStorage.getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) return false;
  if (!refreshPromise) {
    refreshPromise = fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-testmind-locale': getActiveLocale(),
      },
      body: JSON.stringify({ refreshToken }),
    })
      .then(async (response) => {
        if (!response.ok) return false;
        const data = (await response.json()) as SessionTokens;
        setSession(data);
        return true;
      })
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
}

function parsePayload(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function safeFetch(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new ApiError(
      'NETWORK_ERROR',
      getActiveLocale() === 'en-US'
        ? 'Network connection failed. Check your network or service status and try again'
        : '网络连接失败，请检查网络或服务状态后重试',
      0,
    );
  }
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { skipAuth, headers, ...init } = options;
  const token = getAccessToken();
  const requestHeaders = new Headers(headers);
  requestHeaders.set('x-testmind-locale', getActiveLocale());
  if (!requestHeaders.has('content-type') && init.body) {
    requestHeaders.set('content-type', 'application/json');
  }
  if (token && !skipAuth) {
    requestHeaders.set('authorization', `Bearer ${token}`);
  }

  let response = await safeFetch(`${API_BASE}/api${path}`, { ...init, headers: requestHeaders });

  if (response.status === 401 && !skipAuth) {
    const refreshed = await refreshSession();
    if (refreshed) {
      const newToken = getAccessToken();
      if (newToken) {
        requestHeaders.set('authorization', `Bearer ${newToken}`);
      }
      response = await safeFetch(`${API_BASE}/api${path}`, { ...init, headers: requestHeaders });
    } else {
      clearSession();
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
        window.location.assign('/login');
      }
    }
  }

  const text = await response.text();
  const payload = parsePayload(text);

  if (!response.ok) {
    const errorPayload = (
      payload as { error?: { code?: string; message?: string; details?: unknown } } | undefined
    )?.error;
    throw new ApiError(
      errorPayload?.code ?? 'REQUEST_FAILED',
      errorPayload?.message ??
        (getActiveLocale() === 'en-US'
          ? `Request failed (HTTP ${response.status})`
          : `请求失败（HTTP ${response.status}）`),
      response.status,
      errorPayload?.details,
    );
  }

  return payload as T;
}

export async function apiFetchBlob(path: string): Promise<Blob> {
  const token = getAccessToken();
  const response = await safeFetch(`${API_BASE}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new Error(`请求失败（HTTP ${response.status}）`);
  }
  return response.blob();
}

export async function apiDownload(path: string): Promise<string> {
  const token = getAccessToken();
  const response = await safeFetch(`${API_BASE}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    throw new Error(`下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const extension = (response.headers.get('content-type') ?? '').includes('yaml') ? 'yaml' : 'json';
  const filename = match?.[1] ?? `testmind-export.${extension}`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return filename;
}

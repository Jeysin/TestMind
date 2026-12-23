import { createContext, type ReactNode, useContext, useEffect, useSyncExternalStore } from 'react';
import { apiRequest } from '@/services/http';
import {
  DEFAULT_LOCALE,
  detectBrowserLocale,
  formatDate,
  formatDateTime,
  formatNumber,
  getLocaleTag,
  LOCALE_LABELS,
  type Locale,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
  setActiveLocale,
} from './locale';
import { enUS } from './messages/en-US';

export {
  DEFAULT_LOCALE,
  detectBrowserLocale,
  formatDate,
  formatDateTime,
  formatNumber,
  getLocaleTag,
  LOCALE_LABELS,
  type Locale,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
};

const catalogs: Record<Locale, Record<string, string>> = {
  'zh-CN': {},
  'en-US': enUS,
};

interface I18nState {
  locale: Locale;
  instanceDefaultLocale: Locale;
}

let state: I18nState = {
  locale: detectBrowserLocale() ?? DEFAULT_LOCALE,
  instanceDefaultLocale: DEFAULT_LOCALE,
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function syncSideEffects() {
  setActiveLocale(state.locale);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = state.locale;
  }
}

syncSideEffects();

function readStoredUserLocale(): Locale | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('tm_user');
    if (!raw) return null;
    const user = JSON.parse(raw) as { locale?: unknown };
    return normalizeLocale(user.locale);
  } catch {
    return null;
  }
}

export function getLocale(): Locale {
  return state.locale;
}

export function getInstanceDefaultLocale(): Locale {
  return state.instanceDefaultLocale;
}

export function setLocale(locale: Locale): void {
  const next = resolveLocale(locale);
  if (next === state.locale) return;
  state = { ...state, locale: next };
  syncSideEffects();
  emit();
}

export function setInstanceDefaultLocale(locale: unknown): void {
  const next = resolveLocale(locale);
  if (next === state.instanceDefaultLocale) return;
  state = { ...state, instanceDefaultLocale: next };
  emit();
}

/**
 * Applies the effective UI language for the current user.
 * Priority: user preference > browser language > instance default.
 */
export function applyPreferredLocale(userLocale?: unknown, instanceDefault?: unknown): void {
  const resolvedDefault = resolveLocale(instanceDefault ?? state.instanceDefaultLocale);
  const next =
    normalizeLocale(userLocale) ?? detectBrowserLocale() ?? resolvedDefault ?? DEFAULT_LOCALE;
  if (next === state.locale && resolvedDefault === state.instanceDefaultLocale) return;
  state = { locale: next, instanceDefaultLocale: resolvedDefault };
  syncSideEffects();
  emit();
}

/** Applies a user's saved UI language (e.g. after login or profile update). */
export function syncUserLocale(userLocale: unknown): void {
  applyPreferredLocale(userLocale, state.instanceDefaultLocale);
}

export function translate(locale: Locale, key: string, vars?: Record<string, unknown>): string {
  const template = catalogs[locale][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    vars[name] === undefined || vars[name] === null ? `{${name}}` : String(vars[name]),
  );
}

export function t(key: string, vars?: Record<string, unknown>): string {
  return translate(state.locale, key, vars);
}

export interface I18nContextValue {
  locale: Locale;
  instanceDefaultLocale: Locale;
  t: (key: string, vars?: Record<string, unknown>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  instanceDefaultLocale: DEFAULT_LOCALE,
  t: (key, vars) => translate(DEFAULT_LOCALE, key, vars),
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useI18n(): I18nContextValue {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
  return {
    locale: snapshot.locale,
    instanceDefaultLocale: snapshot.instanceDefaultLocale,
    t: (key, vars) => translate(snapshot.locale, key, vars),
  };
}

/**
 * Resolves the user's UI language after loading instance metadata and the stored session user.
 * Provider state changes notify all useI18n() consumers.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const value = useI18n();
  useEffect(() => {
    let cancelled = false;
    const storedLocale = readStoredUserLocale();
    apiRequest<{ defaultLocale?: string }>('/meta', { skipAuth: true })
      .then((meta) => {
        if (cancelled) return;
        applyPreferredLocale(storedLocale, meta.defaultLocale);
      })
      .catch(() => {
        if (cancelled) return;
        applyPreferredLocale(storedLocale, state.instanceDefaultLocale);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18nContext(): I18nContextValue {
  return useContext(I18nContext);
}

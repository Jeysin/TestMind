export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = 'zh-CN';

/**
 * Normalizes a user-provided locale tag (e.g. "en", "en_US", "zh-Hans-CN") to a supported locale.
 * Returns null when the tag cannot be matched so callers can apply their own fallback chain.
 */
export function normalizeLocale(value: unknown): SupportedLocale | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return null;
  if (raw === 'zh' || raw.startsWith('zh-')) return 'zh-CN';
  if (raw === 'en' || raw.startsWith('en-')) return 'en-US';
  return null;
}

/** Resolves a locale with an explicit fallback (defaults to Simplified Chinese). */
export function resolveLocale(
  value: unknown,
  fallback: SupportedLocale = DEFAULT_LOCALE,
): SupportedLocale {
  return normalizeLocale(value) ?? normalizeLocale(fallback) ?? DEFAULT_LOCALE;
}

/**
 * Picks the best supported locale from an Accept-Language header (browser or HTTP header).
 * q-values are respected; returns null when nothing matches.
 */
export function matchAcceptLanguage(header: string | undefined | null): SupportedLocale | null {
  if (!header) return null;
  const entries = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const qParam = params.find((param) => param.trim().startsWith('q='));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag: tag?.trim() ?? '', q: Number.isFinite(q) ? q : 1, index };
    })
    .filter((item) => item.tag && item.tag !== '*')
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const entry of entries) {
    const matched = normalizeLocale(entry.tag);
    if (matched) return matched;
  }
  return null;
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export type OutputLocale = 'zh-CN' | 'en-US';

export const OUTPUT_LOCALES: readonly OutputLocale[] = ['zh-CN', 'en-US'];

export function normalizeOutputLocale(value: unknown): OutputLocale {
  if (typeof value === 'string') {
    const raw = value.trim().toLowerCase().replace(/_/g, '-');
    if (raw === 'en' || raw.startsWith('en-')) return 'en-US';
  }
  return 'zh-CN';
}

const LOCALE_NAMES: Record<OutputLocale, string> = {
  'zh-CN': 'Simplified Chinese (简体中文)',
  'en-US': 'English',
};

export function localeDisplayName(locale?: OutputLocale | string | null): string {
  return LOCALE_NAMES[normalizeOutputLocale(locale)];
}

/**
 * Prompt rule that controls the language of human-readable generated content while keeping
 * technical identifiers (paths, methods, field names, enum values, locators) untouched.
 */
export function languageRule(locale?: OutputLocale | string | null): string {
  const name = localeDisplayName(locale);
  return `Output language: ${name}. Write ALL human-readable natural-language text (such as names, titles, descriptions, summaries, notes, rationales, step descriptions, explanations and suggestions) in ${name}. Do NOT translate or alter technical content: endpoint paths, HTTP methods, endpointRefs, parameter/field names, JSON keys, URL paths, code snippets, status codes, enum values, scenario identifiers, required schema keys, or UI locator values copied from snapshots must remain exactly as given.`;
}

/** Small helper to pick a localized string for deterministic fallbacks. */
export function pickLocale(
  locale: OutputLocale | string | null | undefined,
  zh: string,
  en: string,
): string {
  return normalizeOutputLocale(locale) === 'en-US' ? en : zh;
}

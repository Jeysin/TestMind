import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  matchAcceptLanguage,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
} from './locale';

describe('locale helpers', () => {
  it('supports zh-CN and en-US by default', () => {
    expect([...SUPPORTED_LOCALES]).toEqual(['zh-CN', 'en-US']);
    expect(DEFAULT_LOCALE).toBe('zh-CN');
  });

  it('normalizes common locale tags', () => {
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('en')).toBe('en-US');
    expect(normalizeLocale('en_GB')).toBe('en-US');
    expect(normalizeLocale('fr-FR')).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });

  it('resolves with instance fallback and defaults to Simplified Chinese', () => {
    expect(resolveLocale('en-US')).toBe('en-US');
    expect(resolveLocale(null, 'en-US')).toBe('en-US');
    expect(resolveLocale('fr', 'en-US')).toBe('en-US');
    expect(resolveLocale(undefined, 'invalid' as never)).toBe('zh-CN');
  });

  it('matches Accept-Language with q-values in order', () => {
    expect(matchAcceptLanguage('zh-CN,zh;q=0.9,en;q=0.8')).toBe('zh-CN');
    expect(matchAcceptLanguage('en;q=0.5,zh;q=0.9')).toBe('zh-CN');
    expect(matchAcceptLanguage('fr-FR,en;q=0.7')).toBe('en-US');
    expect(matchAcceptLanguage('fr-FR,de;q=0.8')).toBeNull();
    expect(matchAcceptLanguage(undefined)).toBeNull();
  });

  it('detects supported locale strings', () => {
    expect(isSupportedLocale('en-US')).toBe(true);
    expect(isSupportedLocale('en')).toBe(false);
  });
});

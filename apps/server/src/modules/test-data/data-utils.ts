import { createHash } from 'node:crypto';

export function maskResolvedValue(value: string, sensitive = false): string {
  if (sensitive) return '***';
  if (!value) return '';
  if (value.length <= 4) return '****';
  if (value.length <= 8) return `${value.slice(0, 1)}***${value.slice(-1)}`;
  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}

export function sanitizeErrorMessage(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      message = message.split(secret).join('***');
    }
  }
  message = message
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgres://***')
    .replace(/mysql:\/\/[^\s"']+/gi, 'mysql://***')
    .replace(/(password|passwd|secret|token)\s*[:=]\s*[^\s,;]+/gi, '$1=***');
  return message.slice(0, 500);
}

export function hashCacheKey(input: unknown): string {
  return createHash('sha1')
    .update(JSON.stringify(input ?? null))
    .digest('hex');
}

export function getByPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  const normalized = path.replace(/^\$\.?/, '');
  if (!normalized) return value;
  const segments = normalized.split('.').filter(Boolean);
  let current: unknown = value;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    const arrayMatch = /^([A-Za-z0-9_$-]+)\[(\d+)\]$/.exec(segment);
    if (arrayMatch) {
      const key = arrayMatch[1];
      const index = Number(arrayMatch[2]);
      const container = current as Record<string, unknown>;
      const list = container[key];
      current = Array.isArray(list) ? list[index] : undefined;
      continue;
    }
    if (Array.isArray(current)) {
      const index = Number(segment);
      current = Number.isInteger(index) ? current[index] : undefined;
      continue;
    }
    if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

export function stringifyResolved(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function validateResolvedValue(
  value: string,
  validation: Record<string, unknown>,
): { ok: boolean; reason?: string } {
  if (validation.nonEmpty === true && value.trim() === '') {
    return { ok: false, reason: '值为空' };
  }
  if (validation.type === 'number' && (value.trim() === '' || Number.isNaN(Number(value)))) {
    return { ok: false, reason: '值不是数字' };
  }
  if (validation.type === 'string' && typeof value !== 'string') {
    return { ok: false, reason: '值不是字符串' };
  }
  if (typeof validation.maxLength === 'number' && value.length > validation.maxLength) {
    return { ok: false, reason: `值长度超过 ${validation.maxLength}` };
  }
  if (typeof validation.regex === 'string' && validation.regex) {
    try {
      if (!new RegExp(validation.regex).test(value)) {
        return { ok: false, reason: '值不匹配校验正则' };
      }
    } catch {
      return { ok: false, reason: '校验正则无效' };
    }
  }
  return { ok: true };
}

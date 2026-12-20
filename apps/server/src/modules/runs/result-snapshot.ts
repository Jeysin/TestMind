function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compactValue(value: unknown, artifactKey: string | undefined, maxFieldBytes: number) {
  const serialized = safeStringify(value);
  if (serialized.length <= maxFieldBytes) return value;
  return {
    __truncated: true,
    bytes: serialized.length,
    ...(artifactKey ? { artifactKey } : {}),
    preview: serialized.slice(0, 4096),
  };
}

/**
 * 大结果对象存储化：完整快照已上传对象存储（artifactKey），
 * 数据库仅保留结构化摘要与小字段，超大字段替换为截断标记 + 预览，避免 jsonb 行膨胀。
 */
export function compactResultSnapshot(
  value: unknown,
  artifactKey?: string,
  options: { maxTotalBytes?: number; maxFieldBytes?: number } = {},
): Record<string, unknown> {
  const maxTotalBytes = options.maxTotalBytes ?? 256 * 1024;
  const maxFieldBytes = options.maxFieldBytes ?? 32 * 1024;
  const serialized = safeStringify(value);
  if (serialized.length <= maxTotalBytes) {
    return (isPlainObject(value) ? value : { value }) as Record<string, unknown>;
  }
  if (!isPlainObject(value)) {
    return compactValue(value, artifactKey, maxFieldBytes) as Record<string, unknown>;
  }
  const compacted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    compacted[key] = compactValue(item, artifactKey, maxFieldBytes);
  }
  compacted.__truncated = true;
  compacted.__bytes = serialized.length;
  if (artifactKey) compacted.__artifactKey = artifactKey;
  return compacted;
}

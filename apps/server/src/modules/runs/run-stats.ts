export interface EndpointRef {
  method: string;
  path: string;
}

export interface AssertionLike {
  type?: string;
  passed?: boolean;
  message?: string;
}

export interface FailureSource {
  assertionResults?: AssertionLike[];
  error?: string | null;
}

export function normalizeEndpointPath(path: string): string {
  return (
    `/${path}`
      .replace(/\/+/g, '/')
      .replace(/\{[^}]+\}/g, '{}')
      .replace(/:[A-Za-z0-9_]+/g, '{}')
      .replace(/\/$/, '') || '/'
  );
}

export function endpointKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${normalizeEndpointPath(path)}`;
}

export function parseEndpointRef(ref: string): { method: string; path: string } | null {
  const match = /^\s*([A-Za-z]+)\s+(.+?)\s*$/.exec(ref);
  if (!match) return null;
  const path = match[2].trim().replace(/\/+$/, '') || '/';
  return { method: match[1].toUpperCase(), path };
}

export function computeEndpointCoverage(
  executed: EndpointRef[],
  allEndpoints: EndpointRef[],
): { covered: number; total: number; ratio: number; uncovered: string[] } {
  const coveredKeys = new Set(executed.map((item) => endpointKey(item.method, item.path)));
  const allKeys = new Set(allEndpoints.map((item) => endpointKey(item.method, item.path)));
  const covered = [...allKeys].filter((key) => coveredKeys.has(key)).length;
  const total = allKeys.size;
  const uncovered = [...allKeys].filter((key) => !coveredKeys.has(key));
  return {
    covered,
    total,
    ratio: total > 0 ? Number((covered / total).toFixed(4)) : 0,
    uncovered,
  };
}

export function buildFailureReasons(
  entries: FailureSource[],
  limit = 8,
): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.error) {
      const reason = `error: ${entry.error}`.slice(0, 200);
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    for (const assertion of entry.assertionResults ?? []) {
      if (assertion.passed === false) {
        const reason = assertion.message ?? `assertion failed (${assertion.type ?? 'unknown'})`;
        counts.set(reason.slice(0, 200), (counts.get(reason) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export function computePassRate(passed: number, completed: number, blocked = 0): number {
  const executed = Math.max(0, completed - blocked);
  if (executed <= 0) return 0;
  return Number((passed / executed).toFixed(4));
}

export function buildBlockedReasonSummary(
  entries: Array<{ code?: string; message?: string }>,
): Array<{ code: string; message: string; count: number }> {
  const map = new Map<string, { code: string; message: string; count: number }>();
  for (const entry of entries) {
    const code = entry.code ?? 'unknown';
    const existing = map.get(code);
    if (existing) {
      existing.count += 1;
      continue;
    }
    map.set(code, { code, message: entry.message ?? code, count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

export function summarizeAssertions(assertionResults: AssertionLike[] | undefined): {
  total: number;
  passed: number;
  failed: number;
} {
  const list = assertionResults ?? [];
  const passed = list.filter((item) => item.passed === true).length;
  return { total: list.length, passed, failed: list.length - passed };
}

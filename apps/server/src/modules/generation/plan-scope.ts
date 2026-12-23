import { endpointKey, parseEndpointRef } from '../runs/run-stats';

export { parseEndpointRef };

export interface PlanScopeLike {
  endpoints?: string[] | null;
  excluded?: string[] | null;
}

function refKey(ref: string): string | null {
  const parsed = parseEndpointRef(ref);
  if (!parsed) return null;
  return endpointKey(parsed.method, parsed.path);
}

export function filterEndpointsByPlanScope<T extends { method: string; path: string }>(
  endpoints: T[],
  scope?: PlanScopeLike | null,
): T[] {
  if (!scope) return endpoints;
  const excluded = new Set(
    (scope.excluded ?? []).map(refKey).filter((key): key is string => Boolean(key)),
  );
  const rawIncluded = (scope.endpoints ?? []).map((item) => item.trim()).filter(Boolean);
  const included = new Set(rawIncluded.map(refKey).filter((key): key is string => Boolean(key)));
  return endpoints.filter((endpoint) => {
    const key = endpointKey(endpoint.method, endpoint.path);
    if (excluded.has(key)) return false;
    if (rawIncluded.length > 0 && !included.has(key)) return false;
    return true;
  });
}

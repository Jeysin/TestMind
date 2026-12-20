import type { SystemModelLike } from './types';

export interface SystemContextEndpoint {
  method: string;
  path: string;
  operationId?: string | null;
  summary?: string | null;
  tags: string[];
  parameters: unknown;
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode: number;
  requiresAuth: boolean;
  riskLevel: string;
}

export interface SystemContext {
  title: string;
  version: string;
  summary: string;
  riskProfile: { high: number; medium: number; low: number };
  flows: Array<{ name: string; description: string; endpointRefs: string[]; riskLevel: string }>;
  endpoints: SystemContextEndpoint[];
  schemas: Record<string, unknown>;
}

export interface ContextOptions {
  maxEndpoints?: number;
  maxSchemas?: number;
  endpointRefs?: string[];
}

function collectRefs(value: unknown, refs: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, refs);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === 'string' && record.$ref.includes('/schemas/')) {
    refs.add(record.$ref.split('/').pop() as string);
  }
  for (const item of Object.values(record)) collectRefs(item, refs);
}

/**
 * Builds a trimmed system context for prompts:
 * keeps only relevant endpoints, referenced schemas and flows within token budget.
 */
export function buildSystemContext(
  model: SystemModelLike,
  options: ContextOptions = {},
): SystemContext {
  const maxEndpoints = options.maxEndpoints ?? 60;
  const maxSchemas = options.maxSchemas ?? 40;
  let endpoints = model.endpoints;
  if (options.endpointRefs?.length) {
    const wanted = new Set(options.endpointRefs.map((item) => item.toUpperCase()));
    endpoints = endpoints.filter((endpoint) =>
      wanted.has(`${endpoint.method} ${endpoint.path}`.toUpperCase()),
    );
  }
  endpoints = endpoints.slice(0, maxEndpoints);

  const refs = new Set<string>();
  for (const endpoint of endpoints) {
    collectRefs(endpoint.requestSchema, refs);
    collectRefs(endpoint.responseSchema, refs);
  }
  const schemas: Record<string, unknown> = {};
  for (const name of [...refs].slice(0, maxSchemas)) {
    if (model.schemas[name]) {
      schemas[name] = model.schemas[name];
    }
  }
  const endpointKeys = new Set(endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`));
  const flows = model.flows.filter(
    (flow) =>
      flow.endpointRefs.length === 0 || flow.endpointRefs.some((ref) => endpointKeys.has(ref)),
  );

  return {
    title: model.title,
    version: model.version,
    summary: model.summary,
    riskProfile: model.riskProfile,
    flows,
    endpoints,
    schemas,
  };
}

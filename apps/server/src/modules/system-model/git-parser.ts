import {
  classifyRisk,
  type NormalizedEndpoint,
  type NormalizedFlow,
  type RiskLevel,
} from '@testmind/core';

export interface RepoFile {
  path: string;
  content: string;
}

const METHOD_MAP: Record<string, string> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
};

function normalizePath(rawPath: string): string {
  let path = rawPath.trim();
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
  path = path.replace(/\/+/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path;
}

function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
}

function toEndpoint(method: string, rawPath: string, operationId?: string): NormalizedEndpoint {
  const path = normalizePath(rawPath);
  const tags = path.split('/').filter(Boolean).slice(0, 1);
  const successCode = method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200;
  return {
    method: method as NormalizedEndpoint['method'],
    path,
    operationId,
    summary: operationId ? `${method} ${path} (${operationId})` : `${method} ${path}`,
    tags: tags.length > 0 ? tags : ['default'],
    parameters: pathParamNames(path).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    successCode,
    requiresAuth: false,
    source: 'git',
    riskLevel: classifyRisk(method, path),
  };
}

/**
 * Lightweight repository route extractor (adapter interface for future tree-sitter parsers).
 * Supports Express/Fastify style, NestJS decorators and FastAPI decorators.
 */
export function parseRoutesFromFiles(files: RepoFile[]): NormalizedEndpoint[] {
  const found = new Map<string, NormalizedEndpoint>();

  const add = (method: string, path: string, operationId?: string) => {
    const endpoint = toEndpoint(method, path, operationId);
    const key = `${endpoint.method} ${endpoint.path}`;
    if (!found.has(key)) {
      found.set(key, endpoint);
    }
  };

  for (const file of files) {
    const content = file.content;
    const fileLabel = file.path;

    // Express / Fastify style: app.get('/path', handler) or router.post(...)
    const expressRegex =
      /\b(?:app|router|server|fastify)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
    let match = expressRegex.exec(content);
    while (match) {
      add(METHOD_MAP[match[1]], match[2], `${fileLabel}`);
      match = expressRegex.exec(content);
    }

    // Object-literal route tables: { method: 'GET', path: '/todos', handler: ... }
    const objectRouteRegex =
      /\{\s*method:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*path:\s*['"]([^'"]+)['"]/g;
    match = objectRouteRegex.exec(content);
    while (match) {
      add(match[1], match[2], fileLabel);
      match = objectRouteRegex.exec(content);
    }

    // Python FastAPI style: @app.get("/path") / @router.post("/path")
    const fastApiRegex = /@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
    match = fastApiRegex.exec(content);
    while (match) {
      add(METHOD_MAP[match[1]], match[2], `${fileLabel}`);
      match = fastApiRegex.exec(content);
    }

    // NestJS decorators: @Controller('todos') + @Get(':id')
    const controllerMatch = /@Controller\(\s*['"]([^'"]*)['"]\s*\)/.exec(content);
    if (controllerMatch) {
      const prefix = controllerMatch[1] ?? '';
      const nestRegex = /@(Get|Post|Put|Patch|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)/g;
      match = nestRegex.exec(content);
      while (match) {
        const method = match[1].toUpperCase();
        const subPath = match[2] ?? '';
        const combined =
          `${prefix ? `/${prefix.replace(/^\/+/, '')}` : ''}${subPath ? `/${subPath.replace(/^\/+/, '')}` : ''}` ||
          '/';
        add(method, combined, `${fileLabel}`);
        match = nestRegex.exec(content);
      }
    }
  }

  return [...found.values()];
}

function maxRisk(levels: RiskLevel[]): RiskLevel {
  if (levels.includes('high')) return 'high';
  if (levels.includes('medium')) return 'medium';
  return 'low';
}

export function buildFlowsFromEndpoints(endpoints: NormalizedEndpoint[]): NormalizedFlow[] {
  const groups = new Map<string, NormalizedEndpoint[]>();
  for (const endpoint of endpoints) {
    const name = endpoint.tags[0] ?? endpoint.path.split('/').filter(Boolean)[0] ?? 'default';
    const list = groups.get(name) ?? [];
    list.push(endpoint);
    groups.set(name, list);
  }
  return [...groups.entries()].map(([name, items]) => ({
    name,
    description: `${name} 相关接口：${items.map((item) => `${item.method} ${item.path}`).join('、')}`,
    endpointRefs: items.map((item) => `${item.method} ${item.path}`),
    riskLevel: maxRisk(items.map((item) => item.riskLevel)),
  }));
}

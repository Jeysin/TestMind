import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SystemModelLike } from '@testmind/ai';
import {
  type ApiAssertion,
  caseSignature,
  type GeneratedApiCase,
  resolveSchema,
} from '@testmind/core';

export interface SandboxResult {
  passed: boolean;
  status?: number;
  reason?: string;
}

function seedForResource(resource: string): Record<string, unknown> {
  if (resource === 'todos') {
    return { id: '1', title: 'Sample todo', status: 'open', priority: 3 };
  }
  if (resource === 'books') {
    return { id: '1', title: 'Sample book', author: 'TestMind', price: 0 };
  }
  if (resource === 'orders') {
    return { id: '1', bookId: '1', quantity: 1 };
  }
  return { id: '1', name: resource };
}

function typeMatches(value: unknown, expectedType: string): boolean {
  if (expectedType === 'integer') return Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return value !== null && typeof value === 'object';
  return true;
}

function validateBody(
  schemas: Record<string, unknown>,
  requestSchema: unknown,
  body: unknown,
): string[] {
  const schema = resolveSchema(schemas, requestSchema);
  if (!schema || typeof schema !== 'object') return [];
  const errors: string[] = [];
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  for (const field of Array.isArray(schema.required) ? schema.required.map(String) : []) {
    if (!(field in record)) errors.push(`missing ${field}`);
  }
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  for (const [field, rawProp] of Object.entries(properties)) {
    if (!(field in record)) continue;
    const prop = resolveSchema(schemas, rawProp) as Record<string, unknown> | undefined;
    if (!prop) continue;
    const value = record[field];
    if (prop.type && !typeMatches(value, String(prop.type))) {
      errors.push(`invalid type for ${field}`);
      continue;
    }
    if (Array.isArray(prop.enum) && !prop.enum.includes(value)) {
      errors.push(`invalid enum value for ${field}`);
    }
    if (
      typeof prop.minLength === 'number' &&
      typeof value === 'string' &&
      value.length < prop.minLength
    ) {
      errors.push(`too short for ${field}`);
    }
    if (typeof prop.minimum === 'number' && typeof value === 'number' && value < prop.minimum) {
      errors.push(`below minimum for ${field}`);
    }
  }
  return errors;
}

function substitute(value: unknown, variables: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, name: string) => {
      return variables[name] ?? 'sample';
    });
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, variables));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = substitute(item, variables);
    }
    return result;
  }
  return value;
}

function getJsonPath(body: unknown, path: string): unknown {
  if (path === '$') return body;
  const keys = path
    .replace(/^\$\.?/, '')
    .split('.')
    .filter(Boolean);
  let current: unknown = body;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      current = current[Number(key)];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return current;
}

function evaluateAssertions(
  assertions: ApiAssertion[],
  status: number,
  body: unknown,
  headers: Headers,
  durationMs: number,
): { passed: boolean; reason?: string } {
  for (const assertion of assertions) {
    if (assertion.type === 'status') {
      if (status !== assertion.expected) {
        return { passed: false, reason: `expected status ${assertion.expected}, got ${status}` };
      }
    } else if (assertion.type === 'jsonType') {
      const value = getJsonPath(body, String(assertion.path ?? '$'));
      const ok =
        assertion.expected === 'array'
          ? Array.isArray(value)
          : assertion.expected === 'object'
            ? value !== null && typeof value === 'object'
            : typeof value === assertion.expected;
      if (!ok) {
        return { passed: false, reason: `expected ${assertion.expected} at ${assertion.path}` };
      }
    } else if (assertion.type === 'jsonRequired') {
      const value = getJsonPath(body, String(assertion.path ?? '$'));
      if (value === null || typeof value !== 'object') {
        return { passed: false, reason: `expected object at ${assertion.path}` };
      }
      for (const field of assertion.fields ?? []) {
        if (!(field in (value as Record<string, unknown>))) {
          return { passed: false, reason: `missing field ${field}` };
        }
      }
    } else if (assertion.type === 'jsonField') {
      const value = getJsonPath(body, String(assertion.path ?? ''));
      if (assertion.exists !== false && value === undefined) {
        return { passed: false, reason: `missing ${assertion.path}` };
      }
    } else if (assertion.type === 'header') {
      const value = headers.get(String(assertion.path ?? ''));
      if (!value) return { passed: false, reason: `missing header ${assertion.path}` };
    } else if (assertion.type === 'responseTime') {
      if (typeof assertion.expected === 'number' && durationMs > assertion.expected) {
        return {
          passed: false,
          reason: `response time ${durationMs}ms exceeds ${assertion.expected}ms`,
        };
      }
    }
  }
  return { passed: true };
}

export async function runCasesInSandbox(
  model: SystemModelLike,
  cases: GeneratedApiCase[],
): Promise<Map<string, SandboxResult>> {
  const schemas = model.schemas ?? {};
  const endpoints = model.endpoints;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      body = undefined;
    }

    const endpoint = endpoints.find((item) => {
      if (item.method.toUpperCase() !== method) return false;
      const pattern = new RegExp(`^${item.path.replace(/\{[^}]+\}/g, '[^/]+')}$`);
      return pattern.test(url.pathname);
    });

    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };

    if (!endpoint) return send(404, { error: 'route not found' });

    if (endpoint.requiresAuth) {
      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ')) return send(401, { error: 'unauthorized' });
    }

    if (url.pathname === '/health' && method === 'GET') {
      return send(200, { status: 'ok' });
    }

    const segments = url.pathname.split('/').filter(Boolean);

    if (method === 'POST' && segments[segments.length - 1] === 'login') {
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateBody(schemas, endpoint.requestSchema, body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(200, { token: 'mock-token' });
    }

    const resource = segments[0] ?? 'resource';
    const itemId = segments[1];
    const isCompleteAction =
      method === 'POST' && segments.length >= 3 && segments[2] === 'complete';
    const seed = seedForResource(resource);

    if (isCompleteAction) {
      return itemId === '1'
        ? send(200, { ...seed, status: 'done' })
        : send(404, { error: 'not found' });
    }

    if (method === 'GET' && !itemId) {
      const statusQuery = url.searchParams.get('status');
      if (statusQuery) return send(200, [{ ...seed, status: statusQuery }]);
      return send(200, [seed]);
    }
    if (method === 'GET' && itemId) {
      return itemId === '1' ? send(200, seed) : send(404, { error: 'not found' });
    }
    if (method === 'POST') {
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateBody(schemas, endpoint.requestSchema, body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(201, { ...seed, id: '2', ...(body as Record<string, unknown> | undefined) });
    }
    if (method === 'PATCH' || method === 'PUT') {
      if (itemId !== '1') return send(404, { error: 'not found' });
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateBody(schemas, endpoint.requestSchema, body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(200, { ...seed, ...(body as Record<string, unknown> | undefined) });
    }
    if (method === 'DELETE') {
      return itemId === '1' ? send(204) : send(404, { error: 'not found' });
    }
    return send(405, { error: 'method not allowed' });
  });

  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const results = new Map<string, SandboxResult>();

  try {
    for (const testCase of cases) {
      const signature = caseSignature(testCase);
      const endpoint = endpoints.find(
        (item) =>
          item.method.toUpperCase() === testCase.method.toUpperCase() &&
          item.path === testCase.path,
      );
      if (!endpoint) {
        results.set(signature, { passed: false, reason: 'endpoint not found' });
        continue;
      }
      const variables: Record<string, string> = {};
      for (const variable of testCase.variables ?? []) {
        variables[variable.name] = variable.example ?? 'sample';
      }
      let path = testCase.path;
      for (const [key, value] of Object.entries(testCase.request?.pathParams ?? {})) {
        path = path.replace(`{${key}}`, encodeURIComponent(String(substitute(value, variables))));
      }
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(testCase.request?.query ?? {})) {
        query.set(key, String(substitute(value, variables)));
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(testCase.request?.headers ?? {})) {
        headers[key] = String(substitute(value, variables));
      }
      const methodAllowsBody = !['GET', 'HEAD'].includes(testCase.method.toUpperCase());
      const body =
        methodAllowsBody && testCase.request?.body !== undefined
          ? substitute(testCase.request.body, variables)
          : undefined;
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (endpoint.requiresAuth && testCase.request?.auth !== false) {
        headers.authorization = 'Bearer mock-token';
      }
      const startedAt = Date.now();
      try {
        const response = await fetch(
          `${baseUrl}${path}${query.size > 0 ? `?${query.toString()}` : ''}`,
          {
            method: testCase.method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
          },
        );
        const durationMs = Date.now() - startedAt;
        const text = await response.text();
        let responseBody: unknown;
        try {
          responseBody = text ? JSON.parse(text) : undefined;
        } catch {
          responseBody = text;
        }
        const evaluation = evaluateAssertions(
          testCase.assertions ?? [],
          response.status,
          responseBody,
          response.headers,
          durationMs,
        );
        results.set(signature, {
          passed: evaluation.passed,
          status: response.status,
          reason: evaluation.reason,
        });
      } catch (error) {
        results.set(signature, {
          passed: false,
          reason: `sandbox request failed: ${(error as Error).message}`,
        });
      }
    }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  return results;
}

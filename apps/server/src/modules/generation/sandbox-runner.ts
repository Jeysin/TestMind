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
  /** 预检结果仅供参考，不代表用例无效。 */
  advisory: true;
}

interface SandboxEndpoint {
  method: string;
  path: string;
  parameters?: unknown;
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode?: number;
  requiresAuth?: boolean;
  tags?: string[];
  summary?: string | null;
}

const SUCCESS_SCENARIOS = new Set(['positive', 'boundary', 'idempotency']);
const NOT_FOUND_SENTINEL =
  /^(0+|999+|9999+|99999+|999999+|non-?existent|not[-_]?found|missing|invalid|does-not-exist|n\/a)$/i;

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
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
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of required) {
    const name = String(field);
    if (!(name in record)) errors.push(`missing ${name}`);
  }
  const properties = recordOf(schema.properties) ?? {};
  for (const [field, rawProp] of Object.entries(properties)) {
    if (!(field in record)) continue;
    const prop = resolveSchema(schemas, rawProp);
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

function mockValueFromSchema(
  schemas: Record<string, unknown>,
  rawSchema: unknown,
  depth = 0,
): unknown {
  if (depth > 4) return null;
  const schema = resolveSchema(schemas, rawSchema);
  if (!schema) return undefined;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  const type = Array.isArray(schema.type) ? String(schema.type[0]) : schema.type;
  switch (type) {
    case 'string': {
      const format = typeof schema.format === 'string' ? schema.format : '';
      if (format === 'date') return '2026-01-01';
      if (format === 'date-time') return '2026-01-01T00:00:00Z';
      if (format === 'email') return 'demo@example.com';
      return typeof schema.minLength === 'number' && schema.minLength > 6
        ? 'sample-value'
        : 'sample';
    }
    case 'integer':
    case 'number':
      return typeof schema.minimum === 'number' ? schema.minimum : 1;
    case 'boolean':
      return true;
    case 'array': {
      const item = mockValueFromSchema(schemas, schema.items, depth + 1);
      return [item === undefined ? 'sample' : item];
    }
    case 'object': {
      const properties = recordOf(schema.properties) ?? {};
      const result: Record<string, unknown> = {};
      let count = 0;
      for (const [key, property] of Object.entries(properties)) {
        if (count >= 30) break;
        const value = mockValueFromSchema(schemas, property, depth + 1);
        result[key] = value === undefined ? null : value;
        count += 1;
      }
      return result;
    }
    default:
      return undefined;
  }
}

function fallbackPayload(rawBody: unknown): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: '1',
    status: 'ok',
    code: 0,
    message: 'ok',
    token: 'mock-token',
    data: {},
    list: [],
    total: 0,
  };
  const body = recordOf(rawBody);
  if (body) {
    for (const [key, value] of Object.entries(body)) {
      if (!(key in base)) base[key] = value;
    }
  }
  return base;
}

function evaluateAssertions(
  assertions: ApiAssertion[],
  status: number,
  body: unknown,
  headers: Headers,
  durationMs: number,
  scenario: string,
): { passed: boolean; reason?: string } {
  for (const assertion of assertions) {
    if (!assertion || typeof assertion !== 'object') continue;
    if (assertion.type === 'status') {
      const expected = Number(assertion.expected);
      if (status !== expected) {
        const tolerantSuccess =
          SUCCESS_SCENARIOS.has(scenario) &&
          expected >= 200 &&
          expected < 300 &&
          status >= 200 &&
          status < 300;
        if (!tolerantSuccess) {
          return { passed: false, reason: `expected status ${expected}, got ${status}` };
        }
      }
    } else if (assertion.type === 'jsonType') {
      const value = getJsonPath(body, String(assertion.path ?? '$'));
      const ok =
        assertion.expected === 'array'
          ? Array.isArray(value)
          : assertion.expected === 'object'
            ? value !== null && typeof value === 'object'
            : assertion.expected === 'integer'
              ? Number.isInteger(value)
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

function routeSegments(template: string): Array<{ literal?: string; param?: string }> {
  return template
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const match = /^\{([^}]+)\}$/.exec(segment);
      return match ? { param: match[1] } : { literal: segment };
    });
}

function matchEndpoint(
  endpoints: SandboxEndpoint[],
  method: string,
  pathname: string,
): { endpoint: SandboxEndpoint; pathParams: Record<string, string> } | null {
  const pathSegments = pathname.split('/').filter(Boolean);
  for (const endpoint of endpoints) {
    if (endpoint.method.toUpperCase() !== method) continue;
    const templateSegments = routeSegments(endpoint.path);
    if (templateSegments.length !== pathSegments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < templateSegments.length; index += 1) {
      const template = templateSegments[index];
      const value = pathSegments[index];
      if (template.literal !== undefined) {
        if (template.literal !== value) {
          matched = false;
          break;
        }
      } else if (template.param) {
        params[template.param] = decodeURIComponent(value);
      }
    }
    if (matched) return { endpoint, pathParams: params };
  }
  return null;
}

function defaultSuccessStatus(method: string): number {
  switch (method.toUpperCase()) {
    case 'POST':
      return 201;
    case 'DELETE':
      return 204;
    default:
      return 200;
  }
}

function endpointParameters(endpoint: SandboxEndpoint): Array<Record<string, unknown>> {
  if (!Array.isArray(endpoint.parameters)) return [];
  return endpoint.parameters
    .map((item) => recordOf(item))
    .filter((item): item is Record<string, unknown> => Boolean(item));
}

export async function runCasesInSandbox(
  model: SystemModelLike,
  cases: GeneratedApiCase[],
): Promise<Map<string, SandboxResult>> {
  const schemas = model.schemas ?? {};
  const endpoints = model.endpoints as unknown as SandboxEndpoint[];

  const server = createServer(async (req, res) => {
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    try {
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

      const matched = matchEndpoint(endpoints, method, url.pathname);
      if (!matched) return send(404, { error: 'route not found' });
      const { endpoint, pathParams } = matched;

      if (endpoint.requiresAuth) {
        const auth = req.headers.authorization ?? '';
        if (!auth.startsWith('Bearer ')) return send(401, { error: 'unauthorized' });
      }

      for (const parameter of endpointParameters(endpoint)) {
        const name = typeof parameter.name === 'string' ? parameter.name : '';
        const location = typeof parameter.in === 'string' ? parameter.in : '';
        if (!name || parameter.required !== true) continue;
        let value: string | undefined;
        if (location === 'path') value = pathParams[name];
        else if (location === 'query') value = url.searchParams.get(name) ?? undefined;
        else if (location === 'header') {
          const header = req.headers[name.toLowerCase()];
          value = Array.isArray(header) ? header[0] : header;
        }
        if (!value) {
          return send(400, { error: `missing required ${location || 'input'} parameter ${name}` });
        }
      }

      if (rawBody && body === undefined) return send(400, { error: 'invalid json' });

      if (Object.values(pathParams).some((value) => NOT_FOUND_SENTINEL.test(value))) {
        return send(404, { error: 'not found' });
      }

      const successStatus =
        typeof endpoint.successCode === 'number' &&
        endpoint.successCode >= 200 &&
        endpoint.successCode < 400
          ? endpoint.successCode
          : defaultSuccessStatus(method);

      if (['POST', 'PUT', 'PATCH'].includes(method)) {
        const errors = validateBody(schemas, endpoint.requestSchema, body);
        if (errors.length > 0) return send(400, { error: errors.join(', ') });
      }

      if (successStatus === 204) return send(204);

      const schemaPayload = mockValueFromSchema(schemas, endpoint.responseSchema);
      let payload: unknown;
      if (schemaPayload !== undefined) {
        payload = schemaPayload;
      } else if (method === 'POST' && /login/i.test(endpoint.path)) {
        payload = { token: 'mock-token', ...fallbackPayload(body) };
      } else if (method === 'POST' && /create|save|add|register/i.test(endpoint.path)) {
        payload = fallbackPayload(body);
      } else {
        payload = fallbackPayload(body);
      }
      return send(successStatus, payload);
    } catch (error) {
      return send(500, { error: (error as Error).message });
    }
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
        results.set(signature, { passed: false, reason: 'endpoint not found', advisory: true });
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
          testCase.scenario,
        );
        results.set(signature, {
          passed: evaluation.passed,
          status: response.status,
          reason: evaluation.reason,
          advisory: true,
        });
      } catch (error) {
        results.set(signature, {
          passed: false,
          reason: `sandbox request failed: ${(error as Error).message}`,
          advisory: true,
        });
      }
    }
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  return results;
}

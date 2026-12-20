#!/usr/bin/env node
/**
 * M0 AI generation feasibility verification.
 *
 * Pipeline: OpenAPI -> generate API cases + assertions -> static validation ->
 * sandbox execution (local mock server) -> dedupe -> coverage delta / scoring.
 *
 * By default a deterministic fixture generator is used (no API key required).
 * Set TESTMIND_LLM_API_KEY (and optionally TESTMIND_LLM_BASE_URL / TESTMIND_LLM_MODEL)
 * to call an OpenAI-compatible model instead.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN_PATH = resolve(ROOT, 'examples/golden/eval-set.json');
const REPORT_PATH = resolve(ROOT, 'examples/golden/eval-report.json');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

function resolveRef(spec, schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref?.startsWith('#/components/schemas/')) {
    const name = schema.$ref.split('/').pop();
    return spec.components?.schemas?.[name] ?? schema;
  }
  return schema;
}

function sampleFromSchema(spec, rawSchema) {
  const schema = resolveRef(spec, rawSchema);
  if (!schema || typeof schema !== 'object') return undefined;
  if (schema.enum?.length) return schema.enum[0];
  if (schema.example !== undefined) return schema.example;
  if (schema.type === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(schema.properties ?? {})) {
      result[key] = sampleFromSchema(spec, value);
    }
    return result;
  }
  if (schema.type === 'array') return [sampleFromSchema(spec, schema.items)];
  if (schema.type === 'integer' || schema.type === 'number') {
    return schema.minimum ?? 1;
  }
  if (schema.type === 'boolean') return true;
  return schema.minLength ? 'sample' : 'sample';
}

function listEndpoints(spec) {
  const endpoints = [];
  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const operation = pathItem?.[method];
      if (!operation) continue;
      const security = operation.security ?? spec.security ?? [];
      const responseSchemaEntry = Object.entries(operation.responses ?? {}).find(([code]) =>
        code.startsWith('2'),
      );
      const successCode = responseSchemaEntry ? Number(responseSchemaEntry[0]) : 200;
      const responseSchema =
        responseSchemaEntry?.[1]?.content?.['application/json']?.schema ?? undefined;
      const requestSchema =
        operation.requestBody?.content?.['application/json']?.schema ?? undefined;
      const parameters = [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])];
      endpoints.push({
        method: method.toUpperCase(),
        path,
        operationId: operation.operationId,
        summary: operation.summary,
        parameters,
        requestSchema,
        responseSchema,
        successCode,
        requiresAuth: security.length > 0,
        requiredFields: resolveRef(spec, requestSchema)?.required ?? [],
        hasPathParam: path.includes('{'),
      });
    }
  }
  return endpoints;
}

function buildAssertions(spec, endpoint) {
  const assertions = [{ type: 'status', expected: endpoint.successCode }];
  const responseSchema = resolveRef(spec, endpoint.responseSchema);
  if (responseSchema?.type === 'array') {
    assertions.push({ type: 'jsonType', path: '$', expected: 'array' });
  } else if (responseSchema?.type === 'object') {
    const required = responseSchema.required ?? [];
    if (required.length > 0) {
      assertions.push({ type: 'jsonRequired', path: '$', fields: required });
    } else {
      assertions.push({ type: 'jsonType', path: '$', expected: 'object' });
    }
  }
  return assertions;
}

function makeCase(spec, endpoint, scenario, overrides = {}) {
  const base = {
    method: endpoint.method,
    path: endpoint.path,
    scenario,
    title: `${endpoint.method} ${endpoint.path} - ${scenario}`,
    source: 'deterministic-fixture',
    confidence: 0.86,
    request: {
      pathParams: endpoint.hasPathParam ? { id: '1' } : {},
      query: {},
      body: undefined,
      auth: endpoint.requiresAuth,
    },
    assertions: buildAssertions(spec, endpoint),
  };
  return { ...base, ...overrides, request: { ...base.request, ...(overrides.request ?? {}) } };
}

function deterministicGenerate(spec) {
  const endpoints = listEndpoints(spec);
  const cases = [];

  for (const endpoint of endpoints) {
    // positive
    const positiveBody =
      ['POST', 'PUT', 'PATCH'].includes(endpoint.method) && endpoint.requestSchema
        ? sampleFromSchema(spec, endpoint.requestSchema)
        : undefined;
    cases.push(
      makeCase(spec, endpoint, 'positive', {
        request: { body: positiveBody },
      }),
    );

    // auth: omit credentials, expect 401
    if (endpoint.requiresAuth) {
      cases.push(
        makeCase(spec, endpoint, 'auth', {
          request: { body: positiveBody, auth: false },
          assertions: [{ type: 'status', expected: 401 }],
        }),
      );
    }

    // negative: missing required fields, expect 400
    if (['POST', 'PUT', 'PATCH'].includes(endpoint.method) && endpoint.requiredFields.length > 0) {
      cases.push(
        makeCase(spec, endpoint, 'negative', {
          request: { body: {} },
          assertions: [{ type: 'status', expected: 400 }],
        }),
      );
    }

    // not found: path parameter that does not exist, expect 404
    if (endpoint.hasPathParam) {
      cases.push(
        makeCase(spec, endpoint, 'not_found', {
          request: { pathParams: { id: '999999' }, body: positiveBody },
          assertions: [{ type: 'status', expected: 404 }],
        }),
      );
    }
  }

  return { endpoints, cases };
}

async function llmGenerate(spec, endpoints) {
  const apiKey = process.env.TESTMIND_LLM_API_KEY;
  const baseUrl = (process.env.TESTMIND_LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(
    /\/$/,
    '',
  );
  const model = process.env.TESTMIND_LLM_MODEL ?? 'gpt-4.1';
  const endpointSummary = endpoints.map((e) => ({
    method: e.method,
    path: e.path,
    operationId: e.operationId,
    summary: e.summary,
    requestSchema: resolveRef(spec, e.requestSchema),
    responseSchema: resolveRef(spec, e.responseSchema),
    requiresAuth: e.requiresAuth,
    successCode: e.successCode,
  }));
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You are a senior API test designer. Generate executable API test cases as JSON: {"cases":[...]}. Each case: {method, path, scenario, title, request:{pathParams,query,body,auth}, assertions:[{type:"status",expected:number}|{type:"jsonRequired",path:"$",fields:[...]}]}. Use scenarios positive/negative/auth/not_found.',
        },
        {
          role: 'user',
          content: JSON.stringify({ endpoints: endpointSummary }),
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`LLM request failed: ${response.status} ${await response.text()}`);
  }
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content ?? '{}';
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed.cases)) {
    throw new Error('LLM response does not contain a cases array');
  }
  return parsed.cases.map((item, index) => ({
    id: item.id ?? `llm-${index + 1}`,
    method: String(item.method ?? '').toUpperCase(),
    path: String(item.path ?? ''),
    scenario: String(item.scenario ?? 'positive'),
    title: String(item.title ?? `${item.method} ${item.path}`),
    source: 'llm',
    confidence: Number(item.confidence ?? 0.7),
    request: {
      pathParams: item.request?.pathParams ?? {},
      query: item.request?.query ?? {},
      body: item.request?.body,
      auth: item.request?.auth ?? true,
    },
    assertions: Array.isArray(item.assertions)
      ? item.assertions
      : [{ type: 'status', expected: 200 }],
  }));
}

function dedupeCases(cases) {
  const seen = new Set();
  const unique = [];
  for (const testCase of cases) {
    const signature = `${testCase.method} ${testCase.path}::${testCase.scenario}`;
    if (!seen.has(signature)) {
      seen.add(signature);
      unique.push(testCase);
    }
  }
  return unique;
}

function calculateCoverage(cases, endpoints) {
  if (endpoints.length === 0) return 0;
  const covered = new Set(cases.map((c) => `${c.method} ${c.path}`));
  const total = new Set(endpoints.map((e) => `${e.method} ${e.path}`));
  let hit = 0;
  for (const key of total) if (covered.has(key)) hit += 1;
  return hit / total.size;
}

function assertionStrength(testCase) {
  const extra = testCase.assertions.filter((a) => a.type !== 'status').length;
  return Math.min(4, 1 + extra);
}

function distributionOf(values) {
  const result = {};
  for (const value of values) {
    result[value] = (result[value] ?? 0) + 1;
  }
  return result;
}

function validateCaseShape(spec, testCase) {
  const endpoints = listEndpoints(spec);
  const endpoint = endpoints.find((e) => e.method === testCase.method && e.path === testCase.path);
  const errors = [];
  if (!endpoint) errors.push('unknown endpoint');
  if (!Array.isArray(testCase.assertions) || testCase.assertions.length === 0) {
    errors.push('missing assertions');
  }
  if (!testCase.scenario) errors.push('missing scenario');
  return errors;
}

function seedForResource(resource) {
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

function typeMatches(value, expectedType) {
  if (expectedType === 'integer') return Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number';
  if (expectedType === 'string') return typeof value === 'string';
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return value !== null && typeof value === 'object';
  return true;
}

function validateBody(spec, endpoint, body) {
  const schema = resolveRef(spec, endpoint.requestSchema);
  if (!schema || typeof schema !== 'object') return [];
  const errors = [];
  for (const field of schema.required ?? []) {
    if (!(field in (body ?? {}))) errors.push(`missing ${field}`);
  }
  for (const [field, rawProp] of Object.entries(schema.properties ?? {})) {
    const prop = resolveRef(spec, rawProp);
    if (body && field in body && prop?.type && !typeMatches(body[field], prop.type)) {
      errors.push(`invalid type for ${field}`);
    }
    if (body && field in body && prop?.minLength && String(body[field]).length < prop.minLength) {
      errors.push(`too short for ${field}`);
    }
  }
  return errors;
}

function getJsonPathValue(obj, path) {
  if (path === '$') return obj;
  return path
    .replace(/^\$\./, '')
    .split('.')
    .reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

async function startMockServer(spec) {
  const endpoints = listEndpoints(spec);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      body = undefined;
    }

    const endpoint = endpoints.find((e) => {
      if (e.method !== method) return false;
      const pattern = new RegExp(`^${e.path.replace(/\{[^}]+\}/g, '[^/]+')}$`);
      return pattern.test(url.pathname);
    });

    const send = (status, payload) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };

    if (!endpoint) return send(404, { error: 'route not found' });

    if (url.pathname === '/health' && method === 'GET') {
      return send(200, { status: 'ok' });
    }

    if (endpoint.requiresAuth) {
      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ')) return send(401, { error: 'unauthorized' });
    }

    const segments = url.pathname.split('/').filter(Boolean);
    const resource = segments[0];
    const itemId = segments[1];
    const seed = seedForResource(resource);

    if (method === 'GET' && !itemId) return send(200, [seed]);
    if (method === 'GET' && itemId) {
      return itemId === '1' ? send(200, seed) : send(404, { error: 'not found' });
    }
    if (method === 'POST') {
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateBody(spec, endpoint, body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(201, { id: '2', ...seed, ...(body ?? {}) });
    }
    if (method === 'PATCH' || method === 'PUT') {
      if (itemId !== '1') return send(404, { error: 'not found' });
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateBody(spec, endpoint, body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(200, { ...seed, ...(body ?? {}) });
    }
    if (method === 'DELETE') {
      return itemId === '1' ? send(204, undefined) : send(404, { error: 'not found' });
    }
    return send(405, { error: 'method not allowed' });
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function evaluateAssertions(assertions, status, body) {
  for (const assertion of assertions) {
    if (assertion.type === 'status') {
      if (status !== assertion.expected) {
        return { passed: false, reason: `expected status ${assertion.expected}, got ${status}` };
      }
    } else if (assertion.type === 'jsonType') {
      const value = getJsonPathValue(body, assertion.path);
      const ok =
        assertion.expected === 'array'
          ? Array.isArray(value)
          : assertion.expected === 'object'
            ? value !== null && typeof value === 'object'
            : typeof value === assertion.expected;
      if (!ok)
        return { passed: false, reason: `expected ${assertion.expected} at ${assertion.path}` };
    } else if (assertion.type === 'jsonRequired') {
      const value = getJsonPathValue(body, assertion.path);
      if (value === null || typeof value !== 'object') {
        return { passed: false, reason: `expected object at ${assertion.path}` };
      }
      for (const field of assertion.fields ?? []) {
        if (!(field in value)) return { passed: false, reason: `missing field ${field}` };
      }
    } else if (assertion.type === 'jsonField') {
      const value = getJsonPathValue(body, assertion.path);
      if (assertion.exists && value === undefined) {
        return { passed: false, reason: `missing ${assertion.path}` };
      }
    }
  }
  return { passed: true };
}

async function executeCases(spec, cases) {
  const mock = await startMockServer(spec);
  const results = [];
  try {
    for (const testCase of cases) {
      let path = testCase.path;
      for (const [key, value] of Object.entries(testCase.request?.pathParams ?? {})) {
        path = path.replace(`{${key}}`, encodeURIComponent(String(value)));
      }
      const query = new URLSearchParams(testCase.request?.query ?? {}).toString();
      const url = `${mock.baseUrl}${path}${query ? `?${query}` : ''}`;
      const headers = {};
      if (testCase.request?.body !== undefined) headers['content-type'] = 'application/json';
      if (testCase.request?.auth) headers.authorization = 'Bearer test-token';
      const response = await fetch(url, {
        method: testCase.method,
        headers,
        body:
          testCase.request?.body !== undefined ? JSON.stringify(testCase.request.body) : undefined,
      });
      const text = await response.text();
      let body;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = text;
      }
      const evaluation = evaluateAssertions(testCase.assertions, response.status, body);
      results.push({
        case: `${testCase.method} ${testCase.path} [${testCase.scenario}]`,
        passed: evaluation.passed,
        status: response.status,
        reason: evaluation.reason,
      });
    }
  } finally {
    await mock.close();
  }
  return results;
}

async function main() {
  const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
  const useLlm = Boolean(process.env.TESTMIND_LLM_API_KEY);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: useLlm ? 'llm' : 'deterministic-fixture',
    specs: [],
    summary: { totalCases: 0, totalPassed: 0, totalExecuted: 0, averageCoverage: 0 },
  };
  let goldenFailed = false;

  for (const entry of golden.specs) {
    const specPath = resolve(ROOT, entry.spec);
    const spec = YAML.parse(readFileSync(specPath, 'utf8'));
    const { endpoints, cases: baselineCases } = deterministicGenerate(spec);

    let cases = baselineCases;
    if (useLlm) {
      try {
        cases = await llmGenerate(spec, endpoints);
        console.log(`[verify:ai] ${entry.name}: generated ${cases.length} cases via LLM`);
      } catch (error) {
        console.warn(
          `[verify:ai] LLM generation failed, falling back to fixture: ${error.message}`,
        );
        cases = baselineCases;
      }
    }

    const shapeErrors = cases
      .map((c) => ({ c, errors: validateCaseShape(spec, c) }))
      .filter((item) => item.errors.length > 0);
    const validCases = cases.filter((c) => validateCaseShape(spec, c).length === 0);
    const uniqueCases = dedupeCases(validCases);
    const coverage = calculateCoverage(uniqueCases, endpoints);
    const strengths = uniqueCases.map(assertionStrength);
    const execution = await executeCases(spec, uniqueCases);
    const passed = execution.filter((r) => r.passed).length;
    const scenarios = [...new Set(uniqueCases.map((c) => c.scenario))];
    const goldenPass =
      uniqueCases.length >= entry.minCases &&
      coverage >= entry.expectedCoverage &&
      passed === uniqueCases.length;

    if (!useLlm && !goldenPass) goldenFailed = true;

    report.specs.push({
      name: entry.name,
      spec: entry.spec,
      endpoints: endpoints.length,
      generatedCases: cases.length,
      invalidCases: shapeErrors.length,
      dedupedCases: uniqueCases.length,
      duplicateCases: validCases.length - uniqueCases.length,
      coverage,
      scenarios,
      assertionStrength: {
        average: strengths.reduce((a, b) => a + b, 0) / (strengths.length || 1),
        distribution: distributionOf(strengths),
      },
      execution: { total: execution.length, passed, failed: execution.length - passed },
      failures: execution.filter((r) => !r.passed).slice(0, 10),
      golden: { ...entry, passed: goldenPass },
    });

    report.summary.totalCases += uniqueCases.length;
    report.summary.totalExecuted += execution.length;
    report.summary.totalPassed += passed;
    console.log(
      `[verify:ai] ${entry.name}: endpoints=${endpoints.length} cases=${uniqueCases.length} ` +
        `coverage=${(coverage * 100).toFixed(0)}% executed=${passed}/${execution.length} golden=${goldenPass ? 'PASS' : 'FAIL'}`,
    );
  }

  const count = report.specs.length || 1;
  report.summary.averageCoverage = report.specs.reduce((sum, s) => sum + s.coverage, 0) / count;
  report.summary.passRate =
    report.summary.totalExecuted === 0
      ? 0
      : report.summary.totalPassed / report.summary.totalExecuted;

  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(
    `[verify:ai] mode=${report.mode} totalCases=${report.summary.totalCases} ` +
      `passRate=${(report.summary.passRate * 100).toFixed(0)}% avgCoverage=${(report.summary.averageCoverage * 100).toFixed(0)}% ` +
      `report=${REPORT_PATH}`,
  );

  if (goldenFailed) {
    console.error('[verify:ai] golden evaluation failed');
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[verify:ai] failed:', error);
  process.exitCode = 1;
});

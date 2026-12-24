import type { NormalizedEndpoint } from './openapi';
import type { ApiAssertion, ApiCaseVariable, CaseScenario, GeneratedApiCase } from './validation';
import { CASE_SCENARIOS } from './validation';

const VALID_ASSERTION_TYPES = new Set([
  'status',
  'header',
  'jsonField',
  'jsonRequired',
  'jsonType',
  'schema',
  'responseTime',
  'businessRule',
]);

const SCENARIO_ALIASES: Record<string, CaseScenario> = {
  happy: 'positive',
  success: 'positive',
  normal: 'positive',
  invalid: 'negative',
  unauthorized: 'auth',
  forbidden: 'auth',
  'not-found': 'not_found',
  notfound: 'not_found',
  404: 'not_found',
};

const PLACEHOLDER_REGEX = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function collectPlaceholders(value: unknown, found: Set<string>): void {
  if (typeof value === 'string') {
    let match = PLACEHOLDER_REGEX.exec(value);
    while (match) {
      found.add(match[1]);
      match = PLACEHOLDER_REGEX.exec(value);
    }
    PLACEHOLDER_REGEX.lastIndex = 0;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPlaceholders(item, found);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectPlaceholders(item, found);
    }
  }
}

function exampleForVariable(name: string): string {
  const lower = name.toLowerCase();
  if (/idempot|requestid|request_id/.test(lower)) return 'idem-0001';
  if (/token|authorization/.test(lower)) return 'mock-token';
  if (/phone|mobile/.test(lower)) return '13800000000';
  if (/email|mail/.test(lower)) return 'demo@example.com';
  if (/(^id$|_id|id$|^no$)/.test(lower)) return '1';
  if (/date|time/.test(lower)) return '2026-01-01';
  if (/status/.test(lower)) return 'active';
  return 'sample';
}

function successStatusFor(method: string, successCode?: number | null): number {
  if (typeof successCode === 'number' && successCode >= 200 && successCode < 400) {
    return successCode;
  }
  switch (method.toUpperCase()) {
    case 'POST':
      return 201;
    case 'DELETE':
      return 204;
    default:
      return 200;
  }
}

function expectedStatusForScenario(
  scenario: string,
  endpoint: NormalizedEndpoint | undefined,
  method: string,
): number {
  if (scenario === 'auth') return 401;
  if (scenario === 'negative' || scenario === 'exception') return 400;
  if (scenario === 'not_found') return 404;
  return successStatusFor(method, endpoint?.successCode);
}

function normalizeScenario(value: string): CaseScenario | null {
  const trimmed = value.trim().toLowerCase();
  if ((CASE_SCENARIOS as readonly string[]).includes(trimmed)) {
    return trimmed as CaseScenario;
  }
  const alias = SCENARIO_ALIASES[trimmed];
  if (alias) return alias;
  return null;
}

function repairAssertion(raw: unknown, repairs: string[]): ApiAssertion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    repairs.push('dropped malformed assertion');
    return null;
  }
  const assertion = { ...(raw as Record<string, unknown>) };
  if (typeof assertion.type !== 'string' || !assertion.type.trim()) {
    if (typeof assertion.expected === 'number' && !('path' in assertion)) {
      assertion.type = 'status';
    } else if (Array.isArray(assertion.fields)) {
      assertion.type = 'jsonRequired';
    } else if (typeof assertion.path === 'string' && typeof assertion.expected === 'string') {
      assertion.type = 'jsonType';
    } else if (typeof assertion.path === 'string') {
      assertion.type = 'jsonField';
    } else if (
      typeof assertion.expression === 'string' ||
      typeof assertion.description === 'string'
    ) {
      assertion.type = 'businessRule';
    } else {
      repairs.push('dropped assertion without type');
      return null;
    }
    repairs.push(`inferred assertion type ${assertion.type}`);
  }
  const typeAlias: Record<string, string> = {
    statuscode: 'status',
    httpstatus: 'status',
    json: 'jsonField',
    jsonpath: 'jsonField',
    required: 'jsonRequired',
  };
  const lowerType = String(assertion.type).trim().toLowerCase();
  if (!VALID_ASSERTION_TYPES.has(String(assertion.type))) {
    const alias = typeAlias[lowerType];
    if (alias) {
      assertion.type = alias;
      repairs.push(`normalized assertion type ${alias}`);
    } else {
      repairs.push(`dropped unsupported assertion type ${String(assertion.type)}`);
      return null;
    }
  }
  if (assertion.type === 'status') {
    if (typeof assertion.expected === 'string' && /^\d{3}$/.test(assertion.expected)) {
      assertion.expected = Number(assertion.expected);
      repairs.push('normalized status code to number');
    }
    if (typeof assertion.expected !== 'number') {
      repairs.push('dropped status assertion without numeric expected');
      return null;
    }
  }
  if (assertion.type === 'jsonRequired') {
    if (typeof assertion.fields === 'string') {
      assertion.fields = [assertion.fields];
      repairs.push('normalized jsonRequired fields');
    }
    if (!Array.isArray(assertion.fields) || assertion.fields.length === 0) {
      repairs.push('dropped jsonRequired assertion without fields');
      return null;
    }
    if (typeof assertion.path !== 'string' || !assertion.path) {
      assertion.path = '$';
    }
  }
  if ((assertion.type === 'jsonField' || assertion.type === 'header') && !assertion.path) {
    repairs.push(`dropped ${assertion.type} assertion without path`);
    return null;
  }
  if (
    (assertion.type === 'jsonType' || assertion.type === 'responseTime') &&
    typeof assertion.expected !== (assertion.type === 'responseTime' ? 'number' : 'string')
  ) {
    repairs.push(`dropped malformed ${assertion.type} assertion`);
    return null;
  }
  return assertion as ApiAssertion;
}

/**
 * Deterministically repairs recoverable AI output issues (missing assertion types, undefined
 * variables, missing path params, inconsistent success status) before schema validation.
 */
export function repairGeneratedCase(
  input: GeneratedApiCase,
  endpoints: NormalizedEndpoint[],
): { testCase: GeneratedApiCase; repairs: string[] } {
  const repairs: string[] = [];
  const method = String(input.method ?? '')
    .trim()
    .toUpperCase();
  const path = String(input.path ?? '').trim();
  const endpoint = endpoints.find(
    (item) =>
      item.method.toUpperCase() === method &&
      (item.path === path || item.path.replace(/\/+$/, '') === path.replace(/\/+$/, '')),
  );

  let scenario = normalizeScenario(String(input.scenario ?? 'positive'));
  if (!scenario) {
    if (String(input.scenario ?? '').trim()) {
      repairs.push(`normalized unsupported scenario ${String(input.scenario)} to positive`);
    }
    scenario = 'positive';
  }

  const rawAssertions = Array.isArray(input.assertions) ? input.assertions : [];
  const assertions: ApiAssertion[] = [];
  for (const raw of rawAssertions) {
    const repaired = repairAssertion(raw, repairs);
    if (repaired) assertions.push(repaired);
  }

  const hasStatus = () => assertions.some((item) => item.type === 'status');
  const successScenarios = ['positive', 'boundary', 'idempotency'];
  if (endpoint && successScenarios.includes(scenario) && hasStatus()) {
    const expectedSuccess = successStatusFor(method, endpoint.successCode);
    for (const assertion of assertions) {
      if (
        assertion.type === 'status' &&
        typeof assertion.expected === 'number' &&
        assertion.expected >= 200 &&
        assertion.expected < 300 &&
        assertion.expected !== expectedSuccess
      ) {
        assertion.expected = expectedSuccess;
        repairs.push(`aligned success status to ${expectedSuccess}`);
      }
    }
  }
  if (!hasStatus()) {
    const expectedStatus = expectedStatusForScenario(scenario, endpoint, method);
    assertions.unshift({ type: 'status', expected: expectedStatus });
    repairs.push(`added missing status assertion ${expectedStatus}`);
  }
  if (scenario === 'auth') {
    const statusAssertions = assertions.filter((item) => item.type === 'status');
    for (const assertion of statusAssertions) {
      if (typeof assertion.expected === 'number' && assertion.expected < 400) {
        assertion.expected = 401;
        repairs.push('aligned auth status assertion to 401');
      }
    }
  }
  if (scenario === 'not_found') {
    const statusAssertions = assertions.filter((item) => item.type === 'status');
    for (const assertion of statusAssertions) {
      if (typeof assertion.expected === 'number' && assertion.expected < 400) {
        assertion.expected = 404;
        repairs.push('aligned not_found status assertion to 404');
      }
    }
  }

  const baseRequest =
    input.request && typeof input.request === 'object' && !Array.isArray(input.request)
      ? input.request
      : {};
  const request: Record<string, unknown> = {
    ...baseRequest,
    pathParams:
      baseRequest.pathParams && typeof baseRequest.pathParams === 'object'
        ? { ...(baseRequest.pathParams as Record<string, unknown>) }
        : {},
    query:
      baseRequest.query && typeof baseRequest.query === 'object'
        ? { ...(baseRequest.query as Record<string, unknown>) }
        : {},
    headers:
      baseRequest.headers && typeof baseRequest.headers === 'object'
        ? { ...(baseRequest.headers as Record<string, unknown>) }
        : {},
    auth: etcAuth(baseRequest.auth, scenario),
  };

  if (endpoint) {
    const pathParams = request.pathParams as Record<string, unknown>;
    const names = [...endpoint.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    for (const name of names) {
      const value = pathParams[name];
      if (value === undefined || value === null || String(value).trim() === '') {
        pathParams[name] = scenario === 'not_found' ? '999999' : exampleForVariable(name);
        repairs.push(`filled missing path parameter ${name}`);
      }
    }
  }

  const placeholders = new Set<string>();
  collectPlaceholders(request, placeholders);
  collectPlaceholders(assertions, placeholders);
  const existingVariables = Array.isArray(input.variables) ? input.variables : [];
  const variableNames = new Set(
    existingVariables
      .filter((item) => item && typeof item.name === 'string')
      .map((item) => String(item.name)),
  );
  const variables: ApiCaseVariable[] = existingVariables.filter(
    (item) => item && typeof item.name === 'string',
  );
  for (const name of placeholders) {
    if (variableNames.has(name)) continue;
    variables.push({ name, source: 'generated', example: exampleForVariable(name) });
    variableNames.add(name);
    repairs.push(`declared undefined variable ${name}`);
  }

  const normalizedAssertions = assertions.map((assertion) => {
    if (assertion.type === 'status' && typeof assertion.expected === 'string') {
      return { ...assertion, expected: Number(assertion.expected) };
    }
    return assertion;
  });

  const title =
    typeof input.title === 'string' && input.title.trim()
      ? input.title.trim()
      : `${method} ${path} ${scenario}`;

  const testCase: GeneratedApiCase = {
    ...input,
    method,
    path,
    scenario,
    title,
    request: request as GeneratedApiCase['request'],
    assertions: normalizedAssertions,
    variables,
  };
  return { testCase, repairs };
}

function etcAuth(value: unknown, scenario: string) {
  if (scenario === 'auth') return false;
  return value === undefined ? true : Boolean(value);
}

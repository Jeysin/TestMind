import type { DataRequirement, VariableBinding } from './data';
import type { NormalizedEndpoint } from './openapi';

export const CASE_SCENARIOS = [
  'positive',
  'negative',
  'boundary',
  'auth',
  'exception',
  'idempotency',
  'not_found',
] as const;

export type CaseScenario = (typeof CASE_SCENARIOS)[number];

export interface ApiAssertion {
  type: string;
  expected?: unknown;
  path?: string;
  fields?: string[];
  [key: string]: unknown;
}

export interface ApiCaseRequest {
  pathParams?: Record<string, string>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  auth?: boolean;
}

export interface ApiCaseVariable {
  name: string;
  source?: string;
  example?: string;
  binding?: VariableBinding;
}

export interface GeneratedApiCase {
  id?: string;
  cellKey?: string;
  method: string;
  path: string;
  scenario: string;
  title: string;
  description?: string;
  request: ApiCaseRequest;
  assertions: ApiAssertion[];
  variables?: ApiCaseVariable[];
  dataRequirements?: DataRequirement[];
  confidence?: number;
  rationale?: string;
}

export interface CaseValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  assertionStrength: number;
  signature: string;
  dataReadinessHints: string[];
}

export function caseSignature(testCase: Pick<GeneratedApiCase, 'method' | 'path' | 'scenario'>) {
  return `${testCase.method.toUpperCase()} ${testCase.path}::${testCase.scenario}`;
}

export function assertionStrength(assertions: ApiAssertion[]): number {
  const types = new Set(assertions.map((item) => item.type));
  if (!types.has('status')) {
    return 0;
  }
  if (types.has('responseTime') || types.has('businessRule')) {
    return 4;
  }
  if (types.has('jsonField') || types.has('header')) {
    return 3;
  }
  if (types.has('jsonRequired') || types.has('jsonType') || types.has('schema')) {
    return 2;
  }
  return 1;
}

function collectPlaceholders(value: unknown, found: Set<string>): void {
  if (typeof value === 'string') {
    const regex = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
    let match = regex.exec(value);
    while (match) {
      found.add(match[1]);
      match = regex.exec(value);
    }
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

function validateAssertion(assertion: ApiAssertion): string | null {
  if (!assertion || typeof assertion !== 'object' || typeof assertion.type !== 'string') {
    return 'assertion must have a type';
  }
  switch (assertion.type) {
    case 'status':
      if (typeof assertion.expected !== 'number')
        return 'status assertion requires numeric expected';
      return null;
    case 'jsonRequired':
      if (!Array.isArray(assertion.fields) || assertion.fields.length === 0) {
        return 'jsonRequired assertion requires fields';
      }
      return null;
    case 'jsonType':
      if (typeof assertion.expected !== 'string') return 'jsonType assertion requires expected';
      return null;
    case 'jsonField':
    case 'header':
      if (typeof assertion.path !== 'string' || !assertion.path) {
        return `${assertion.type} assertion requires path`;
      }
      return null;
    case 'responseTime':
      if (typeof assertion.expected !== 'number') {
        return 'responseTime assertion requires numeric expected';
      }
      return null;
    case 'businessRule':
      if (typeof assertion.expression !== 'string' && typeof assertion.description !== 'string') {
        return 'businessRule assertion requires expression or description';
      }
      return null;
    default:
      return `unsupported assertion type: ${assertion.type}`;
  }
}

export function validateApiCase(
  testCase: GeneratedApiCase,
  endpoints: NormalizedEndpoint[],
): CaseValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const method = String(testCase.method ?? '').toUpperCase();
  const endpoint = endpoints.find((item) => item.method === method && item.path === testCase.path);

  if (!endpoint) {
    errors.push(`endpoint ${method} ${testCase.path} not found in system model`);
  }
  if (!CASE_SCENARIOS.includes(testCase.scenario as CaseScenario)) {
    errors.push(`unsupported scenario: ${testCase.scenario}`);
  }
  if (!testCase.title || typeof testCase.title !== 'string') {
    errors.push('title is required');
  }
  if (!Array.isArray(testCase.assertions) || testCase.assertions.length === 0) {
    errors.push('at least one assertion is required');
  } else {
    for (const assertion of testCase.assertions) {
      const issue = validateAssertion(assertion);
      if (issue) errors.push(issue);
    }
  }

  if (!testCase.request || typeof testCase.request !== 'object') {
    errors.push('request object is required');
  }

  const placeholders = new Set<string>();
  collectPlaceholders(testCase.request ?? {}, placeholders);
  collectPlaceholders(testCase.assertions ?? [], placeholders);
  const definedVariables = new Set((testCase.variables ?? []).map((item) => item.name));
  for (const placeholder of placeholders) {
    if (placeholder.startsWith('__')) continue;
    if (!definedVariables.has(placeholder)) {
      errors.push(`undefined variable placeholder: {{${placeholder}}}`);
    }
  }

  const dataReadinessHints: string[] = [];
  const dataDependentScenarios = new Set(['positive', 'boundary', 'idempotency']);
  if (dataDependentScenarios.has(testCase.scenario)) {
    const literalKeys: string[] = [];
    for (const [key, value] of Object.entries(testCase.request?.pathParams ?? {})) {
      if (typeof value === 'string' && value.trim() && !value.includes('{{')) {
        literalKeys.push(`pathParams.${key}=${value}`);
      }
    }
    for (const [key, value] of Object.entries(testCase.request?.query ?? {})) {
      if (
        /(^id$|Id$|_id$|uuid)$/i.test(key) &&
        typeof value === 'string' &&
        value.trim() &&
        !value.includes('{{')
      ) {
        literalKeys.push(`query.${key}=${value}`);
      }
    }
    if (literalKeys.length > 0) {
      dataReadinessHints.push(
        `正向类用例疑似使用写死数据（${literalKeys.join('、')}），建议改为变量并声明数据需求`,
      );
    }
  }
  for (const requirement of testCase.dataRequirements ?? []) {
    if (!definedVariables.has(requirement.variable)) {
      dataReadinessHints.push(`数据需求引用了未声明的变量 ${requirement.variable}`);
    }
  }

  if (endpoint?.path.includes('{')) {
    const pathParamNames = [...endpoint.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    for (const name of pathParamNames) {
      if (!testCase.request?.pathParams?.[name]) {
        errors.push(`missing path parameter: ${name}`);
      }
    }
  }

  const strength = Array.isArray(testCase.assertions) ? assertionStrength(testCase.assertions) : 0;
  if (strength === 1) {
    warnings.push('only status code assertion; consider adding field/schema assertions');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    assertionStrength: strength,
    signature: caseSignature({ method, path: testCase.path, scenario: testCase.scenario }),
    dataReadinessHints,
  };
}

export function dedupeGeneratedCases(cases: GeneratedApiCase[]): {
  unique: GeneratedApiCase[];
  duplicates: GeneratedApiCase[];
} {
  const seen = new Set<string>();
  const unique: GeneratedApiCase[] = [];
  const duplicates: GeneratedApiCase[] = [];
  for (const testCase of cases) {
    const signature = caseSignature(testCase);
    if (seen.has(signature)) {
      duplicates.push(testCase);
    } else {
      seen.add(signature);
      unique.push(testCase);
    }
  }
  return { unique, duplicates };
}

export function computeCoverage(
  cases: Array<Pick<GeneratedApiCase, 'method' | 'path'>>,
  endpoints: Array<Pick<NormalizedEndpoint, 'method' | 'path'>>,
) {
  const covered = new Set(cases.map((item) => `${item.method.toUpperCase()} ${item.path}`));
  const all = new Set(endpoints.map((item) => `${item.method.toUpperCase()} ${item.path}`));
  const uncovered: string[] = [];
  let hit = 0;
  for (const key of all) {
    if (covered.has(key)) hit += 1;
    else uncovered.push(key);
  }
  return {
    covered: hit,
    total: all.size,
    ratio: all.size === 0 ? 0 : hit / all.size,
    uncovered,
  };
}

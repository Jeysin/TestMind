import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseOpenApiDocument, validateApiCase } from '@testmind/core';
import { describe, expect, it } from 'vitest';
import { generateFixtureApiCases, generateFixtureTestPlan } from './fixture';
import { extractJson } from './gateway';

function loadTodoModel() {
  const spec = readFileSync(
    resolve(__dirname, '../../../examples/sample-openapi/todo-api.yaml'),
    'utf8',
  );
  return parseOpenApiDocument(spec);
}

describe('fixture generator', () => {
  it('generates a valid test plan from a system model', () => {
    const model = loadTodoModel();
    const plan = generateFixtureTestPlan(model);
    expect(plan.name).toContain('Todo API');
    expect(plan.scope.endpoints.length).toBe(model.endpoints.length);
    expect(plan.riskLevel).toBe('high');
    expect(plan.strategy.scenarios).toContain('idempotency');
  });

  it('generates at least 30 valid, unique API cases for todo-api', () => {
    const model = loadTodoModel();
    const cases = generateFixtureApiCases(model);
    expect(cases.length).toBeGreaterThanOrEqual(30);

    const signatures = new Set<string>();
    for (const testCase of cases) {
      const result = validateApiCase(testCase, model.endpoints);
      expect(result.errors, `${testCase.title}: ${result.errors.join('; ')}`).toEqual([]);
      expect(signatures.has(result.signature)).toBe(false);
      signatures.add(result.signature);
    }
    const scenarios = new Set(cases.map((item) => item.scenario));
    for (const scenario of [
      'positive',
      'negative',
      'boundary',
      'auth',
      'exception',
      'idempotency',
      'not_found',
    ]) {
      expect(scenarios.has(scenario)).toBe(true);
    }
  });

  it('extracts JSON from fenced or wrapped responses', () => {
    expect(extractJson<{ a: number }>('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson<{ ok: boolean }>('prefix {"ok":true} suffix')).toEqual({ ok: true });
  });
});

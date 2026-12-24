import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseOpenApiDocument, validateApiCase } from '@testmind/core';
import { describe, expect, it } from 'vitest';
import { generateFixtureApiCases, generateFixtureTestPlan, reviseFixtureTestPlan } from './fixture';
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
    expect(plan.passCriteria).toEqual({
      minPassRate: 1,
      minCoverage: 1,
      maxHighRiskFailures: 0,
    });
    expect(generateFixtureTestPlan(model)).toEqual(plan);
  });

  it('revises a test plan without persisting revision prompts or history in notes', () => {
    const model = loadTodoModel();
    const plan = generateFixtureTestPlan(model, 'zh-CN');
    const revised = reviseFixtureTestPlan(plan, '补充鉴权场景说明', 'zh-CN');
    expect(revised.name).toBe(plan.name);
    expect(revised.scope).toEqual(plan.scope);
    expect(revised.passCriteria).toEqual(plan.passCriteria);
    expect(revised.strategy.notes).toEqual(plan.strategy.notes);
    expect(revised.strategy.notes?.join('\n')).not.toContain('补充鉴权场景说明');
    expect(revised.strategy.notes?.join('\n')).not.toContain('修订意见');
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

  it('localizes human-readable fixture content while keeping technical fields unchanged', () => {
    const model = loadTodoModel();
    const zhPlan = generateFixtureTestPlan(model, 'zh-CN');
    const enPlan = generateFixtureTestPlan(model, 'en-US');
    expect(zhPlan.name).toContain('测试计划');
    expect(enPlan.name).toContain('Test Plan');
    expect(zhPlan.strategy.approach).toContain('风险优先');
    expect(enPlan.strategy.approach).toContain('Risk-first');
    expect(enPlan.scope.endpoints).toEqual(zhPlan.scope.endpoints);

    const zhCases = generateFixtureApiCases(model, { locale: 'zh-CN' });
    const enCases = generateFixtureApiCases(model, { locale: 'en-US' });
    expect(zhCases[0]?.title).toContain('正向用例');
    expect(enCases[0]?.title).toContain('positive case');
    expect(enCases[0]?.method).toBe(zhCases[0]?.method);
    expect(enCases[0]?.path).toBe(zhCases[0]?.path);
    expect(enCases[0]?.scenario).toBe(zhCases[0]?.scenario);
    expect(enCases[0]?.request.pathParams).toEqual(zhCases[0]?.request.pathParams);
  });

  it('extracts JSON from fenced or wrapped responses', () => {
    expect(extractJson<{ a: number }>('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson<{ ok: boolean }>('prefix {"ok":true} suffix')).toEqual({ ok: true });
  });
});

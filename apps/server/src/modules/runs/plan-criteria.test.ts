import { describe, expect, it } from 'vitest';
import {
  computePlanCoverage,
  evaluatePlanCriteria,
  type PlanPassCriteria,
  parseEndpointRefs,
} from './plan-criteria';

const criteria: PlanPassCriteria = {
  minPassRate: 0.9,
  minCoverage: 0.8,
  maxHighRiskFailures: 0,
};

describe('plan-criteria', () => {
  it('passes when all criteria are satisfied', () => {
    const result = evaluatePlanCriteria({
      criteria,
      completed: 10,
      passRate: 0.9,
      coverage: { covered: 4, total: 5, ratio: 0.8 },
      highRiskFailures: 0,
    });
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.metrics.highRiskFailures).toBe(0);
  });

  it('reports every unmet criterion with clear reasons', () => {
    const result = evaluatePlanCriteria({
      criteria,
      completed: 10,
      passRate: 0.6,
      coverage: { covered: 1, total: 5, ratio: 0.2 },
      highRiskFailures: 2,
    });
    expect(result.passed).toBe(false);
    expect(result.reasons).toHaveLength(3);
    expect(result.reasons[0]).toContain('最低通过率未达标');
    expect(result.reasons[1]).toContain('最低覆盖率未达标');
    expect(result.reasons[2]).toContain('高风险用例失败数超限');
  });

  it('fails when no cases were executed or the run was cancelled', () => {
    const empty = evaluatePlanCriteria({
      criteria,
      completed: 0,
      passRate: 0,
      coverage: { covered: 0, total: 0, ratio: 0 },
      highRiskFailures: 0,
      cancelled: true,
    });
    expect(empty.passed).toBe(false);
    expect(empty.reasons).toContain('运行已取消，未完成计划验收');
    expect(empty.reasons).toContain('未执行任何用例，无法判定计划达标');
  });

  it('parses endpoint refs and deduplicates invalid entries', () => {
    expect(parseEndpointRefs(['GET /todos', 'get /todos/', 'bad', 'POST /todos'])).toEqual([
      { method: 'GET', path: '/todos' },
      { method: 'POST', path: '/todos' },
    ]);
  });

  it('measures coverage against the plan scope first and falls back to all endpoints', () => {
    const executed = [{ method: 'GET', path: '/todos' }];
    const scoped = computePlanCoverage(
      executed,
      [
        { method: 'GET', path: '/todos' },
        { method: 'POST', path: '/todos' },
      ],
      [{ method: 'GET', path: '/todos' }],
    );
    expect(scoped).toMatchObject({ covered: 1, total: 2, ratio: 0.5 });
    const fallback = computePlanCoverage(
      executed,
      [],
      [
        { method: 'GET', path: '/todos' },
        { method: 'DELETE', path: '/todos/{id}' },
      ],
    );
    expect(fallback).toMatchObject({ covered: 1, total: 2, ratio: 0.5 });
  });
});

import { defaultPlanPassCriteria } from '@testmind/shared';
import { describe, expect, it } from 'vitest';
import {
  computePlanCoverage,
  evaluatePlanCriteria,
  findUncoveredPlanEndpoints,
  type PlanPassCriteria,
  parseEndpointRefs,
  resolvePlanCoverageTarget,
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

  it('reports the uncovered endpoint count in coverage failure reasons', () => {
    const result = evaluatePlanCriteria({
      criteria: defaultPlanPassCriteria(),
      completed: 3,
      passRate: 1,
      coverage: {
        covered: 1,
        total: 2,
        ratio: 0.5,
        uncovered: ['POST /todos'],
      },
      highRiskFailures: 0,
    });
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain('未覆盖 1 个接口');
    expect(result.metrics.uncovered).toEqual(['POST /todos']);
  });

  it('uses strict default acceptance criteria (100% / 100% / 0)', () => {
    expect(defaultPlanPassCriteria()).toEqual({
      minPassRate: 1,
      minCoverage: 1,
      maxHighRiskFailures: 0,
    });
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
      {
        endpoints: ['GET /todos', 'POST /todos'],
        excluded: [],
      },
      [{ method: 'GET', path: '/todos' }],
    );
    expect(scoped).toMatchObject({ covered: 1, total: 2, ratio: 0.5 });
    const fallback = computePlanCoverage(executed, { endpoints: [], excluded: [] }, [
      { method: 'GET', path: '/todos' },
      { method: 'DELETE', path: '/todos/{id}' },
    ]);
    expect(fallback).toMatchObject({ covered: 1, total: 2, ratio: 0.5 });
  });

  it('excludes excluded endpoints from the plan coverage target', () => {
    const target = resolvePlanCoverageTarget(
      {
        endpoints: ['GET /todos', 'POST /todos', 'DELETE /todos/{id}'],
        excluded: ['POST /todos'],
      },
      [{ method: 'GET', path: '/other' }],
    );
    expect(target).toEqual([
      { method: 'GET', path: '/todos' },
      { method: 'DELETE', path: '/todos/{id}' },
    ]);
    const coverage = computePlanCoverage(
      [{ method: 'GET', path: '/todos' }],
      {
        endpoints: ['GET /todos', 'POST /todos'],
        excluded: ['POST /todos'],
      },
      [],
    );
    expect(coverage).toMatchObject({ covered: 1, total: 1, ratio: 1, uncovered: [] });
  });

  it('applies exclusions to the fallback endpoints when the plan has no scope', () => {
    const target = resolvePlanCoverageTarget({ endpoints: [], excluded: ['DELETE /todos/{id}'] }, [
      { method: 'GET', path: '/todos' },
      { method: 'DELETE', path: '/todos/{id}' },
    ]);
    expect(target).toEqual([{ method: 'GET', path: '/todos' }]);
  });

  it('finds plan-scope endpoints without approved cases', () => {
    const uncovered = findUncoveredPlanEndpoints(
      [
        { method: 'GET', path: '/todos' },
        { method: 'POST', path: '/todos' },
        { method: 'DELETE', path: '/todos/{id}' },
      ],
      [{ method: 'POST', path: '/todos/' }],
    );
    expect(uncovered).toEqual(['GET /todos', 'DELETE /todos/{id}']);
  });
});

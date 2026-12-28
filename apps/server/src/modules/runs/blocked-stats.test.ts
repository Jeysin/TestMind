import { describe, expect, it } from 'vitest';
import { evaluatePlanCriteria } from './plan-criteria';
import { buildBlockedReasonSummary, computePassRate } from './run-stats';

describe('blocked statistics and plan criteria', () => {
  it('excludes blocked results from pass rate denominator', () => {
    expect(computePassRate(1, 4, 2)).toBe(0.5);
    expect(computePassRate(0, 2, 2)).toBe(0);
    expect(computePassRate(3, 3, 0)).toBe(1);
  });

  it('summarizes blocked reasons by count', () => {
    const summary = buildBlockedReasonSummary([
      { code: 'data_unbound', message: '缺少测试数据' },
      { code: 'resource_empty', message: '资源为空' },
      { code: 'data_unbound', message: '缺少测试数据' },
    ]);
    expect(summary[0]).toMatchObject({ code: 'data_unbound', count: 2 });
    expect(summary[1]).toMatchObject({ code: 'resource_empty', count: 1 });
  });

  it('fails plan evaluation when blocked cases exist', () => {
    const evaluation = evaluatePlanCriteria({
      criteria: { minPassRate: 0.8, minCoverage: 0.5, maxHighRiskFailures: 0 },
      completed: 4,
      passRate: 1,
      coverage: { covered: 2, total: 2, ratio: 1 },
      highRiskFailures: 0,
      blocked: 2,
      blockedCases: [{ caseId: 'c1', name: '查询会员', reason: '缺少测试数据' }],
    });
    expect(evaluation.passed).toBe(false);
    expect(evaluation.reasons.join(' ')).toContain('阻塞用例');
    expect(evaluation.metrics.blocked).toBe(2);
    expect(evaluation.metrics.blockedCases).toHaveLength(1);
  });
});

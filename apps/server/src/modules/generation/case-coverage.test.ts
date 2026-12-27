import { describe, expect, it } from 'vitest';
import { buildPlanCoverage, buildTargetCells, coverageCellKey } from './case-coverage';

const endpoints = [
  {
    method: 'POST',
    path: '/members/{memberId}/cards',
    summary: '开卡',
    requiresAuth: true,
    successCode: 200,
    parameters: [{ name: 'memberId', in: 'path', required: true }],
    requestSchema: {
      type: 'object',
      required: ['cardId'],
      properties: { cardId: { type: 'string' } },
    },
  },
  {
    method: 'GET',
    path: '/health',
    summary: '健康检查',
    requiresAuth: false,
    successCode: 200,
    parameters: [],
  },
];

describe('plan coverage matrix', () => {
  it('builds applicable endpoint x scenario target cells', () => {
    const cells = buildTargetCells(endpoints, [
      'positive',
      'auth',
      'not_found',
      'negative',
      'idempotency',
    ]);
    const keys = cells.map((cell) => cell.cellKey);
    expect(keys).toContain('POST /members/{memberId}/cards::positive');
    expect(keys).toContain('POST /members/{memberId}/cards::auth');
    expect(keys).toContain('POST /members/{memberId}/cards::not_found');
    expect(keys).toContain('POST /members/{memberId}/cards::negative');
    expect(keys).toContain('POST /members/{memberId}/cards::idempotency');
    expect(keys).toContain('GET /health::positive');
    expect(keys).not.toContain('GET /health::auth');
    expect(keys).not.toContain('GET /health::not_found');
  });

  it('marks linked cases as covered and exposes gaps with reasons', () => {
    const positiveKey = coverageCellKey('POST', '/members/{memberId}/cards', 'positive');
    const authKey = coverageCellKey('POST', '/members/{memberId}/cards', 'auth');
    const coverage = buildPlanCoverage({
      endpoints,
      scenarios: ['positive', 'auth'],
      linkedCases: [
        {
          id: 'case-1',
          name: '开卡成功',
          status: 'draft',
          source: 'ai',
          method: 'POST',
          path: '/members/{memberId}/cards',
          scenario: 'positive',
          validationReport: { reviewStatus: 'needs_review' },
        },
        {
          id: 'case-2',
          name: '健康检查',
          status: 'approved',
          source: 'human',
          method: 'GET',
          path: '/health',
          scenario: 'positive',
          validationReport: { reviewStatus: 'ok' },
        },
      ],
      gapReasons: { [authKey]: 'llm_missing' },
    });
    const byKey = new Map(coverage.cells.map((cell) => [cell.cellKey, cell]));
    expect(byKey.get(positiveKey)?.status).toBe('needs_review');
    expect(byKey.get(authKey)?.status).toBe('gap');
    expect(byKey.get(authKey)?.reason).toBe('llm_missing');
    expect(coverage.summary.targetCells).toBe(3);
    expect(coverage.summary.coveredCells).toBe(2);
    expect(coverage.summary.gapCells).toBe(1);
    expect(coverage.gaps.map((gap) => gap.cellKey)).toEqual([authKey]);
  });

  it('reports not-applicable reasons and reusable project cases for gaps', () => {
    const authKey = coverageCellKey('POST', '/members/{memberId}/cards', 'auth');
    const healthAuthKey = coverageCellKey('GET', '/health', 'auth');
    const healthIdempotencyKey = coverageCellKey('GET', '/health', 'idempotency');
    const coverage = buildPlanCoverage({
      endpoints,
      scenarios: ['positive', 'auth', 'idempotency'],
      linkedCases: [],
      availableCases: [
        {
          id: 'existing-auth',
          name: '未登录访问开卡',
          status: 'approved',
          source: 'human',
          method: 'POST',
          path: '/members/{memberId}/cards',
          scenario: 'auth',
          validationReport: { reviewStatus: 'ok' },
        },
      ],
    });
    expect(coverage.summary.notApplicableCells).toBe(2);
    expect(coverage.summary.reusableGapCells).toBe(1);
    const reasons = new Map(coverage.notApplicable.map((cell) => [cell.cellKey, cell.reason]));
    expect(reasons.get(healthAuthKey)).toBe('auth_not_required');
    expect(reasons.get(healthIdempotencyKey)).toBe('method_not_write');
    const authGap = coverage.gaps.find((gap) => gap.cellKey === authKey);
    expect(authGap?.availableCases?.map((item) => item.id)).toEqual(['existing-auth']);
    expect(coverage.summary.approvedCaseCount).toBe(0);
    expect(coverage.summary.draftCaseCount).toBe(0);
  });
});

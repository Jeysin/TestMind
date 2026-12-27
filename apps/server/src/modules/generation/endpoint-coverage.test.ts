import { describe, expect, it } from 'vitest';
import { buildProjectEndpointCoverage } from './endpoint-coverage';

describe('project endpoint coverage', () => {
  const endpoints = [
    {
      method: 'POST',
      path: '/members/{memberId}/cards',
      summary: '开卡',
      requiresAuth: true,
      successCode: 200,
      riskLevel: 'high',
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
      riskLevel: 'low',
      parameters: [],
    },
  ];

  it('aggregates project-level endpoint and scenario coverage', () => {
    const result = buildProjectEndpointCoverage({
      endpoints,
      cases: [
        {
          id: 'approved-positive',
          name: '开卡成功',
          status: 'approved',
          source: 'human',
          method: 'POST',
          path: '/members/{memberId}/cards',
          scenario: 'positive',
          validationReport: { reviewStatus: 'ok' },
        },
        {
          id: 'draft-auth',
          name: '未登录开卡',
          status: 'draft',
          source: 'ai',
          method: 'POST',
          path: '/members/{memberId}/cards',
          scenario: 'auth',
          validationReport: { reviewStatus: 'ok' },
        },
        {
          id: 'rejected-positive',
          name: '已拒绝',
          status: 'rejected',
          source: 'ai',
          method: 'GET',
          path: '/health',
          scenario: 'positive',
          validationReport: { reviewStatus: 'ok' },
        },
      ],
    });

    expect(result.summary.endpointTotal).toBe(2);
    expect(result.summary.endpointApproved).toBe(1);
    expect(result.summary.endpointUncovered).toBe(1);
    expect(result.summary.highRiskTotal).toBe(1);
    expect(result.summary.highRiskApproved).toBe(1);
    expect(result.summary.highRiskUncovered).toBe(0);

    const card = result.items.find((item) => item.path === '/members/{memberId}/cards');
    expect(card?.coverageStatus).toBe('approved');
    expect(card?.approvedCaseCount).toBe(1);
    expect(card?.draftCaseCount).toBe(1);
    expect(card?.scenarios.find((view) => view.scenario === 'auth')?.status).toBe('draft');
    expect(card?.scenarios.find((view) => view.scenario === 'auth')?.cases[0]?.id).toBe(
      'draft-auth',
    );
    expect(card?.scenarios.find((view) => view.scenario === 'boundary')?.status).toBe(
      'not_applicable',
    );
    expect(card?.scenarios.find((view) => view.scenario === 'exception')?.status).toBe('gap');

    const health = result.items.find((item) => item.path === '/health');
    expect(health?.coverageStatus).toBe('uncovered');
    const healthAuth = health?.scenarios.find((view) => view.scenario === 'auth');
    expect(healthAuth?.status).toBe('not_applicable');
    expect(healthAuth?.reason).toBe('auth_not_required');
    const healthIdempotency = health?.scenarios.find((view) => view.scenario === 'idempotency');
    expect(healthIdempotency?.status).toBe('not_applicable');
    expect(healthIdempotency?.reason).toBe('method_not_write');
  });

  it('marks needs_review drafts separately from clean drafts', () => {
    const result = buildProjectEndpointCoverage({
      endpoints,
      cases: [
        {
          id: 'review-case',
          name: '开卡成功',
          status: 'draft',
          source: 'ai',
          method: 'POST',
          path: '/members/{memberId}/cards',
          scenario: 'positive',
          validationReport: { reviewStatus: 'needs_review' },
        },
      ],
    });
    const card = result.items.find((item) => item.path === '/members/{memberId}/cards');
    expect(card?.coverageStatus).toBe('draft_only');
    expect(card?.reviewCaseCount).toBe(1);
    expect(card?.scenarios.find((view) => view.scenario === 'positive')?.status).toBe('review');
  });
});

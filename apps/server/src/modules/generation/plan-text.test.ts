import { describe, expect, it } from 'vitest';
import { normalizePlanDraft, stripCriteriaSentences, stripPlanCriteriaText } from './plan-text';

describe('plan-text', () => {
  it('removes sentences that restate pass criteria thresholds', () => {
    const summary =
      '本计划覆盖会员卡核心链路共 34 个接口。准入标准为整体通过率不低于 95%、范围内接口覆盖率不低于 90%，且高风险接口不允许出现任何失败用例。全部采用写接口加回读闭环验证。';
    expect(stripCriteriaSentences(summary)).toBe(
      '本计划覆盖会员卡核心链路共 34 个接口。全部采用写接口加回读闭环验证。',
    );
  });

  it('keeps normal coverage descriptions without threshold requirements', () => {
    const text = 'Comprehensive coverage of core endpoints and high-risk login flows.';
    expect(stripCriteriaSentences(text)).toBe(text);
  });

  it('strips criteria text from summary, approach and notes', () => {
    const plan = stripPlanCriteriaText({
      summary: '计划摘要。整体通过率不低于 95%。',
      strategy: {
        approach: '风险优先。接口覆盖率不低于 90%。',
        notes: ['覆盖 34 个接口', '高风险失败数不超过 0。'],
      },
    });
    expect(plan.summary).toBe('计划摘要。');
    expect(plan.strategy.approach).toBe('风险优先。');
    expect(plan.strategy.notes).toEqual(['覆盖 34 个接口']);
  });

  it('ignores untrusted pass criteria from the model and applies the strict default', () => {
    const plan = normalizePlanDraft(
      {
        name: 'AI plan',
        scope: { endpoints: ['GET /todos'], excluded: [] },
        riskLevel: 'high',
        strategy: { approach: '风险优先', scenarios: ['positive'], notes: [] },
        passCriteria: { minPassRate: 0.95, minCoverage: 0.9, maxHighRiskFailures: 5 },
        summary: '基于接口生成的计划',
      },
      'fallback',
    );
    expect(plan.passCriteria).toEqual({
      minPassRate: 1,
      minCoverage: 1,
      maxHighRiskFailures: 0,
    });
  });

  it('preserves existing pass criteria when revising a plan', () => {
    const existing = { minPassRate: 0.8, minCoverage: 0.6, maxHighRiskFailures: 2 };
    const plan = normalizePlanDraft(
      {
        name: 'AI revised plan',
        passCriteria: { minPassRate: 0.95, minCoverage: 0.9, maxHighRiskFailures: 0 },
      },
      'fallback',
      'zh-CN',
      existing,
    );
    expect(plan.passCriteria).toEqual(existing);
  });
});

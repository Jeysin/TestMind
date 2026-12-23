import { computeEndpointCoverage, type EndpointRef, parseEndpointRef } from './run-stats';

export interface PlanPassCriteria {
  minPassRate: number;
  minCoverage: number;
  maxHighRiskFailures: number;
}

export interface PlanEvaluation {
  passed: boolean;
  reasons: string[];
  criteria: PlanPassCriteria;
  metrics: {
    completed: number;
    passRate: number;
    coverageRatio: number;
    covered: number;
    total: number;
    highRiskFailures: number;
  };
}

export interface PlanEvaluationInput {
  criteria: PlanPassCriteria;
  completed: number;
  passRate: number;
  coverage: { covered: number; total: number; ratio: number };
  highRiskFailures: number;
  cancelled?: boolean;
}

export function parseEndpointRefs(refs: string[] | null | undefined): EndpointRef[] {
  const result: EndpointRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs ?? []) {
    const parsed = parseEndpointRef(ref);
    if (!parsed) continue;
    const key = `${parsed.method} ${parsed.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(parsed);
  }
  return result;
}

function formatPercent(value: number): string {
  const rounded = Math.round(value * 1000) / 10;
  return `${rounded}%`;
}

export function evaluatePlanCriteria(input: PlanEvaluationInput): PlanEvaluation {
  const { criteria } = input;
  const reasons: string[] = [];
  if (input.cancelled) {
    reasons.push('运行已取消，未完成计划验收');
  }
  if (input.completed <= 0) {
    reasons.push('未执行任何用例，无法判定计划达标');
  } else {
    if (input.passRate + 1e-9 < criteria.minPassRate) {
      reasons.push(
        `最低通过率未达标：实际 ${formatPercent(input.passRate)}，要求 ≥ ${formatPercent(criteria.minPassRate)}`,
      );
    }
    if (input.coverage.ratio + 1e-9 < criteria.minCoverage) {
      reasons.push(
        `最低覆盖率未达标：实际 ${formatPercent(input.coverage.ratio)}，要求 ≥ ${formatPercent(criteria.minCoverage)}`,
      );
    }
    if (input.highRiskFailures > criteria.maxHighRiskFailures) {
      reasons.push(
        `高风险用例失败数超限：实际 ${input.highRiskFailures}，允许 ≤ ${criteria.maxHighRiskFailures}`,
      );
    }
  }
  return {
    passed: reasons.length === 0,
    reasons,
    criteria,
    metrics: {
      completed: input.completed,
      passRate: input.passRate,
      coverageRatio: input.coverage.ratio,
      covered: input.coverage.covered,
      total: input.coverage.total,
      highRiskFailures: input.highRiskFailures,
    },
  };
}

export function computePlanCoverage(
  executed: EndpointRef[],
  planScopeRefs: EndpointRef[],
  fallbackRefs: EndpointRef[],
): { covered: number; total: number; ratio: number; uncovered: string[] } {
  const target = planScopeRefs.length > 0 ? planScopeRefs : fallbackRefs;
  return computeEndpointCoverage(executed, target);
}

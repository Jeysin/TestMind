import {
  computeEndpointCoverage,
  type EndpointRef,
  endpointKey,
  parseEndpointRef,
} from './run-stats';

export interface PlanPassCriteria {
  minPassRate: number;
  minCoverage: number;
  maxHighRiskFailures: number;
}

export interface PlanScopeLike {
  endpoints?: string[] | null;
  excluded?: string[] | null;
}

export interface BlockedCaseSummary {
  caseId: string;
  name: string;
  reason: string;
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
    uncovered: string[];
    highRiskFailures: number;
    blocked: number;
    blockedCases: BlockedCaseSummary[];
  };
}

export interface PlanEvaluationInput {
  criteria: PlanPassCriteria;
  completed: number;
  passRate: number;
  coverage: { covered: number; total: number; ratio: number; uncovered?: string[] };
  highRiskFailures: number;
  cancelled?: boolean;
  blocked?: number;
  blockedCases?: BlockedCaseSummary[];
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
  const blocked = input.blocked ?? 0;
  const blockedCases = input.blockedCases ?? [];
  if (input.cancelled) {
    reasons.push('运行已取消，未完成计划验收');
  }
  if (input.completed <= 0) {
    reasons.push('未执行任何用例，无法判定计划达标');
  } else {
    if (blocked > 0) {
      reasons.push(`存在 ${blocked} 条阻塞用例未完成验证（非产品失败），计划暂不能判定达标`);
    }
    if (input.passRate + 1e-9 < criteria.minPassRate) {
      reasons.push(
        `最低通过率未达标：实际 ${formatPercent(input.passRate)}，要求 ≥ ${formatPercent(criteria.minPassRate)}`,
      );
    }
    if (input.coverage.ratio + 1e-9 < criteria.minCoverage) {
      const uncoveredCount = input.coverage.uncovered?.length ?? 0;
      const uncoveredNote = uncoveredCount > 0 ? `（未覆盖 ${uncoveredCount} 个接口）` : '';
      reasons.push(
        `最低覆盖率未达标：实际 ${formatPercent(input.coverage.ratio)}，要求 ≥ ${formatPercent(criteria.minCoverage)}${uncoveredNote}`,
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
      uncovered: input.coverage.uncovered ?? [],
      highRiskFailures: input.highRiskFailures,
      blocked,
      blockedCases,
    },
  };
}

function uniqueEndpointRefs(refs: EndpointRef[]): EndpointRef[] {
  const seen = new Set<string>();
  const result: EndpointRef[] = [];
  for (const ref of refs) {
    const key = endpointKey(ref.method, ref.path);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

/**
 * Resolves the coverage target for a plan: plan scope endpoints excluding explicitly excluded
 * endpoints. Falls back to the supplied project endpoints only when the plan has no scope.
 */
export function resolvePlanCoverageTarget(
  scope: PlanScopeLike | null | undefined,
  fallbackRefs: EndpointRef[],
): EndpointRef[] {
  const excludedKeys = new Set(
    parseEndpointRefs(scope?.excluded).map((ref) => endpointKey(ref.method, ref.path)),
  );
  const scopedRefs = parseEndpointRefs(scope?.endpoints);
  if (scopedRefs.length > 0) {
    return uniqueEndpointRefs(
      scopedRefs.filter((ref) => !excludedKeys.has(endpointKey(ref.method, ref.path))),
    );
  }
  return uniqueEndpointRefs(
    fallbackRefs.filter((ref) => !excludedKeys.has(endpointKey(ref.method, ref.path))),
  );
}

export function computePlanCoverage(
  executed: EndpointRef[],
  scope: PlanScopeLike | null | undefined,
  fallbackRefs: EndpointRef[],
): { covered: number; total: number; ratio: number; uncovered: string[] } {
  return computeEndpointCoverage(executed, resolvePlanCoverageTarget(scope, fallbackRefs));
}

/** Returns plan-scope endpoints that have no matching covered (approved) case yet. */
export function findUncoveredPlanEndpoints(
  targetRefs: EndpointRef[],
  coveredRefs: EndpointRef[],
): string[] {
  const coveredKeys = new Set(coveredRefs.map((ref) => endpointKey(ref.method, ref.path)));
  return targetRefs
    .filter((ref) => !coveredKeys.has(endpointKey(ref.method, ref.path)))
    .map((ref) => `${ref.method.toUpperCase()} ${ref.path}`);
}

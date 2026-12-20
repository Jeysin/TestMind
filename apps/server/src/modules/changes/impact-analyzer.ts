import {
  type CaseImpactResult,
  classifyCaseImpact,
  deriveCoverageGaps,
  type ImpactCaseLike,
  type ImpactCategory,
  type OpenApiChange,
} from '@testmind/core';

export interface ImpactInputCase extends ImpactCaseLike {
  version?: number;
  tags?: string[];
}

export interface TraceRequirement {
  id: string;
  title: string;
  linkedCaseIds: string[];
}

export interface TraceFlow {
  name: string;
  endpointRefs: string[];
}

export interface ImpactItem {
  caseId: string | null;
  caseName: string;
  method: string;
  path: string;
  scenario: string;
  caseVersion: number | null;
  category: Exclude<ImpactCategory, 'unaffected'>;
  confidence: number;
  reasons: string[];
  changeIds: string[];
  needsReview: boolean;
  flows: string[];
  requirements: Array<{ id: string; title: string }>;
}

export interface ImpactAnalysisResult {
  analyzedAt: string;
  degraded: boolean;
  confidence: number;
  summary: {
    totalCases: number;
    affectedCases: number;
    willFail: number;
    assertionUpdate: number;
    coverageGap: number;
    needsReview: number;
    unaffected: number;
    flowsAffected: string[];
    requirementsAffected: Array<{ id: string; title: string }>;
  };
  items: ImpactItem[];
}

const CATEGORY_PRIORITY: Record<Exclude<ImpactCategory, 'unaffected'>, number> = {
  will_fail: 4,
  assertion_update: 3,
  needs_review: 2,
  coverage_gap: 1,
};

function flowsForEndpoint(flows: TraceFlow[], method: string, path: string): string[] {
  const ref = `${method.toUpperCase()} ${path}`;
  return flows.filter((flow) => flow.endpointRefs.includes(ref)).map((flow) => flow.name);
}

function requirementsForCase(
  requirements: TraceRequirement[],
  caseId: string,
): Array<{ id: string; title: string }> {
  return requirements
    .filter((requirement) => requirement.linkedCaseIds.includes(caseId))
    .map((requirement) => ({ id: requirement.id, title: requirement.title }));
}

export function analyzeImpact(options: {
  cases: ImpactInputCase[];
  changes: OpenApiChange[];
  flows: TraceFlow[];
  requirements: TraceRequirement[];
  degraded?: boolean;
  confidence?: number;
  suspectedEndpoints?: string[];
  degradedReason?: string;
}): ImpactAnalysisResult {
  const { cases, changes, flows, requirements } = options;
  const degraded = Boolean(options.degraded);
  const confidence = options.confidence ?? (degraded ? 0.4 : 1);
  const items: ImpactItem[] = [];
  const affectedCaseIds = new Set<string>();
  let willFail = 0;
  let assertionUpdate = 0;
  let needsReview = 0;
  let unaffected = 0;

  for (const testCase of cases) {
    const result: CaseImpactResult = classifyCaseImpact(testCase, changes);
    if (result.category && result.category !== 'unaffected') {
      affectedCaseIds.add(testCase.id);
      if (result.category === 'will_fail') willFail += 1;
      else if (result.category === 'assertion_update') assertionUpdate += 1;
      else if (result.category === 'needs_review') needsReview += 1;
      items.push({
        caseId: testCase.id,
        caseName: testCase.name,
        method: testCase.method.toUpperCase(),
        path: testCase.path,
        scenario: testCase.scenario ?? '',
        caseVersion: testCase.version ?? null,
        category: result.category,
        confidence: result.confidence,
        reasons: result.reasons,
        changeIds: result.changeIds,
        needsReview: result.needsReview,
        flows: flowsForEndpoint(flows, testCase.method, testCase.path),
        requirements: requirementsForCase(requirements, testCase.id),
      });
    } else {
      unaffected += 1;
    }
  }

  let coverageGap = 0;
  for (const gap of deriveCoverageGaps(changes)) {
    coverageGap += 1;
    items.push({
      caseId: null,
      caseName: '（建议新增用例）',
      method: gap.method,
      path: gap.path,
      scenario: 'positive',
      caseVersion: null,
      category: 'coverage_gap',
      confidence: gap.confidence,
      reasons: [gap.reason],
      changeIds: gap.changeIds,
      needsReview: gap.needsReview,
      flows: flowsForEndpoint(flows, gap.method, gap.path),
      requirements: [],
    });
  }

  if (degraded) {
    const suspected = new Set((options.suspectedEndpoints ?? []).map((item) => item.toUpperCase()));
    const reason = `降级分析：${options.degradedReason ?? '变更无法解析'}，需人工确认`;
    const degradedChangeIds = changes
      .filter((change) => change.kind === 'degraded' || change.kind === 'code_file_changed')
      .map((change) => change.id);
    let matched = 0;
    for (const testCase of cases) {
      const key = `${testCase.method.toUpperCase()} ${testCase.path}`.toUpperCase();
      if (!suspected.has(key)) continue;
      if (affectedCaseIds.has(testCase.id)) continue;
      matched += 1;
      affectedCaseIds.add(testCase.id);
      needsReview += 1;
      items.push({
        caseId: testCase.id,
        caseName: testCase.name,
        method: testCase.method.toUpperCase(),
        path: testCase.path,
        scenario: testCase.scenario ?? '',
        caseVersion: testCase.version ?? null,
        category: 'needs_review',
        confidence: 0.4,
        reasons: [reason],
        changeIds: degradedChangeIds,
        needsReview: true,
        flows: flowsForEndpoint(flows, testCase.method, testCase.path),
        requirements: requirementsForCase(requirements, testCase.id),
      });
    }
    if (matched === 0 && items.every((item) => item.category === 'coverage_gap')) {
      needsReview += 1;
      items.push({
        caseId: null,
        caseName: '（需人工确认）',
        method: '',
        path: '',
        scenario: '',
        caseVersion: null,
        category: 'needs_review',
        confidence: confidence < 0.5 ? confidence : 0.3,
        reasons: [reason],
        changeIds: degradedChangeIds,
        needsReview: true,
        flows: [],
        requirements: [],
      });
    }
  }

  items.sort(
    (a, b) =>
      CATEGORY_PRIORITY[b.category] - CATEGORY_PRIORITY[a.category] || b.confidence - a.confidence,
  );

  const flowsAffected = [...new Set(items.flatMap((item) => item.flows))];
  const requirementMap = new Map<string, { id: string; title: string }>();
  for (const item of items) {
    for (const requirement of item.requirements) requirementMap.set(requirement.id, requirement);
  }
  const affectedCount = affectedCaseIds.size;
  return {
    analyzedAt: new Date().toISOString(),
    degraded,
    confidence,
    summary: {
      totalCases: cases.length,
      affectedCases: affectedCount,
      willFail,
      assertionUpdate,
      coverageGap,
      needsReview,
      unaffected: Math.max(0, cases.length - affectedCount),
      flowsAffected,
      requirementsAffected: [...requirementMap.values()],
    },
    items,
  };
}

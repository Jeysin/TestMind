import { CASE_SCENARIOS } from '@testmind/core';
import {
  type CoverageEndpoint,
  type CoverageLinkedCase,
  scenarioNotApplicableReason,
} from './case-coverage';

export type EndpointCoverageStatus = 'approved' | 'draft_only' | 'uncovered';
export type EndpointScenarioCoverageStatus =
  'approved' | 'draft' | 'review' | 'gap' | 'not_applicable';

export interface EndpointCoverageCaseBrief {
  id: string;
  name: string;
  status: string;
  scenario: string;
  source: string | null;
  reviewStatus: string | null;
  version: number;
  lastRunStatus: string | null;
}

export interface EndpointCoverageScenarioView {
  scenario: string;
  status: EndpointScenarioCoverageStatus;
  cases: EndpointCoverageCaseBrief[];
  reason?: string;
}

export interface EndpointCoverageItem {
  method: string;
  path: string;
  summary: string | null;
  riskLevel: string | null;
  requiresAuth: boolean;
  successCode: number;
  coverageStatus: EndpointCoverageStatus;
  approvedCaseCount: number;
  draftCaseCount: number;
  reviewCaseCount: number;
  activeCaseCount: number;
  targetScenarioCells: number;
  coveredScenarioCells: number;
  gapScenarioCells: number;
  scenarios: EndpointCoverageScenarioView[];
  cases: EndpointCoverageCaseBrief[];
}

export interface EndpointCoverageSummary {
  endpointTotal: number;
  endpointApproved: number;
  endpointDraftOnly: number;
  endpointUncovered: number;
  highRiskTotal: number;
  highRiskApproved: number;
  highRiskDraftOnly: number;
  highRiskUncovered: number;
  targetScenarioCells: number;
  coveredScenarioCells: number;
  approvedScenarioCells: number;
  gapScenarioCells: number;
}

export interface EndpointCoverageResult {
  summary: EndpointCoverageSummary;
  items: EndpointCoverageItem[];
}

export interface EndpointCoverageCaseInput extends CoverageLinkedCase {
  version?: number;
  lastRunStatus?: string | null;
}

function successCodeOf(method: string, successCode?: number | null): number {
  if (typeof successCode === 'number' && successCode >= 200 && successCode < 400) {
    return successCode;
  }
  switch (method.toUpperCase()) {
    case 'POST':
      return 201;
    case 'DELETE':
      return 204;
    default:
      return 200;
  }
}

/**
 * 聚合项目级「接口 × 场景 × 用例」覆盖情况。
 * 只统计 API 用例（调用方负责过滤 type/status），`-` 语义明确为 not_applicable。
 */
export function buildProjectEndpointCoverage(input: {
  endpoints: CoverageEndpoint[];
  cases: EndpointCoverageCaseInput[];
  schemas?: Record<string, unknown>;
}): EndpointCoverageResult {
  const schemas = input.schemas ?? {};
  const activeCases = input.cases.filter((item) => !['rejected', 'archived'].includes(item.status));
  const briefOf = (item: EndpointCoverageCaseInput): EndpointCoverageCaseBrief => ({
    id: item.id,
    name: item.name,
    status: item.status,
    scenario: item.scenario,
    source: item.source ?? null,
    reviewStatus:
      typeof item.validationReport?.reviewStatus === 'string'
        ? item.validationReport.reviewStatus
        : null,
    version: item.version ?? 1,
    lastRunStatus: item.lastRunStatus ?? null,
  });

  const items: EndpointCoverageItem[] = input.endpoints.map((endpoint) => {
    const method = endpoint.method.toUpperCase();
    const cases = activeCases
      .filter((item) => item.method.toUpperCase() === method && item.path === endpoint.path)
      .map(briefOf);
    const scenarios: EndpointCoverageScenarioView[] = CASE_SCENARIOS.map((scenario) => {
      const reason = scenarioNotApplicableReason(endpoint, scenario, schemas);
      if (reason) {
        return { scenario, status: 'not_applicable' as const, cases: [], reason };
      }
      const matched = cases.filter((item) => item.scenario === scenario);
      if (matched.length === 0) {
        return { scenario, status: 'gap' as const, cases: [] };
      }
      const hasApproved = matched.some((item) => item.status === 'approved');
      const hasReview = matched.some(
        (item) => item.status !== 'approved' && item.reviewStatus === 'needs_review',
      );
      const status: EndpointScenarioCoverageStatus = hasApproved
        ? 'approved'
        : hasReview
          ? 'review'
          : 'draft';
      return { scenario, status, cases: matched };
    });

    const approvedCaseCount = cases.filter((item) => item.status === 'approved').length;
    const draftCaseCount = cases.filter((item) => item.status === 'draft').length;
    const reviewCaseCount = cases.filter(
      (item) => item.status !== 'approved' && item.reviewStatus === 'needs_review',
    ).length;
    const targetScenarios = scenarios.filter((item) => item.status !== 'not_applicable');
    const coveredScenarioCells = targetScenarios.filter((item) => item.status !== 'gap').length;
    return {
      method,
      path: endpoint.path,
      summary: endpoint.summary ?? null,
      riskLevel: endpoint.riskLevel ?? null,
      requiresAuth: Boolean(endpoint.requiresAuth),
      successCode: successCodeOf(method, endpoint.successCode),
      coverageStatus:
        approvedCaseCount > 0 ? 'approved' : cases.length > 0 ? 'draft_only' : 'uncovered',
      approvedCaseCount,
      draftCaseCount,
      reviewCaseCount,
      activeCaseCount: cases.length,
      targetScenarioCells: targetScenarios.length,
      coveredScenarioCells,
      gapScenarioCells: targetScenarios.filter((item) => item.status === 'gap').length,
      scenarios,
      cases,
    };
  });

  const highRisk = items.filter((item) => item.riskLevel === 'high');
  const targetScenarioCells = items.reduce((sum, item) => sum + item.targetScenarioCells, 0);
  const coveredScenarioCells = items.reduce((sum, item) => sum + item.coveredScenarioCells, 0);
  const gapScenarioCells = items.reduce((sum, item) => sum + item.gapScenarioCells, 0);
  const approvedScenarioCells = items.reduce(
    (sum, item) => sum + item.scenarios.filter((view) => view.status === 'approved').length,
    0,
  );

  return {
    summary: {
      endpointTotal: items.length,
      endpointApproved: items.filter((item) => item.coverageStatus === 'approved').length,
      endpointDraftOnly: items.filter((item) => item.coverageStatus === 'draft_only').length,
      endpointUncovered: items.filter((item) => item.coverageStatus === 'uncovered').length,
      highRiskTotal: highRisk.length,
      highRiskApproved: highRisk.filter((item) => item.coverageStatus === 'approved').length,
      highRiskDraftOnly: highRisk.filter((item) => item.coverageStatus === 'draft_only').length,
      highRiskUncovered: highRisk.filter((item) => item.coverageStatus === 'uncovered').length,
      targetScenarioCells,
      coveredScenarioCells,
      approvedScenarioCells,
      gapScenarioCells,
    },
    items,
  };
}

import { CASE_SCENARIOS, resolveSchema } from '@testmind/core';

export type CoverageCellStatus = 'covered_approved' | 'covered_draft' | 'needs_review' | 'gap';

export interface CoverageEndpoint {
  method: string;
  path: string;
  summary?: string | null;
  requiresAuth?: boolean | null;
  successCode?: number | null;
  riskLevel?: string | null;
  tags?: string[] | null;
  parameters?: unknown;
  requestSchema?: unknown;
  responseSchema?: unknown;
}

export interface CoverageLinkedCase {
  id: string;
  name: string;
  status: string;
  source?: string | null;
  method: string;
  path: string;
  scenario: string;
  validationReport?: Record<string, unknown> | null;
}

export interface CoverageCaseBrief {
  id: string;
  name: string;
  status: string;
  source: string | null;
  reviewStatus: string | null;
}

export interface CoverageCell {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  status: CoverageCellStatus;
  case?: CoverageCaseBrief;
  caseCount: number;
  reason?: string;
}

export interface CoverageGap {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  reason: string;
  summary: string | null;
  requiresAuth: boolean;
  successCode: number;
  /** 项目内同接口同场景、尚未关联到当前计划的有效用例（含草稿）。 */
  availableCases?: CoverageCaseBrief[];
}

export interface CoverageNotApplicableCell {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  reason: NotApplicableReason;
}

export type NotApplicableReason =
  | 'unsupported_scenario'
  | 'auth_not_required'
  | 'no_path_params'
  | 'no_required_input'
  | 'no_typed_input'
  | 'no_boundary_constraint'
  | 'method_not_write';

export interface CoverageEndpointBrief {
  method: string;
  path: string;
  summary: string | null;
  requiresAuth: boolean;
  successCode: number;
  riskLevel: string | null;
}

export interface CoverageSummary {
  targetCells: number;
  coveredCells: number;
  approvedCells: number;
  draftCells: number;
  reviewCells: number;
  gapCells: number;
  endpointTotal: number;
  endpointCovered: number;
  endpointApproved: number;
  /** 不适用于对应接口的场景格数量（不计入目标，也不算缺口）。 */
  notApplicableCells: number;
  /** 存在项目内可复用已有用例的缺口格数量。 */
  reusableGapCells: number;
  linkedCaseCount: number;
  approvedCaseCount: number;
  draftCaseCount: number;
  needsReviewCaseCount: number;
}

export interface CoveragePlanResult {
  scenarios: string[];
  endpoints: CoverageEndpointBrief[];
  cells: CoverageCell[];
  gaps: CoverageGap[];
  notApplicable: CoverageNotApplicableCell[];
  summary: CoverageSummary;
}

export function coverageCellKey(method: string, path: string, scenario: string): string {
  return `${method.toUpperCase()} ${path}::${scenario}`;
}

function selectedScenarios(scenarios: string[] | null | undefined): string[] {
  const valid = (scenarios ?? []).filter((item) =>
    (CASE_SCENARIOS as readonly string[]).includes(item),
  );
  const unique = [...new Set(valid)];
  return unique.length > 0 ? unique : ['positive'];
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function endpointParameters(endpoint: CoverageEndpoint): Array<Record<string, unknown>> {
  if (!Array.isArray(endpoint.parameters)) return [];
  return endpoint.parameters
    .map((item) => recordOf(item))
    .filter((item): item is Record<string, unknown> => Boolean(item));
}

function hasBoundaryKeyword(schema: Record<string, unknown>, depth = 0): boolean {
  if (depth > 2) return false;
  for (const key of [
    'enum',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'minLength',
    'maxLength',
    'minItems',
    'maxItems',
    'pattern',
  ]) {
    if (key in schema && schema[key] !== undefined) return true;
  }
  const properties = recordOf(schema.properties);
  if (properties) {
    for (const property of Object.values(properties)) {
      const resolved = recordOf(property);
      if (resolved && hasBoundaryKeyword(resolved, depth + 1)) return true;
    }
  }
  const items = recordOf(schema.items);
  if (items && hasBoundaryKeyword(items, depth + 1)) return true;
  return false;
}

/** Returns why a scenario does not apply to an endpoint, or null when it applies. */
export function scenarioNotApplicableReason(
  endpoint: CoverageEndpoint,
  scenario: string,
  schemas: Record<string, unknown> = {},
): NotApplicableReason | null {
  const method = endpoint.method.toUpperCase();
  const hasPathParams = /\{[^}]+\}/.test(endpoint.path);
  const requestSchema = resolveSchema(schemas, endpoint.requestSchema);
  const parameters = endpointParameters(endpoint);
  const requiredParams = parameters.some((item) => item.required === true);
  const requiredBodyFields = Array.isArray(requestSchema?.required)
    ? requestSchema.required.map(String)
    : [];
  const bodyProperties = recordOf(requestSchema?.properties);
  const hasBodyFields = Boolean(bodyProperties && Object.keys(bodyProperties).length > 0);
  const hasTypedInput =
    hasBodyFields ||
    requiredBodyFields.length > 0 ||
    parameters.some((item) => item.name && (item.schema || item.in));
  const hasBoundary =
    (requestSchema ? hasBoundaryKeyword(requestSchema) : false) ||
    parameters.some((item) => {
      const schema = recordOf(item.schema);
      return schema ? hasBoundaryKeyword(schema) : false;
    });

  switch (scenario) {
    case 'positive':
      return null;
    case 'auth':
      return endpoint.requiresAuth ? null : 'auth_not_required';
    case 'not_found':
      return hasPathParams ? null : 'no_path_params';
    case 'negative':
      return requiredParams || requiredBodyFields.length > 0 || method === 'POST'
        ? null
        : 'no_required_input';
    case 'exception':
      return hasTypedInput ? null : 'no_typed_input';
    case 'boundary':
      return hasBoundary ? null : 'no_boundary_constraint';
    case 'idempotency':
      return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? null : 'method_not_write';
    default:
      return 'unsupported_scenario';
  }
}

export function isScenarioApplicable(
  endpoint: CoverageEndpoint,
  scenario: string,
  schemas: Record<string, unknown> = {},
): boolean {
  return scenarioNotApplicableReason(endpoint, scenario, schemas) === null;
}

function defaultSuccessCode(method: string, successCode?: number | null): number {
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

export interface CoverageTargetCell {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  summary: string | null;
  successCode: number;
  requiresAuth: boolean;
}

/** Deterministically derives the plan's target coverage matrix (endpoint x scenario). */
export function buildTargetCells(
  endpoints: CoverageEndpoint[],
  scenarios: string[],
  schemas: Record<string, unknown> = {},
): CoverageTargetCell[] {
  const selected = selectedScenarios(scenarios);
  const cells: CoverageTargetCell[] = [];
  for (const endpoint of endpoints) {
    const method = endpoint.method.toUpperCase();
    for (const scenario of selected) {
      if (!isScenarioApplicable(endpoint, scenario, schemas)) continue;
      cells.push({
        cellKey: coverageCellKey(method, endpoint.path, scenario),
        method,
        path: endpoint.path,
        scenario,
        summary: endpoint.summary ?? null,
        successCode: defaultSuccessCode(method, endpoint.successCode),
        requiresAuth: Boolean(endpoint.requiresAuth),
      });
    }
  }
  return cells;
}

export function buildPlanCoverage(input: {
  endpoints: CoverageEndpoint[];
  scenarios: string[];
  schemas?: Record<string, unknown>;
  linkedCases: CoverageLinkedCase[];
  /** 项目内全部有效接口用例，用于提示缺口可复用的已有用例。 */
  availableCases?: CoverageLinkedCase[];
  gapReasons?: Record<string, string>;
}): CoveragePlanResult {
  const schemas = input.schemas ?? {};
  const scenarios = selectedScenarios(input.scenarios);
  const linkedCases = input.linkedCases.filter(
    (item) => !['rejected', 'archived'].includes(item.status),
  );
  const linkedIds = new Set(linkedCases.map((item) => item.id));
  const availableCases = (input.availableCases ?? []).filter(
    (item) => !['rejected', 'archived'].includes(item.status) && !linkedIds.has(item.id),
  );
  const availableByKey = new Map<string, CoverageCaseBrief[]>();
  for (const item of availableCases) {
    const key = coverageCellKey(item.method, item.path, item.scenario);
    const reportStatus =
      typeof item.validationReport?.reviewStatus === 'string'
        ? item.validationReport.reviewStatus
        : null;
    const list = availableByKey.get(key) ?? [];
    list.push({
      id: item.id,
      name: item.name,
      status: item.status,
      source: item.source ?? null,
      reviewStatus: reportStatus,
    });
    availableByKey.set(key, list);
  }
  for (const list of availableByKey.values()) {
    list.sort((left, right) => {
      const rank = (status: string) => (status === 'approved' ? 0 : status === 'draft' ? 1 : 2);
      return rank(left.status) - rank(right.status);
    });
  }
  const gapReasons = input.gapReasons ?? {};

  const cells: CoverageCell[] = [];
  const notApplicable: CoverageNotApplicableCell[] = [];
  for (const endpoint of input.endpoints) {
    const method = endpoint.method.toUpperCase();
    for (const scenario of scenarios) {
      const key = coverageCellKey(method, endpoint.path, scenario);
      const notApplicableReason = scenarioNotApplicableReason(endpoint, scenario, schemas);
      if (notApplicableReason) {
        notApplicable.push({
          cellKey: key,
          method,
          path: endpoint.path,
          scenario,
          reason: notApplicableReason,
        });
        continue;
      }
      const matches = linkedCases.filter(
        (item) =>
          item.method.toUpperCase() === method &&
          item.path === endpoint.path &&
          item.scenario === scenario,
      );
      if (matches.length === 0) {
        cells.push({
          cellKey: key,
          method,
          path: endpoint.path,
          scenario,
          status: 'gap',
          caseCount: 0,
          reason: gapReasons[key] ?? 'no_case',
        });
        continue;
      }
      const approved = matches.find((item) => item.status === 'approved');
      const review = matches.find(
        (item) =>
          item.status !== 'approved' &&
          item.validationReport &&
          item.validationReport.reviewStatus === 'needs_review',
      );
      const primary = approved ?? review ?? matches[0];
      const reviewStatus =
        typeof primary.validationReport?.reviewStatus === 'string'
          ? primary.validationReport.reviewStatus
          : null;
      let status: CoverageCellStatus;
      if (approved) status = 'covered_approved';
      else if (review) status = 'needs_review';
      else status = 'covered_draft';
      cells.push({
        cellKey: key,
        method,
        path: endpoint.path,
        scenario,
        status,
        case: {
          id: primary.id,
          name: primary.name,
          status: primary.status,
          source: primary.source ?? null,
          reviewStatus,
        },
        caseCount: matches.length,
      });
    }
  }

  const endpoints: CoverageEndpointBrief[] = input.endpoints.map((endpoint) => ({
    method: endpoint.method.toUpperCase(),
    path: endpoint.path,
    summary: endpoint.summary ?? null,
    requiresAuth: Boolean(endpoint.requiresAuth),
    successCode: defaultSuccessCode(endpoint.method, endpoint.successCode),
    riskLevel: endpoint.riskLevel ?? null,
  }));

  const gaps: CoverageGap[] = cells
    .filter((cell) => cell.status === 'gap')
    .map((cell) => {
      const endpoint = input.endpoints.find(
        (item) => item.method.toUpperCase() === cell.method && item.path === cell.path,
      );
      const available = availableByKey.get(cell.cellKey);
      return {
        cellKey: cell.cellKey,
        method: cell.method,
        path: cell.path,
        scenario: cell.scenario,
        reason: cell.reason ?? 'no_case',
        summary: endpoint?.summary ?? null,
        requiresAuth: Boolean(endpoint?.requiresAuth),
        successCode: defaultSuccessCode(cell.method, endpoint?.successCode),
        ...(available && available.length > 0 ? { availableCases: available } : {}),
      };
    });

  const approvedCells = cells.filter((cell) => cell.status === 'covered_approved').length;
  const reviewCells = cells.filter((cell) => cell.status === 'needs_review').length;
  const draftCells = cells.filter((cell) => cell.status === 'covered_draft').length;
  const gapCells = cells.filter((cell) => cell.status === 'gap').length;
  const coveredEndpointKeys = new Set(
    cells.filter((cell) => cell.status !== 'gap').map((cell) => `${cell.method} ${cell.path}`),
  );
  const approvedEndpointKeys = new Set(
    cells
      .filter((cell) => cell.status === 'covered_approved')
      .map((cell) => `${cell.method} ${cell.path}`),
  );
  const approvedCaseCount = linkedCases.filter((item) => item.status === 'approved').length;
  const draftCaseCount = linkedCases.filter((item) => item.status === 'draft').length;
  const needsReviewCaseCount = linkedCases.filter(
    (item) => item.status !== 'approved' && item.validationReport?.reviewStatus === 'needs_review',
  ).length;

  return {
    scenarios,
    endpoints,
    cells,
    gaps,
    notApplicable,
    summary: {
      targetCells: cells.length,
      coveredCells: approvedCells + draftCells + reviewCells,
      approvedCells,
      draftCells,
      reviewCells,
      gapCells,
      endpointTotal: input.endpoints.length,
      endpointCovered: coveredEndpointKeys.size,
      endpointApproved: approvedEndpointKeys.size,
      notApplicableCells: notApplicable.length,
      reusableGapCells: gaps.filter((gap) => (gap.availableCases?.length ?? 0) > 0).length,
      linkedCaseCount: linkedCases.length,
      approvedCaseCount,
      draftCaseCount,
      needsReviewCaseCount,
    },
  };
}

import {
  apiDownload,
  apiFetchBlob,
  apiRequest,
  type SessionTokens,
  type SessionUser,
} from './http';

export type { SessionTokens, SessionUser };

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type ProjectSyncStatus =
  'unlinked' | 'unscanned' | 'syncing' | 'synced' | 'pending' | 'failed';

export interface ProjectSyncInfo {
  status: ProjectSyncStatus;
  repoLinked: boolean;
  latestEventAt: string | null;
  latestEventTitle: string;
  latestEventStatus: string | null;
  pendingProposals: number;
  syncingEvents: number;
  lastScanAt?: string | null;
  lastScanError?: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  repoUrl: string;
  repoBranch: string;
  modelConfigId: string | null;
  contentLocale?: 'zh-CN' | 'en-US' | null;
  effectiveContentLocale?: 'zh-CN' | 'en-US';
  role?: 'owner' | 'admin' | 'member' | 'viewer';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  syncStatus?: ProjectSyncStatus;
  sync?: ProjectSyncInfo;
}

export interface ProjectModelRef {
  id: string;
  name: string;
  provider: string;
  model: string;
  baseUrl?: string;
  enabled: boolean;
  isDefault?: boolean;
}

export interface ProjectSystemModelSummary {
  id: string;
  title: string;
  version: number;
  sourceType: string;
  sourceRef: string;
  summary: string;
  riskProfile: { high: number; medium: number; low: number };
  createdAt: string;
}

export interface ProjectRecentRun {
  id: string;
  name: string;
  type: string;
  status: string;
  stats?: Record<string, unknown>;
  createdAt: string;
  finishedAt: string | null;
}

export interface ProjectOverview {
  project: Project;
  role?: string;
  sync: ProjectSyncInfo;
  counts: {
    members: number;
    environments: number;
    secrets: number;
    endpoints: number;
    flows: number;
    highRiskEndpoints: number;
    testPlans: number;
    testCases: number;
    suites: number;
    dataSets: number;
    perfScenarios: number;
    uiCases: number;
    runs: number;
    runsSucceeded: number;
    runsFailed: number;
    runsRunning: number;
    defects: number;
    openDefects: number;
    openHighDefects: number;
    generationTasks: number;
    runningTasks: number;
  };
  modelConfig: ProjectModelRef | null;
  defaultModelConfig: ProjectModelRef | null;
  systemModel: ProjectSystemModelSummary | null;
  recentRuns: ProjectRecentRun[];
}

export interface InstanceUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  locale?: 'zh-CN' | 'en-US' | null;
  createdAt: string;
  projectCount?: number;
}

export interface Member {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: 'owner' | 'admin' | 'member' | 'viewer';
  createdAt: string;
}

export type DataProvisioningMode = 'allow' | 'read_only';

export interface EnvironmentDataPolicy {
  provisioningMode: DataProvisioningMode;
  allowSeedScripts: boolean;
  cleanupDelaySeconds?: number;
}

export type IsolationLevel = 'shared' | 'ephemeral' | 'hermetic';
export type EnvironmentKind = 'attached' | 'managed';

export interface EnvironmentBlueprint {
  sut?: {
    image: string;
    command?: string[];
    env?: Record<string, string>;
    port?: number;
    healthPath?: string;
    startTimeoutSec?: number;
    volumes?: Array<{ hostPath: string; containerPath: string; readOnly?: boolean }>;
  };
  infra?: Array<'postgres' | 'redis' | 'minio'>;
  keepAliveSeconds?: number;
}

export interface Environment {
  id: string;
  projectId: string;
  name: string;
  baseUrl: string;
  variables: Record<string, string>;
  dataPolicy?: EnvironmentDataPolicy | null;
  kind?: EnvironmentKind;
  isolation?: IsolationLevel;
  doubles?: string[];
  blueprint?: EnvironmentBlueprint | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentIsolationInput {
  kind?: EnvironmentKind;
  isolation?: IsolationLevel;
  doubles?: string[];
  blueprint?: EnvironmentBlueprint;
}

export interface SecretItem {
  id: string;
  projectId: string;
  environmentId: string | null;
  key: string;
  description: string;
  valueMasked: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelConfig {
  id: string;
  name: string;
  provider: 'openai-compatible' | 'anthropic';
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  isDefault: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  projectId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  detail: Record<string, unknown>;
  requestId: string | null;
  ip: string | null;
  createdAt: string;
}

export interface DashboardSyncBreakdown {
  synced: number;
  pending: number;
  syncing: number;
  failed: number;
  unlinked: number;
  unscanned: number;
}

export interface DashboardSummary {
  projects: { total: number; sync: DashboardSyncBreakdown };
  assets: {
    testPlans: number;
    testCases: number;
    apiCases: number;
    uiCases: number;
    suites: number;
    dataSets: number;
    perfScenarios: number;
  };
  runs: {
    total: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    running: number;
    passRate: number | null;
  };
  defects: { total: number; open: number; openHigh: number };
  generation: { total: number; active: number };
  models: {
    enabled: number;
    defaultModel: { name: string; provider: string; model: string } | null;
  };
  recentProjects: Project[];
  recentRuns: Array<{
    id: string;
    projectId: string;
    projectName: string;
    name: string;
    type: string;
    status: string;
    createdAt: string;
    finishedAt: string | null;
  }>;
}

export interface InstanceMeta {
  defaultLocale: 'zh-CN' | 'en-US';
  supportedLocales: Array<'zh-CN' | 'en-US'>;
}

export const metaApi = {
  get: () => apiRequest<InstanceMeta>('/meta', { skipAuth: true }),
};

export const dashboardApi = {
  summary: () => apiRequest<DashboardSummary>('/dashboard/summary'),
};

export const authApi = {
  setupStatus: () =>
    apiRequest<{ setupRequired: boolean }>('/auth/setup-status', { skipAuth: true }),
  setup: (body: { email: string; password: string; name: string }) =>
    apiRequest<SessionTokens>('/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuth: true,
    }),
  login: (body: { email: string; password: string }) =>
    apiRequest<SessionTokens>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
      skipAuth: true,
    }),
  logout: (refreshToken: string) =>
    apiRequest<{ ok: boolean }>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
      skipAuth: true,
    }),
  me: () => apiRequest<SessionUser>('/auth/me'),
};

export const projectsApi = {
  list: (params: { page?: number; pageSize?: number } = {}) =>
    apiRequest<Paginated<Project>>(
      `/projects?page=${params.page ?? 1}&pageSize=${params.pageSize ?? 100}`,
    ),
  create: (body: {
    name: string;
    description?: string;
    repoUrl?: string;
    repoBranch?: string;
    modelConfigId?: string | null;
    contentLocale?: 'zh-CN' | 'en-US' | null;
  }) => apiRequest<Project>('/projects', { method: 'POST', body: JSON.stringify(body) }),
  get: (projectId: string) => apiRequest<Project>(`/projects/${projectId}`),
  overview: (projectId: string) => apiRequest<ProjectOverview>(`/projects/${projectId}/overview`),
  update: (
    projectId: string,
    body: {
      name?: string;
      description?: string;
      repoUrl?: string;
      repoBranch?: string;
      modelConfigId?: string | null;
      contentLocale?: 'zh-CN' | 'en-US' | null;
    },
  ) =>
    apiRequest<Project>(`/projects/${projectId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}`, { method: 'DELETE' }),
};

export const usersApi = {
  list: () => apiRequest<{ items: InstanceUser[] }>('/users'),
  create: (body: { email: string; password: string; name: string; role?: 'admin' | 'user' }) =>
    apiRequest<InstanceUser>('/users', { method: 'POST', body: JSON.stringify(body) }),
  updateMe: (body: { locale?: 'zh-CN' | 'en-US' | null }) =>
    apiRequest<SessionUser>('/users/me', { method: 'PATCH', body: JSON.stringify(body) }),
};

export const membersApi = {
  list: (projectId: string) => apiRequest<{ items: Member[] }>(`/projects/${projectId}/members`),
  add: (projectId: string, body: { email: string; role: Member['role'] }) =>
    apiRequest<Member>(`/projects/${projectId}/members`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateRole: (projectId: string, memberId: string, role: Member['role']) =>
    apiRequest<Member>(`/projects/${projectId}/members/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  remove: (projectId: string, memberId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/members/${memberId}`, {
      method: 'DELETE',
    }),
};

export const environmentsApi = {
  list: (projectId: string) =>
    apiRequest<{ items: Environment[] }>(`/projects/${projectId}/environments`),
  create: (
    projectId: string,
    body: {
      name: string;
      baseUrl?: string;
      variables?: Record<string, string>;
      dataPolicy?: Partial<EnvironmentDataPolicy>;
    } & EnvironmentIsolationInput,
  ) =>
    apiRequest<Environment>(`/projects/${projectId}/environments`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    id: string,
    body: {
      name?: string;
      baseUrl?: string;
      variables?: Record<string, string>;
      dataPolicy?: Partial<EnvironmentDataPolicy>;
    } & EnvironmentIsolationInput,
  ) =>
    apiRequest<Environment>(`/projects/${projectId}/environments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, id: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/environments/${id}`, {
      method: 'DELETE',
    }),
};

export const secretsApi = {
  list: (projectId: string) =>
    apiRequest<{ items: SecretItem[] }>(`/projects/${projectId}/secrets`),
  create: (
    projectId: string,
    body: { key: string; value: string; description?: string; environmentId?: string | null },
  ) =>
    apiRequest<SecretItem>(`/projects/${projectId}/secrets`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    id: string,
    body: { value?: string; description?: string; environmentId?: string | null },
  ) =>
    apiRequest<SecretItem>(`/projects/${projectId}/secrets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, id: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/secrets/${id}`, { method: 'DELETE' }),
};

export const modelsApi = {
  list: () => apiRequest<{ items: ModelConfig[] }>('/model-configs'),
  create: (body: {
    name: string;
    provider: ModelConfig['provider'];
    baseUrl: string;
    model: string;
    apiKey: string;
    isDefault?: boolean;
    enabled?: boolean;
  }) =>
    apiRequest<ModelConfig>('/model-configs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    id: string,
    body: Partial<{
      name: string;
      provider: ModelConfig['provider'];
      baseUrl: string;
      model: string;
      apiKey: string;
      isDefault: boolean;
      enabled: boolean;
    }>,
  ) =>
    apiRequest<ModelConfig>(`/model-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (id: string) =>
    apiRequest<{ ok: boolean }>(`/model-configs/${id}`, {
      method: 'DELETE',
    }),
};

export const auditApi = {
  list: (projectId: string) =>
    apiRequest<Paginated<AuditLog>>(`/projects/${projectId}/audit-logs?page=1&pageSize=100`),
};

export type RequestBodyKind = 'none' | 'json' | 'form' | 'multipart' | 'unknown';
export type ResponseBodyKind = 'none' | 'json' | 'unknown';

export interface EndpointGap {
  target: 'request' | 'response' | 'parameters';
  code: string;
  message: string;
}

export interface EndpointAnalysisMeta {
  source?: 'openapi' | 'annotation' | 'ast' | 'ai' | 'manual' | 'none';
  confidence?: 'declared' | 'inferred' | 'unknown';
  analyzer?: string;
  sourceFile?: string;
  sourceLine?: number;
  notes?: string[];
  aiAssisted?: boolean;
  requestBodyKind?: RequestBodyKind;
  responseBodyKind?: ResponseBodyKind;
  gaps?: EndpointGap[];
}

export interface SystemEndpoint {
  id: string;
  modelId: string;
  method: string;
  path: string;
  operationId: string | null;
  summary: string | null;
  tags: string[];
  parameters: Array<{
    name?: string;
    in?: string;
    required?: boolean;
    schema?: unknown;
    description?: string;
    [key: string]: unknown;
  }>;
  requestSchema: unknown;
  responseSchema: unknown;
  requestContentType?: string | null;
  analysis?: EndpointAnalysisMeta;
  successCode: number;
  requiresAuth: boolean;
  riskLevel: 'high' | 'medium' | 'low';
  source: string;
}

export interface SystemFlow {
  id: string;
  modelId: string;
  name: string;
  description: string;
  endpointRefs: string[];
  riskLevel: 'high' | 'medium' | 'low';
}

export interface SystemModel {
  id: string;
  projectId: string;
  version: number;
  sourceType: string;
  sourceRef: string;
  title: string;
  apiVersion: string;
  summary: string;
  riskProfile: { high: number; medium: number; low: number };
  schemas: Record<string, unknown>;
  createdAt: string;
  endpoints: SystemEndpoint[];
  flows: SystemFlow[];
}

export interface TestPlan {
  id: string;
  projectId: string;
  modelId: string | null;
  name: string;
  scope: { endpoints: string[]; excluded: string[] };
  riskLevel: 'high' | 'medium' | 'low';
  strategy: { approach: string; scenarios: string[]; notes?: string[] };
  passCriteria: { minPassRate: number; minCoverage: number; maxHighRiskFailures: number };
  summary: string;
  status: 'draft' | 'approved' | 'archived';
  fixtureIds?: string[];
  defaultDataSetId?: string | null;
  caseCount?: number;
  approvedCaseCount?: number;
  scopeEndpointCount?: number;
  coveredScopeEndpointCount?: number;
  uncoveredScopeEndpoints?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanCoverageCell {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  status: 'covered_approved' | 'covered_draft' | 'needs_review' | 'gap';
  case?: {
    id: string;
    name: string;
    status: string;
    source: string | null;
    reviewStatus: string | null;
  };
  caseCount: number;
  reason?: string;
}

export interface PlanCoverageGap {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  reason: string;
  summary: string | null;
  requiresAuth: boolean;
  successCode: number;
  availableCases?: Array<{
    id: string;
    name: string;
    status: string;
    source: string | null;
    reviewStatus: string | null;
  }>;
}

export interface PlanCoverageNotApplicableCell {
  cellKey: string;
  method: string;
  path: string;
  scenario: string;
  reason: string;
}

export interface PlanCoverageEndpoint {
  method: string;
  path: string;
  summary: string | null;
  requiresAuth: boolean;
  successCode: number;
  riskLevel: string | null;
}

export interface PlanCoverage {
  planId: string;
  planName: string;
  scenarios: string[];
  endpoints: PlanCoverageEndpoint[];
  cells: PlanCoverageCell[];
  gaps: PlanCoverageGap[];
  notApplicable?: PlanCoverageNotApplicableCell[];
  summary: {
    targetCells: number;
    coveredCells: number;
    approvedCells: number;
    draftCells: number;
    reviewCells: number;
    gapCells: number;
    endpointTotal: number;
    endpointCovered: number;
    endpointApproved: number;
    notApplicableCells?: number;
    reusableGapCells?: number;
    linkedCaseCount?: number;
    approvedCaseCount?: number;
    draftCaseCount?: number;
    needsReviewCaseCount?: number;
  };
}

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

export interface EndpointCoverageResult {
  modelId: string | null;
  modelVersion: number | null;
  summary: {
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
  };
  items: EndpointCoverageItem[];
}

export type DataRequirementKind = 'entity' | 'state' | 'scalar' | 'boundary';

export type VariableBindingType =
  | 'literal'
  | 'env'
  | 'dataset'
  | 'data_resource'
  | 'fixture'
  | 'extraction'
  | 'generator'
  | 'builtin';

export interface DataRequirement {
  variable: string;
  description?: string;
  kind?: DataRequirementKind;
  entity?: string;
  condition?: string;
  required?: boolean;
  suggestedProviders?: VariableBindingType[];
}

export interface VariableBinding {
  type: VariableBindingType;
  key?: string;
  value?: string;
  fixtureId?: string;
  variable?: string;
  generator?: string;
}

export interface CaseVariableDefinition {
  name: string;
  source?: string;
  example?: string;
  binding?: VariableBinding;
  [key: string]: unknown;
}

export interface TestCase {
  id: string;
  projectId: string;
  planId: string | null;
  planIds?: string[];
  modelId: string | null;
  type: string;
  name: string;
  description: string;
  method: string;
  path: string;
  scenario: string;
  request: Record<string, unknown>;
  assertions: Array<Record<string, unknown>>;
  variables: Array<Record<string, unknown>>;
  dataRequirements?: DataRequirement[];
  fixtureIds?: string[];
  source: string;
  confidence: number;
  assertionStrength: number;
  validationReport: Record<string, unknown>;
  status: 'draft' | 'approved' | 'rejected' | 'archived';
  taskId: string | null;
  version: number;
  tags: string[];
  scripts: { pre?: string; post?: string };
  extractions: Array<Record<string, unknown>>;
  steps?: UiStepView[];
  platform?: string;
  healCount?: number;
  consecutiveHealCount?: number;
  uiHealthStatus?: string;
  lastHealedAt?: string | null;
  lastVerifiedAt: string | null;
  lastRunStatus: string | null;
  runCount: number;
  passCount: number;
  avgDurationMs: number;
  stabilityScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface CaseVersionSummary {
  id: string;
  version: number;
  changeSummary: string;
  createdBy: string | null;
  createdAt: string;
}

export interface CaseVersion extends CaseVersionSummary {
  caseId: string;
  projectId: string;
  snapshot: Record<string, unknown>;
}

export interface CaseDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface CaseRecentResult {
  id: string;
  runId: string;
  status: string;
  durationMs: number;
  iteration: number;
  error: string | null;
  healed?: boolean;
  assertionResults: Array<Record<string, unknown>>;
  executedAt: string;
  runName: string | null;
  runTrigger: string | null;
}

export interface TestCaseDetail extends TestCase {
  versions: CaseVersionSummary[];
  recentResults: CaseRecentResult[];
}

export interface TestSuite {
  id: string;
  projectId: string;
  name: string;
  description: string;
  type: 'smoke' | 'regression' | 'custom' | string;
  caseIds: string[];
  fixtureIds?: string[];
  defaultDataSetId?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TestDataSet {
  id: string;
  projectId: string;
  name: string;
  description: string;
  rows: Array<Record<string, unknown>>;
  createdAt: string;
  updatedAt: string;
}

export interface BlockedCaseSummary {
  caseId: string;
  name: string;
  reason: string;
}

export interface BlockedReasonSummary {
  code: string;
  message?: string;
  count: number;
}

export interface FixtureWarning {
  fixtureId?: string;
  fixtureName?: string;
  phase?: string;
  scope?: string;
  error?: string;
}

export interface PlanEvaluation {
  passed: boolean;
  reasons: string[];
  criteria: { minPassRate: number; minCoverage: number; maxHighRiskFailures: number };
  metrics: {
    completed: number;
    passRate: number;
    coverageRatio: number;
    covered: number;
    total: number;
    uncovered?: string[];
    highRiskFailures: number;
    blocked?: number;
    blockedCases?: BlockedCaseSummary[];
  };
}

export interface RunStats {
  total?: number;
  completed?: number;
  passed?: number;
  failed?: number;
  errors?: number;
  blocked?: number;
  blockedReasons?: BlockedReasonSummary[];
  blockedCases?: BlockedCaseSummary[];
  fixtureWarnings?: FixtureWarning[];
  passRate?: number;
  progress?: number;
  durationMs?: number;
  iterations?: number;
  cases?: number;
  endpointCoverage?: { covered: number; total: number; ratio: number; uncovered?: string[] };
  failureReasons?: Array<{ reason: string; count: number }>;
  planEvaluation?: PlanEvaluation | null;
  options?: { timeoutMs?: number; retries?: number };
}

export interface TestRun {
  id: string;
  projectId: string;
  suiteId: string | null;
  suiteName?: string | null;
  planId?: string | null;
  planName?: string | null;
  planSnapshot?: Record<string, unknown>;
  environmentId: string | null;
  environmentName?: string | null;
  dataSetId: string | null;
  dataSetName?: string | null;
  fixtureIds?: string[];
  caseIds: string[];
  name: string;
  type: string;
  trigger: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked';
  stats: RunStats;
  shareToken: string | null;
  createdBy: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface AssertionResultView {
  type: string;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
  message?: string;
}

export interface BlockedReasonView {
  code: string;
  message: string;
  variable?: string;
  provider?: { type: string; key?: string };
  fixtureId?: string | null;
  suggestion?: string;
}

export interface DataTraceRequirementView {
  variable: string;
  required?: boolean;
  status: 'resolved' | 'missing' | 'error' | string;
  source?: string;
  key?: string;
  fixtureRunId?: string;
  maskedValue?: string;
  durationMs?: number;
  code?: string;
  message?: string;
}

export interface DataTraceView {
  requirements?: DataTraceRequirementView[];
  unresolved?: string[];
}

export interface FixtureStepEvidence {
  index: number;
  name?: string;
  kind: 'http' | 'db_seed' | string;
  method: string;
  path?: string;
  seedScriptId?: string;
  status: string;
  durationMs: number;
  request?: Record<string, unknown>;
  response?: Record<string, unknown> | null;
  assertions?: unknown[];
  extractedVariables?: Record<string, string>;
  affectedRows?: number;
  error?: string;
  blockedReason?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface FixtureRunRecord {
  id: string;
  projectId?: string;
  environmentId?: string | null;
  runId?: string | null;
  resultId?: string | null;
  fixtureId?: string | null;
  fixtureSnapshot?: Record<string, unknown>;
  scope?: string;
  phase: string;
  status: string;
  steps?: FixtureStepEvidence[];
  durationMs?: number;
  error?: string | null;
  executedAt: string;
  [key: string]: unknown;
}

export interface RunResult {
  id: string;
  caseId: string | null;
  caseName: string;
  type?: string;
  method: string;
  path: string;
  scenario: string;
  tags: string[];
  caseVersion: number;
  caseSnapshot?: Record<string, unknown>;
  iteration: number;
  status: 'passed' | 'failed' | 'error' | 'blocked';
  durationMs: number;
  error: string | null;
  blockedReason?: BlockedReasonView | null;
  dataTrace?: DataTraceView;
  fixtureRuns?: FixtureRunRecord[];
  assertions: AssertionResultView[];
  failedAssertions: AssertionResultView[];
  healed?: boolean;
  healRecords?: UiHealRecordView[];
  steps?: UiStepResultView[];
  snapshot?: UiSnapshotView | null;
  reviewSuggestions?: UiReviewSuggestionView[];
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  executedAt: string;
}

export interface RunReportSummary {
  status: string;
  passRate: number;
  total: number;
  completed: number;
  passed: number;
  failed: number;
  errors: number;
  blocked?: number;
  blockedReasons?: BlockedReasonSummary[];
  blockedCases?: BlockedCaseSummary[];
  fixtureWarnings?: FixtureWarning[];
  durationMs: number;
  iterations: number;
  cases: number;
  endpointCoverage: { covered: number; total: number; ratio: number; uncovered?: string[] };
  failureReasons: Array<{ reason: string; count: number }>;
  planEvaluation?: PlanEvaluation | null;
  defects: { total: number; open: number; closed: number };
}

export interface DefectReportItem {
  id: string;
  code: string;
  title: string;
  status: DefectStatus;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId: string | null;
  caseId: string | null;
  caseVersion: number | null;
  createdAt: string;
  closedAt: string | null;
}

export interface DefectReportSummary {
  total: number;
  open: number;
  closed: number;
  byStatus: Record<string, number>;
  bySeverity: Record<string, number>;
  items: DefectReportItem[];
}

export interface RunReport {
  generatedAt: string;
  run: {
    id: string;
    projectId: string;
    name: string;
    type: string;
    trigger: string;
    status: string;
    suiteId: string | null;
    suiteName: string | null;
    planId: string | null;
    planName: string | null;
    planSnapshot: Record<string, unknown>;
    environmentId: string | null;
    environmentName: string | null;
    environmentBaseUrl: string | null;
    dataSetId: string | null;
    dataSetName: string | null;
    fixtureIds?: string[];
    dataPlan?: Record<string, unknown>;
    caseIds: string[];
    stats: RunStats;
    shareToken: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    error: string | null;
  };
  summary: RunReportSummary;
  defects: DefectReportSummary;
  fixtureRuns?: FixtureRunRecord[];
  results: RunResult[];
}

export type DefectStatus =
  'new' | 'in_progress' | 'fixed' | 'verified' | 'closed' | 'rejected' | 'reopened';

export type DefectSeverity = 'blocker' | 'critical' | 'major' | 'minor' | 'trivial';
export type DefectPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface DefectItem {
  id: string;
  projectId: string;
  number: number;
  code: string;
  title: string;
  description: string;
  status: DefectStatus;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId: string | null;
  reporterId: string | null;
  environmentId: string | null;
  foundVersion: string;
  fixedVersion: string;
  caseId: string | null;
  caseVersion: number | null;
  runId: string | null;
  resultId: string | null;
  evidence: Record<string, unknown>;
  tags: string[];
  regressionRunId: string | null;
  lastRegressionRunId: string | null;
  lastRegressionResultId: string | null;
  lastRegressionStatus: string | null;
  lastRegressionAt: string | null;
  reopenCount: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  assigneeName?: string | null;
  assigneeEmail?: string | null;
  reporterName?: string | null;
  reporterEmail?: string | null;
  environmentName?: string | null;
  caseName?: string | null;
  caseMethod?: string | null;
  casePath?: string | null;
  caseCurrentVersion?: number | null;
}

export interface DefectActivity {
  id: string;
  defectId: string;
  projectId: string;
  type: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DefectLink {
  id: string;
  defectId: string;
  projectId: string;
  targetType: 'case' | 'run' | 'result' | 'artifact';
  targetId: string;
  label: string;
  metadata: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
  target?: Record<string, unknown> | null;
}

export interface DefectLatestResult {
  id: string;
  runId: string;
  runName: string | null;
  runTrigger: string | null;
  status: string;
  durationMs: number;
  caseVersion: number;
  iteration: number;
  error: string | null;
  assertionResults: Array<Record<string, unknown>>;
  executedAt: string;
}

export interface DefectRelatedCase {
  caseId: string;
  exists: boolean;
  name: string | null;
  method: string | null;
  path: string | null;
  scenario: string | null;
  currentVersion: number | null;
  status: string | null;
  lastRunStatus: string | null;
  lastVerifiedAt: string | null;
  stabilityScore: number | null;
  runCount: number | null;
  passCount: number | null;
  defectCaseVersion: number | null;
  versionChanged: boolean;
  latestResult: DefectLatestResult | null;
  recentResults: DefectLatestResult[];
}

export interface DefectRelatedRun {
  id: string;
  name: string;
  status: string;
  trigger: string;
  createdAt: string;
  finishedAt: string | null;
  stats: RunStats;
  isRegression: boolean;
}

export interface DefectDetail extends DefectItem {
  assigneeName: string | null;
  assigneeEmail: string | null;
  reporterName: string | null;
  reporterEmail: string | null;
  environmentName: string | null;
  case: {
    id: string;
    name: string;
    method: string;
    path: string;
    scenario: string;
    version: number;
    status: string;
  } | null;
  run: DefectRelatedRun | null;
  regressionRun: DefectRelatedRun | null;
  links: DefectLink[];
  relatedCases: DefectRelatedCase[];
  relatedRuns: DefectRelatedRun[];
  activities: DefectActivity[];
  regressionHint: string | null;
  canClose: boolean;
  allowedTransitions: DefectStatus[];
}

export interface DefectStats {
  total: number;
  open: number;
  closed: number;
  rejected: number;
  unassigned: number;
  reopened: number;
  byStatus: Record<string, number>;
  bySeverity: Record<string, number>;
  byPriority: Record<string, number>;
}

export interface DefectRegressionResult {
  run: TestRun;
  outcome: string;
  hint: string | null;
  defect: DefectDetail;
}

export interface GenerationTask {
  id: string;
  projectId: string;
  type:
    | 'test_plan'
    | 'api_cases'
    | 'test_suites'
    | 'test_data_sets'
    | 'business_flows'
    | 'endpoint_schemas'
    | 'data_fixtures'
    | 'data_binding_suggestions'
    | 'case_data_requirements_backfill'
    | 'managed_environment';
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  progress: number;
  stage: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  attempts?: number;
  error: string | null;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export type GlobalGenerationTask = GenerationTask & {
  projectName: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    durationMs: number;
    callCount: number;
  };
};

export const systemModelApi = {
  getLatest: (projectId: string) =>
    apiRequest<{ model: SystemModel | null }>(`/projects/${projectId}/system-model`),
  importOpenApi: (
    projectId: string,
    body: {
      sourceType: 'paste' | 'url' | 'file';
      url?: string;
      content?: string;
      filename?: string;
    },
  ) =>
    apiRequest<SystemModel>(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  connectGit: (projectId: string) =>
    apiRequest<SystemModel>(`/projects/${projectId}/system-model/connect-git`, {
      method: 'POST',
    }),
  createEndpoint: (
    projectId: string,
    body: {
      method: string;
      path: string;
      operationId?: string;
      summary?: string;
      tags?: string[];
      parameters?: unknown[];
      requestContentType?: string;
      requestSchema?: unknown;
      responseSchema?: unknown;
      successCode?: number;
      requiresAuth?: boolean;
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) =>
    apiRequest<SystemEndpoint>(`/projects/${projectId}/system-model/endpoints`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateEndpoint: (
    projectId: string,
    endpointId: string,
    body: Partial<{
      method: string;
      path: string;
      operationId: string | null;
      summary: string | null;
      tags: string[];
      parameters: unknown[];
      requestContentType: string | null;
      requestSchema: unknown;
      responseSchema: unknown;
      successCode: number;
      requiresAuth: boolean;
      riskLevel: 'high' | 'medium' | 'low';
    }>,
  ) =>
    apiRequest<SystemEndpoint>(`/projects/${projectId}/system-model/endpoints/${endpointId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteEndpoint: (projectId: string, endpointId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/system-model/endpoints/${endpointId}`, {
      method: 'DELETE',
    }),
  createFlow: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      endpointRefs?: string[];
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) =>
    apiRequest<SystemFlow>(`/projects/${projectId}/system-model/flows`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateFlow: (
    projectId: string,
    flowId: string,
    body: Partial<{
      name: string;
      description: string;
      endpointRefs: string[];
      riskLevel: 'high' | 'medium' | 'low';
    }>,
  ) =>
    apiRequest<SystemFlow>(`/projects/${projectId}/system-model/flows/${flowId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteFlow: (projectId: string, flowId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/system-model/flows/${flowId}`, {
      method: 'DELETE',
    }),
};

export interface UserSshKey {
  publicKey: string;
  fingerprint: string;
  algorithm: string;
  comment: string;
  createdAt: string;
  updatedAt: string;
}

export const sshKeysApi = {
  get: () => apiRequest<UserSshKey>('/me/ssh-key'),
  regenerate: () =>
    apiRequest<UserSshKey>('/me/ssh-key/regenerate', {
      method: 'POST',
    }),
  update: (body: { privateKey: string; comment?: string }) =>
    apiRequest<UserSshKey>('/me/ssh-key', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
};

export type NetworkProxyProtocol = 'http' | 'socks5';

export interface NetworkProxyConfig {
  enabled: boolean;
  protocol: NetworkProxyProtocol;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  updatedAt: string | null;
}

export interface NetworkProxyUpdateInput {
  enabled: boolean;
  protocol: NetworkProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  clearPassword?: boolean;
}

export interface NetworkProxyTestInput {
  enabled?: boolean;
  protocol: NetworkProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  clearPassword?: boolean;
  target?: string;
}

export interface NetworkProxyTestResult {
  ok: boolean;
  stage: 'tcp' | 'auth' | 'proxy' | 'target' | 'done';
  message: string;
  latencyMs: number;
  tcpLatencyMs: number;
  targetVerified: boolean;
}

export const networkProxyApi = {
  get: () => apiRequest<NetworkProxyConfig>('/settings/network-proxy'),
  update: (body: NetworkProxyUpdateInput) =>
    apiRequest<NetworkProxyConfig>('/settings/network-proxy', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  test: (body: NetworkProxyTestInput) =>
    apiRequest<NetworkProxyTestResult>('/settings/network-proxy/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export const generationApi = {
  listTasks: (projectId: string) =>
    apiRequest<{ items: GenerationTask[] }>(`/projects/${projectId}/generation-tasks`),
  createTask: (
    projectId: string,
    body: {
      type: GenerationTask['type'];
      planId?: string;
      modelId?: string;
      environmentId?: string;
      caseIds?: string[];
      fixtureIds?: string[];
      requirement?: Record<string, unknown>;
      prompt?: string;
      locale?: 'zh-CN' | 'en-US';
      mode?: 'full' | 'fill_gaps';
      cellKeys?: string[];
      endpointRefs?: string[];
    },
  ) =>
    apiRequest<GenerationTask>(`/projects/${projectId}/generation-tasks`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelTask: (projectId: string, taskId: string) =>
    apiRequest<GenerationTask>(`/projects/${projectId}/generation-tasks/${taskId}/cancel`, {
      method: 'POST',
    }),
  retryTask: (projectId: string, taskId: string) =>
    apiRequest<GenerationTask>(`/projects/${projectId}/generation-tasks/${taskId}/retry`, {
      method: 'POST',
    }),
};

export const testPlansApi = {
  list: (projectId: string) =>
    apiRequest<{ items: TestPlan[] }>(`/projects/${projectId}/test-plans`),
  get: (projectId: string, planId: string) =>
    apiRequest<TestPlan>(`/projects/${projectId}/test-plans/${planId}`),
  create: (
    projectId: string,
    body: {
      name: string;
      summary?: string;
      riskLevel?: TestPlan['riskLevel'];
      scope?: TestPlan['scope'];
      strategy?: TestPlan['strategy'];
      passCriteria?: TestPlan['passCriteria'];
      fixtureIds?: string[];
      defaultDataSetId?: string | null;
    },
  ) =>
    apiRequest<TestPlan>(`/projects/${projectId}/test-plans`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    planId: string,
    body: Partial<{
      name: string;
      summary: string;
      riskLevel: TestPlan['riskLevel'];
      scope: TestPlan['scope'];
      strategy: TestPlan['strategy'];
      passCriteria: TestPlan['passCriteria'];
      fixtureIds: string[];
      defaultDataSetId: string | null;
    }>,
  ) =>
    apiRequest<TestPlan>(`/projects/${projectId}/test-plans/${planId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approve: (projectId: string, planId: string) =>
    apiRequest<TestPlan>(`/projects/${projectId}/test-plans/${planId}/approve`, {
      method: 'POST',
    }),
  archive: (projectId: string, planId: string) =>
    apiRequest<TestPlan>(`/projects/${projectId}/test-plans/${planId}/archive`, {
      method: 'POST',
    }),
  remove: (projectId: string, planId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/test-plans/${planId}`, {
      method: 'DELETE',
    }),
  listCases: (projectId: string, planId: string) =>
    apiRequest<{ items: TestCase[] }>(`/projects/${projectId}/test-plans/${planId}/cases`),
  coverage: (projectId: string, planId: string) =>
    apiRequest<PlanCoverage>(`/projects/${projectId}/test-plans/${planId}/coverage`),
  addCases: (projectId: string, planId: string, caseIds: string[]) =>
    apiRequest<{ added: number; caseCount: number; approvedCaseCount: number }>(
      `/projects/${projectId}/test-plans/${planId}/cases`,
      { method: 'POST', body: JSON.stringify({ caseIds }) },
    ),
  removeCase: (projectId: string, planId: string, caseId: string) =>
    apiRequest<{ ok: boolean; caseCount: number; approvedCaseCount: number }>(
      `/projects/${projectId}/test-plans/${planId}/cases/${caseId}`,
      { method: 'DELETE' },
    ),
  listRuns: (
    projectId: string,
    planId: string,
    filters: { page?: number; pageSize?: number } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 30),
    });
    return apiRequest<Paginated<TestRun>>(
      `/projects/${projectId}/test-plans/${planId}/runs?${params.toString()}`,
    );
  },
  run: (
    projectId: string,
    planId: string,
    body: {
      environmentId?: string;
      dataSetId?: string;
      fixtureIds?: string[];
      name?: string;
      timeoutMs?: number;
      retries?: number;
    } = {},
  ) =>
    apiRequest<TestRun>(`/projects/${projectId}/test-plans/${planId}/runs`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export const endpointCoverageApi = {
  get: (projectId: string) =>
    apiRequest<EndpointCoverageResult>(`/projects/${projectId}/endpoint-coverage`),
};

export const testCasesApi = {
  list: (
    projectId: string,
    filters: {
      status?: string;
      scenario?: string;
      q?: string;
      tag?: string;
      source?: string;
      method?: string;
      type?: string;
      planId?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 100),
    });
    if (filters.planId) params.set('planId', filters.planId);
    if (filters.status) params.set('status', filters.status);
    if (filters.scenario) params.set('scenario', filters.scenario);
    if (filters.q) params.set('q', filters.q);
    if (filters.tag) params.set('tag', filters.tag);
    if (filters.source) params.set('source', filters.source);
    if (filters.method) params.set('method', filters.method);
    if (filters.type) params.set('type', filters.type);
    return apiRequest<Paginated<TestCase>>(
      `/projects/${projectId}/test-cases?${params.toString()}`,
    );
  },
  get: (projectId: string, caseId: string) =>
    apiRequest<TestCaseDetail>(`/projects/${projectId}/test-cases/${caseId}`),
  create: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      method: string;
      path: string;
      scenario?: string;
      request?: Record<string, unknown>;
      assertions?: Array<Record<string, unknown>>;
      variables?: Array<Record<string, unknown>>;
      dataRequirements?: DataRequirement[];
      fixtureIds?: string[];
      tags?: string[];
      scripts?: { pre?: string; post?: string };
      extractions?: Array<Record<string, unknown>>;
      planId?: string;
      planIds?: string[];
    },
  ) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    caseId: string,
    body: Partial<{
      name: string;
      description: string;
      method: string;
      path: string;
      request: Record<string, unknown>;
      assertions: Array<Record<string, unknown>>;
      variables: Array<Record<string, unknown>>;
      dataRequirements: DataRequirement[];
      fixtureIds: string[];
      scenario: string;
      confidence: number;
      tags: string[];
      scripts: { pre?: string; post?: string };
      extractions: Array<Record<string, unknown>>;
      changeSummary: string;
      planId: string | null;
      planIds: string[] | null;
    }>,
  ) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approve: (projectId: string, caseId: string) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}/approve`, {
      method: 'POST',
    }),
  reject: (projectId: string, caseId: string) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}/reject`, {
      method: 'POST',
    }),
  archive: (projectId: string, caseId: string) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}/archive`, {
      method: 'POST',
    }),
  restore: (projectId: string, caseId: string) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}/restore`, {
      method: 'POST',
    }),
  versions: (projectId: string, caseId: string) =>
    apiRequest<{ items: CaseVersion[] }>(`/projects/${projectId}/test-cases/${caseId}/versions`),
  version: (projectId: string, caseId: string, version: number) =>
    apiRequest<CaseVersion>(`/projects/${projectId}/test-cases/${caseId}/versions/${version}`),
  diff: (projectId: string, caseId: string, from: number, to: number) =>
    apiRequest<{
      caseId: string;
      from: number;
      to: number;
      changes: CaseDiffEntry[];
      summary: string;
    }>(`/projects/${projectId}/test-cases/${caseId}/diff?from=${from}&to=${to}`),
  rollback: (projectId: string, caseId: string, version: number) =>
    apiRequest<TestCase>(`/projects/${projectId}/test-cases/${caseId}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),
  bulkApprove: (projectId: string, caseIds?: string[]) =>
    apiRequest<{ approved: number; ids: string[] }>(
      `/projects/${projectId}/test-cases/bulk-approve`,
      { method: 'POST', body: JSON.stringify({ caseIds }) },
    ),
  remove: (projectId: string, caseId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/test-cases/${caseId}`, {
      method: 'DELETE',
    }),
  dataReadiness: (
    projectId: string,
    caseId: string,
    filters: { environmentId?: string; dataSetId?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.environmentId) params.set('environmentId', filters.environmentId);
    if (filters.dataSetId) params.set('dataSetId', filters.dataSetId);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<CaseReadinessView>(
      `/projects/${projectId}/test-cases/${caseId}/data-readiness${suffix}`,
    );
  },
};

export async function listAllTestCases(
  projectId: string,
  filters: { status?: string } = {},
): Promise<TestCase[]> {
  const items: TestCase[] = [];
  for (let page = 1; page <= 20; page += 1) {
    const result = await testCasesApi.list(projectId, { ...filters, page, pageSize: 100 });
    items.push(...result.items);
    if (items.length >= result.total || result.items.length < 100) break;
  }
  return items;
}

export const suitesApi = {
  list: (projectId: string) => apiRequest<{ items: TestSuite[] }>(`/projects/${projectId}/suites`),
  create: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      type?: string;
      caseIds?: string[];
      fixtureIds?: string[];
      defaultDataSetId?: string | null;
    },
  ) =>
    apiRequest<TestSuite>(`/projects/${projectId}/suites`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    suiteId: string,
    body: Partial<{
      name: string;
      description: string;
      type: string;
      caseIds: string[];
      fixtureIds: string[];
      defaultDataSetId: string | null;
    }>,
  ) =>
    apiRequest<TestSuite>(`/projects/${projectId}/suites/${suiteId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, suiteId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/suites/${suiteId}`, { method: 'DELETE' }),
  run: (
    projectId: string,
    suiteId: string,
    body: {
      environmentId?: string;
      dataSetId?: string;
      fixtureIds?: string[];
      name?: string;
    } = {},
  ) =>
    apiRequest<TestRun>(`/projects/${projectId}/suites/${suiteId}/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export const dataSetsApi = {
  list: (projectId: string) =>
    apiRequest<{ items: TestDataSet[] }>(`/projects/${projectId}/data-sets`),
  create: (
    projectId: string,
    body: { name: string; description?: string; rows?: Array<Record<string, unknown>> },
  ) =>
    apiRequest<TestDataSet>(`/projects/${projectId}/data-sets`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    dataSetId: string,
    body: Partial<{ name: string; description: string; rows: Array<Record<string, unknown>> }>,
  ) =>
    apiRequest<TestDataSet>(`/projects/${projectId}/data-sets/${dataSetId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, dataSetId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/data-sets/${dataSetId}`, {
      method: 'DELETE',
    }),
};

export interface PreflightInput {
  caseIds?: string[];
  suiteId?: string;
  planId?: string;
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
}

export type DataReadinessLevel = 'ready' | 'needs_binding' | 'blocked';

export interface PreflightSuggestion {
  action:
    | 'bind_env'
    | 'bind_dataset'
    | 'bind_resource'
    | 'attach_fixture'
    | 'generate_fixture'
    | 'select_dataset'
    | 'edit_case'
    | string;
  label: string;
  key?: string;
  resourceName?: string;
  fixtureId?: string;
  fixtureName?: string;
  datasetId?: string;
  datasetName?: string;
}

export interface PreflightRequirement {
  variable: string;
  description?: string;
  required: boolean;
  status: string;
  code?: string;
  message?: string;
  provider?: { type?: string; key?: string; fixtureId?: string } | null;
  implicit?: boolean;
  kind?: string;
  suggestions: PreflightSuggestion[];
}

export interface PreflightCase {
  caseId: string;
  name: string;
  type: string;
  scenario: string;
  readiness: DataReadinessLevel;
  requirements: PreflightRequirement[];
  warnings: string[];
  fixtureIds: string[];
}

export interface PreflightBlocker {
  caseId: string;
  variable: string;
  code?: string;
  message?: string;
}

export interface PreflightResult {
  summary: {
    total: number;
    ready: number;
    needsBinding: number;
    blocked: number;
    canProceed: boolean;
  };
  environmentId: string | null;
  environmentPolicy: 'allow' | 'read_only';
  dataSetId: string | null;
  fixtureIds: string[];
  cases: PreflightCase[];
  blockers: PreflightBlocker[];
}

export interface CaseReadinessView {
  caseId: string;
  name: string;
  readiness: DataReadinessLevel;
  requirements: PreflightRequirement[];
  warnings: string[];
  environmentId: string | null;
  environmentPolicy: 'allow' | 'read_only';
  dataSetId: string | null;
}

export interface DataSourceConfigInput {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  allowTables?: string[];
  connectTimeoutMs?: number;
  queryTimeoutMs?: number;
}

export interface DataSourceItem {
  id: string;
  projectId: string;
  name: string;
  type: 'postgres' | 'mysql' | string;
  status: string;
  lastTestedAt: string | null;
  lastError: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  config: {
    host: string;
    port: number;
    database: string;
    user: string;
    ssl?: boolean;
    allowTables?: string[];
    connectTimeoutMs?: number;
    queryTimeoutMs?: number;
    hasPassword: boolean;
  };
}

export interface DataSourceTestResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
  source: DataSourceItem;
}

export const dataSourcesApi = {
  list: (projectId: string) =>
    apiRequest<{ items: DataSourceItem[] }>(`/projects/${projectId}/data-sources`),
  create: (
    projectId: string,
    body: { name: string; type?: 'postgres' | 'mysql'; config: DataSourceConfigInput },
  ) =>
    apiRequest<DataSourceItem>(`/projects/${projectId}/data-sources`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    sourceId: string,
    body: {
      name?: string;
      type?: 'postgres' | 'mysql';
      config?: DataSourceConfigInput;
    },
  ) =>
    apiRequest<DataSourceItem>(`/projects/${projectId}/data-sources/${sourceId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, sourceId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/data-sources/${sourceId}`, {
      method: 'DELETE',
    }),
  testConnection: (projectId: string, sourceId: string) =>
    apiRequest<DataSourceTestResult>(
      `/projects/${projectId}/data-sources/${sourceId}/test-connection`,
      { method: 'POST' },
    ),
};

export type DataResourceType = 'static' | 'generator' | 'sql' | 'http';

export interface DataResourceValidation {
  nonEmpty?: boolean;
  type?: 'string' | 'number';
  regex?: string;
  maxLength?: number;
}

export interface DataResourceItem {
  id: string;
  projectId: string;
  environmentId: string;
  sourceId: string | null;
  templateId: string | null;
  name: string;
  description: string;
  type: DataResourceType | string;
  config: Record<string, unknown>;
  validation: DataResourceValidation;
  sensitive: boolean;
  cacheTtlSeconds: number;
  enabled: boolean;
  lastStatus: string;
  lastCheckedAt: string | null;
  lastError: string;
  hasValue?: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DataResourceInput {
  name: string;
  description?: string;
  type: DataResourceType;
  config?: Record<string, unknown>;
  value?: string;
  validation?: DataResourceValidation;
  sensitive?: boolean;
  cacheTtlSeconds?: number;
  enabled?: boolean;
  sourceId?: string | null;
  templateId?: string | null;
}

export interface DataResourcePreview {
  status: 'ok' | 'error';
  valueMasked?: string;
  sensitive?: boolean;
  durationMs: number;
  code?: string;
  message?: string;
}

export interface DataResourceTemplateBinding {
  resourceId: string;
  environmentId: string;
  name: string;
  type: string;
  enabled: boolean;
  lastStatus: string;
}

export interface DataResourceTemplateItem {
  id: string;
  projectId: string;
  key: string;
  description: string;
  type: DataResourceType | string;
  validation?: Record<string, unknown>;
  sensitive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  bindings: DataResourceTemplateBinding[];
}

export interface DataResourceTemplateInput {
  key: string;
  description?: string;
  type?: DataResourceType;
  validation?: Record<string, unknown>;
  sensitive?: boolean;
}

export const dataResourcesApi = {
  list: (projectId: string, environmentId: string) =>
    apiRequest<{ items: DataResourceItem[] }>(
      `/projects/${projectId}/environments/${environmentId}/data-resources`,
    ),
  create: (projectId: string, environmentId: string, body: DataResourceInput) =>
    apiRequest<DataResourceItem>(
      `/projects/${projectId}/environments/${environmentId}/data-resources`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  update: (
    projectId: string,
    environmentId: string,
    resourceId: string,
    body: Partial<DataResourceInput>,
  ) =>
    apiRequest<DataResourceItem>(
      `/projects/${projectId}/environments/${environmentId}/data-resources/${resourceId}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  remove: (projectId: string, environmentId: string, resourceId: string) =>
    apiRequest<{ ok: boolean }>(
      `/projects/${projectId}/environments/${environmentId}/data-resources/${resourceId}`,
      { method: 'DELETE' },
    ),
  preview: (projectId: string, environmentId: string, resourceId: string) =>
    apiRequest<DataResourcePreview>(
      `/projects/${projectId}/environments/${environmentId}/data-resources/${resourceId}/preview`,
      { method: 'POST' },
    ),
  listTemplates: (projectId: string) =>
    apiRequest<{ items: DataResourceTemplateItem[] }>(
      `/projects/${projectId}/data-resource-templates`,
    ),
  createTemplate: (projectId: string, body: DataResourceTemplateInput) =>
    apiRequest<DataResourceTemplateItem>(`/projects/${projectId}/data-resource-templates`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateTemplate: (
    projectId: string,
    templateId: string,
    body: Partial<Omit<DataResourceTemplateInput, 'key'>>,
  ) =>
    apiRequest<DataResourceTemplateItem>(
      `/projects/${projectId}/data-resource-templates/${templateId}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  removeTemplate: (projectId: string, templateId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/data-resource-templates/${templateId}`, {
      method: 'DELETE',
    }),
};

export interface FixtureStep {
  kind?: 'http' | 'db_seed';
  seedScriptId?: string;
  name?: string;
  method: string;
  path: string;
  request?: Record<string, unknown>;
  assertions?: Array<Record<string, unknown>>;
  extractions?: Array<Record<string, unknown>>;
  scripts?: { pre?: string; post?: string };
  timeoutMs?: number;
}

export interface FixtureConfig {
  setupSteps: FixtureStep[];
  teardownSteps: FixtureStep[];
  variables?: CaseVariableDefinition[];
}

export interface FixtureUsage {
  cases: Array<{ id: string; name: string }>;
  suites: Array<{ id: string; name: string }>;
  plans: Array<{ id: string; name: string }>;
}

export interface FixtureVersionItem {
  id: string;
  fixtureId: string;
  projectId: string;
  version: number;
  snapshot: Record<string, unknown>;
  changeSummary: string;
  createdBy: string | null;
  createdAt: string;
}

export interface DataFixtureItem {
  id: string;
  projectId: string;
  name: string;
  description: string;
  type: string;
  source: 'human' | 'ai' | string;
  status: 'draft' | 'approved' | 'archived' | string;
  version: number;
  config: FixtureConfig;
  provides: string[];
  confidence: number;
  rationale: string;
  validationReport: Record<string, unknown>;
  createdBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  referenceCount?: number;
}

export interface DataFixtureDetail extends DataFixtureItem {
  usage: FixtureUsage;
  versions: Array<{
    id: string;
    version: number;
    changeSummary: string;
    createdBy: string | null;
    createdAt: string;
  }>;
}

export interface FixtureRunOutcome {
  fixtureId?: string | null;
  fixtureName?: string;
  phase: string;
  scope: string;
  status: string;
  steps: FixtureStepEvidence[];
  extracted: Record<string, string>;
  durationMs: number;
  error?: string;
  fixtureRunId?: string | null;
  fixtureSnapshot?: Record<string, unknown>;
}

export interface FixtureTestRunResult {
  setup: FixtureRunOutcome;
  teardown: FixtureRunOutcome;
}

export interface FixtureExportPayload {
  format: 'testmind-data-fixture' | string;
  exportVersion?: number;
  name?: string;
  description?: string;
  config: FixtureConfig;
  provides?: string[];
  source?: string;
  rationale?: string;
}

export const dataFixturesApi = {
  list: (projectId: string, filters: { status?: string; source?: string; q?: string } = {}) => {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.source) params.set('source', filters.source);
    if (filters.q) params.set('q', filters.q);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{ items: DataFixtureItem[] }>(
      `/projects/${projectId}/data-fixtures${suffix}`,
    );
  },
  create: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      config: unknown;
      source?: 'human' | 'ai';
      confidence?: number;
      rationale?: string;
    },
  ) =>
    apiRequest<DataFixtureItem>(`/projects/${projectId}/data-fixtures`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  get: (projectId: string, fixtureId: string) =>
    apiRequest<DataFixtureDetail>(`/projects/${projectId}/data-fixtures/${fixtureId}`),
  update: (
    projectId: string,
    fixtureId: string,
    body: {
      name?: string;
      description?: string;
      config?: unknown;
      rationale?: string;
    },
  ) =>
    apiRequest<DataFixtureItem>(`/projects/${projectId}/data-fixtures/${fixtureId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, fixtureId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/data-fixtures/${fixtureId}`, {
      method: 'DELETE',
    }),
  approve: (projectId: string, fixtureId: string) =>
    apiRequest<DataFixtureItem>(`/projects/${projectId}/data-fixtures/${fixtureId}/approve`, {
      method: 'POST',
    }),
  archive: (projectId: string, fixtureId: string) =>
    apiRequest<DataFixtureItem>(`/projects/${projectId}/data-fixtures/${fixtureId}/archive`, {
      method: 'POST',
    }),
  testRun: (projectId: string, fixtureId: string, environmentId: string) =>
    apiRequest<FixtureTestRunResult>(`/projects/${projectId}/data-fixtures/${fixtureId}/test-run`, {
      method: 'POST',
      body: JSON.stringify({ environmentId }),
    }),
  versions: (projectId: string, fixtureId: string) =>
    apiRequest<{ items: FixtureVersionItem[] }>(
      `/projects/${projectId}/data-fixtures/${fixtureId}/versions`,
    ),
  runs: (projectId: string, fixtureId: string) =>
    apiRequest<{ items: FixtureRunRecord[] }>(
      `/projects/${projectId}/data-fixtures/${fixtureId}/runs`,
    ),
  export: (projectId: string, fixtureId: string) =>
    apiRequest<FixtureExportPayload>(`/projects/${projectId}/data-fixtures/${fixtureId}/export`),
  import: (
    projectId: string,
    body: {
      format: string;
      name?: string;
      description?: string;
      config: unknown;
      rationale?: string;
    },
  ) =>
    apiRequest<DataFixtureItem>(`/projects/${projectId}/data-fixtures/import`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export interface DataSeedScriptConfig {
  sourceId?: string;
  sql?: string;
  teardownSql?: string;
  params?: Record<string, string>;
}

export interface DataSeedScriptItem {
  id: string;
  projectId: string;
  environmentId: string | null;
  name: string;
  description: string;
  config: DataSeedScriptConfig;
  status: string;
  version: number;
  createdBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SeedExecutionResult {
  status: 'passed' | 'failed' | 'error';
  affectedRows: number;
  durationMs: number;
  statementCount: number;
  error?: string;
  code?: string;
}

export const dataSeedScriptsApi = {
  list: (projectId: string) =>
    apiRequest<{ items: DataSeedScriptItem[] }>(`/projects/${projectId}/data-seed-scripts`),
  create: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      environmentId?: string | null;
      config: DataSeedScriptConfig;
    },
  ) =>
    apiRequest<DataSeedScriptItem>(`/projects/${projectId}/data-seed-scripts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    scriptId: string,
    body: {
      name?: string;
      description?: string;
      environmentId?: string | null;
      config?: DataSeedScriptConfig;
    },
  ) =>
    apiRequest<DataSeedScriptItem>(`/projects/${projectId}/data-seed-scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, scriptId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/data-seed-scripts/${scriptId}`, {
      method: 'DELETE',
    }),
  approve: (projectId: string, scriptId: string) =>
    apiRequest<DataSeedScriptItem>(`/projects/${projectId}/data-seed-scripts/${scriptId}/approve`, {
      method: 'POST',
    }),
  archive: (projectId: string, scriptId: string) =>
    apiRequest<DataSeedScriptItem>(`/projects/${projectId}/data-seed-scripts/${scriptId}/archive`, {
      method: 'POST',
    }),
  execute: (
    projectId: string,
    scriptId: string,
    body: { environmentId: string; phase?: 'setup' | 'teardown' },
  ) =>
    apiRequest<SeedExecutionResult>(
      `/projects/${projectId}/data-seed-scripts/${scriptId}/execute`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
};

export interface DataCleanupJobItem {
  id: string;
  projectId: string;
  environmentId: string | null;
  runId: string | null;
  fixtureId: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  scheduledAt: string;
  lastError: string;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export const dataCleanupJobsApi = {
  list: (projectId: string, status?: string) =>
    apiRequest<{ items: DataCleanupJobItem[] }>(
      `/projects/${projectId}/data-cleanup-jobs${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  retry: (projectId: string, jobId: string) =>
    apiRequest<DataCleanupJobItem>(`/projects/${projectId}/data-cleanup-jobs/${jobId}/retry`, {
      method: 'POST',
    }),
};

export interface DataAlertItem {
  type: string;
  severity: string;
  id: string;
  name: string;
  environmentId?: string;
  environmentName?: string;
  message: string;
  at: string | null;
}

export interface DataDashboard {
  generatedAt?: string;
  readiness: {
    recentResults: number;
    readyPassed: number;
    failed: number;
    blocked: number;
    blockedRate: number;
    blockedReasonDistribution: Record<string, number>;
  };
  recentRuns: Array<{
    id: string;
    status: string;
    blocked: number;
    completed: number;
    createdAt: string;
  }>;
  fixtureRuns: {
    total: number;
    byPhaseAndStatus: Record<string, number>;
    teardownFailed: number;
    avgDurationMs: number;
  };
  fixtureStatus: Record<string, number>;
  fixtureReferences: Array<{
    id: string;
    name: string;
    source: string;
    status: string;
    references: number;
  }>;
  resources: {
    total: number;
    enabled: number;
    unhealthy: number;
    byEnvironment: Record<string, number>;
  };
  cleanup: {
    byStatus: Record<string, number>;
    failed: number;
  };
  seeds: {
    byStatus: Record<string, number>;
    totalAffectedRows: number;
  };
  assets: {
    datasets: number;
    fixtures: number;
    resources: number;
  };
  alerts: DataAlertItem[];
}

export const dataDashboardApi = {
  get: (projectId: string) => apiRequest<DataDashboard>(`/projects/${projectId}/data-dashboard`),
};

export const runsApi = {
  list: (
    projectId: string,
    filters: {
      status?: string;
      suiteId?: string;
      planId?: string;
      type?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 50),
    });
    if (filters.status) params.set('status', filters.status);
    if (filters.suiteId) params.set('suiteId', filters.suiteId);
    if (filters.planId) params.set('planId', filters.planId);
    if (filters.type) params.set('type', filters.type);
    return apiRequest<Paginated<TestRun>>(`/projects/${projectId}/runs?${params.toString()}`);
  },
  create: (
    projectId: string,
    body: {
      suiteId?: string;
      caseIds?: string[];
      environmentId?: string;
      dataSetId?: string;
      fixtureIds?: string[];
      name?: string;
      timeoutMs?: number;
      retries?: number;
    },
  ) =>
    apiRequest<TestRun>(`/projects/${projectId}/runs`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  preflight: (projectId: string, body: PreflightInput) =>
    apiRequest<PreflightResult>(`/projects/${projectId}/runs/preflight`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  get: (projectId: string, runId: string) =>
    apiRequest<TestRun>(`/projects/${projectId}/runs/${runId}`),
  report: (projectId: string, runId: string) =>
    apiRequest<RunReport>(`/projects/${projectId}/runs/${runId}/report`),
  fixtureRuns: (projectId: string, runId: string, resultId?: string) =>
    apiRequest<{ items: FixtureRunRecord[] }>(
      `/projects/${projectId}/runs/${runId}/fixture-runs${resultId ? `?resultId=${encodeURIComponent(resultId)}` : ''}`,
    ),
  cancel: (projectId: string, runId: string) =>
    apiRequest<TestRun>(`/projects/${projectId}/runs/${runId}/cancel`, { method: 'POST' }),
  retry: (projectId: string, runId: string) =>
    apiRequest<TestRun>(`/projects/${projectId}/runs/${runId}/retry`, { method: 'POST' }),
  retryBlocked: (projectId: string, runId: string) =>
    apiRequest<TestRun>(`/projects/${projectId}/runs/${runId}/retry-blocked`, { method: 'POST' }),
  share: (projectId: string, runId: string) =>
    apiRequest<{ shareToken: string; path: string }>(`/projects/${projectId}/runs/${runId}/share`, {
      method: 'POST',
    }),
  revokeShare: (projectId: string, runId: string) =>
    apiRequest<{ shareToken: null }>(`/projects/${projectId}/runs/${runId}/share`, {
      method: 'DELETE',
    }),
  artifact: (projectId: string, runId: string, resultId: string) =>
    apiRequest<{ key: string; content: unknown }>(
      `/projects/${projectId}/runs/${runId}/results/${resultId}/artifact`,
    ),
};

export const assetsApi = {
  export: (
    projectId: string,
    options: {
      format: 'json' | 'yaml';
      status?: string;
      tag?: string;
      type?: string;
      includeVersions?: boolean;
    },
  ) => {
    const params = new URLSearchParams({ format: options.format });
    if (options.status) params.set('status', options.status);
    if (options.tag) params.set('tag', options.tag);
    if (options.type) params.set('type', options.type);
    if (options.includeVersions) params.set('includeVersions', 'true');
    return apiDownload(`/projects/${projectId}/assets/export?${params.toString()}`);
  },
};

export interface ChangeEventChange {
  id: string;
  kind: string;
  severity: string;
  breaking: boolean;
  location: string;
  method?: string;
  path?: string;
  field?: string;
  parameter?: string;
  parameterIn?: string;
  before?: unknown;
  after?: unknown;
  description: string;
}

export interface ChangeEventDiff {
  engine?: string;
  degraded?: boolean;
  degradedReason?: string;
  fallbackReason?: string;
  confidence?: number;
  changes: ChangeEventChange[];
  summary: { total: number; breaking: number; nonBreaking: number; info: number };
  endpoints?: { added: string[]; removed: string[]; changed: string[] };
  files?: Array<{ path: string; status: string }>;
  aiAnalysis?: {
    summary: string;
    suspectedEndpoints: string[];
    provider: string;
    model: string;
    promptVersion: string;
  };
  parsed?: { title: string; version: string; endpointCount: number };
}

export interface ImpactItemView {
  caseId: string | null;
  caseName: string;
  method: string;
  path: string;
  scenario: string;
  caseVersion: number | null;
  category: 'will_fail' | 'assertion_update' | 'coverage_gap' | 'needs_review' | string;
  confidence: number;
  reasons: string[];
  changeIds: string[];
  needsReview: boolean;
  flows: string[];
}

export interface ImpactAnalysisView {
  analyzedAt?: string;
  degraded?: boolean;
  confidence?: number;
  summary: {
    totalCases: number;
    affectedCases: number;
    willFail: number;
    assertionUpdate: number;
    coverageGap: number;
    needsReview: number;
    unaffected: number;
    flowsAffected: string[];
  };
  items: ImpactItemView[];
}

export interface UpdateProposal {
  id: string;
  projectId: string;
  changeEventId: string;
  caseId: string | null;
  type: 'update_case' | 'new_case' | string;
  status: 'pending' | 'accepted' | 'rejected' | string;
  title: string;
  rationale: string;
  confidence: number;
  category: string;
  currentVersion: number | null;
  proposedCase: Record<string, unknown>;
  diff: Array<{ path: string; kind: string; before?: unknown; after?: unknown }>;
  provider: string;
  model: string;
  promptVersion: string;
  appliedCaseId: string | null;
  appliedVersion: number | null;
  createdBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
  caseName?: string | null;
  caseMethod?: string | null;
  casePath?: string | null;
  caseScenario?: string | null;
  caseCurrentVersion?: number | null;
  case?: Record<string, unknown> | null;
  currentSnapshot?: Record<string, unknown> | null;
}

export interface ChangeEvent {
  id: string;
  projectId: string;
  source: 'openapi' | 'git' | string;
  provider: string;
  eventType: string;
  title: string;
  summary: string;
  status: 'received' | 'analyzing' | 'analyzed' | 'failed' | 'applied' | string;
  dedupeKey: string | null;
  deliveryId: string | null;
  repository: string;
  branch: string;
  baseRef: string;
  headRef: string;
  baseCommit: string;
  headCommit: string;
  sourceRef: string;
  payload: Record<string, unknown>;
  incoming?: Record<string, unknown>;
  diff: ChangeEventDiff;
  impact: ImpactAnalysisView;
  error: string | null;
  baselineModelId: string | null;
  appliedModelId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  analyzedAt: string | null;
  proposals?: UpdateProposal[];
}

export interface AffectedRunResult {
  eventId: string;
  affectedCaseIds: string[];
  suites: Array<{ id: string; name: string }>;
  runs: Array<{
    suiteId: string;
    suiteName: string;
    run?: TestRun;
    error?: string;
  }>;
}

export const changesApi = {
  listEvents: (
    projectId: string,
    filters: { status?: string; source?: string; page?: number; pageSize?: number } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 50),
    });
    if (filters.status) params.set('status', filters.status);
    if (filters.source) params.set('source', filters.source);
    return apiRequest<Paginated<ChangeEvent>>(
      `/projects/${projectId}/change-events?${params.toString()}`,
    );
  },
  getEvent: (projectId: string, eventId: string) =>
    apiRequest<ChangeEvent>(`/projects/${projectId}/change-events/${eventId}`),
  syncOpenApi: (
    projectId: string,
    body: { content?: string; url?: string; filename?: string; apply?: boolean },
  ) =>
    apiRequest<ChangeEvent>(`/projects/${projectId}/change-events/openapi`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  syncGit: (
    projectId: string,
    body: { repoUrl?: string; baseCommit: string; headCommit: string; branch?: string },
  ) =>
    apiRequest<ChangeEvent>(`/projects/${projectId}/change-events/git`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  rotateWebhookSecret: (projectId: string) =>
    apiRequest<{ secret: string; webhookPath: string; providers: string[] }>(
      `/projects/${projectId}/change-events/webhook-secret`,
      { method: 'POST' },
    ),
  reanalyze: (projectId: string, eventId: string) =>
    apiRequest<ChangeEvent>(`/projects/${projectId}/change-events/${eventId}/analyze`, {
      method: 'POST',
    }),
  apply: (projectId: string, eventId: string) =>
    apiRequest<{ event: ChangeEvent; model: SystemModel; alreadyApplied: boolean }>(
      `/projects/${projectId}/change-events/${eventId}/apply`,
      { method: 'POST' },
    ),
  runAffected: (
    projectId: string,
    eventId: string,
    body: { environmentId?: string; dataSetId?: string } = {},
  ) =>
    apiRequest<AffectedRunResult>(`/projects/${projectId}/change-events/${eventId}/run-affected`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listProposals: (
    projectId: string,
    filters: {
      status?: string;
      changeEventId?: string;
      caseId?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 100),
    });
    if (filters.status) params.set('status', filters.status);
    if (filters.changeEventId) params.set('changeEventId', filters.changeEventId);
    if (filters.caseId) params.set('caseId', filters.caseId);
    return apiRequest<Paginated<UpdateProposal>>(
      `/projects/${projectId}/update-proposals?${params.toString()}`,
    );
  },
  getProposal: (projectId: string, proposalId: string) =>
    apiRequest<UpdateProposal>(`/projects/${projectId}/update-proposals/${proposalId}`),
  acceptProposal: (
    projectId: string,
    proposalId: string,
    body: {
      runAffectedSuites?: boolean;
      environmentId?: string;
      dataSetId?: string;
      comment?: string;
    } = {},
  ) =>
    apiRequest<{
      proposal: UpdateProposal;
      case: TestCase;
      affectedRuns?: AffectedRunResult;
    }>(`/projects/${projectId}/update-proposals/${proposalId}/accept`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  rejectProposal: (projectId: string, proposalId: string, note?: string) =>
    apiRequest<UpdateProposal>(`/projects/${projectId}/update-proposals/${proposalId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ ...(note ? { note } : {}) }),
    }),
};

export interface PerfStage {
  duration: string;
  target: number;
}

export interface PerfLoadProfile {
  template: string;
  stages: PerfStage[];
  totalDurationSec: number;
  maxVus: number;
}

export interface PerfThresholds {
  p95Ms?: number;
  p99Ms?: number;
  errorRate?: number;
  rpsMin?: number;
}

export interface PerfTemplateInfo {
  key: string;
  label: string;
  description: string;
  stages: PerfStage[];
  loadProfile: PerfLoadProfile;
}

export interface PerfScenario {
  id: string;
  projectId: string;
  name: string;
  description: string;
  template: string;
  targetEndpoints: string[];
  loadProfile: PerfLoadProfile;
  thresholds: PerfThresholds;
  script: string;
  scriptLanguage: string;
  version: number;
  status: 'draft' | 'approved' | 'archived' | string;
  source: string;
  modelId: string | null;
  confidence: number;
  rationale: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PerfMetricsView {
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  rps: number;
  errorRate: number;
  totalRequests: number;
  httpFailed: number;
  iterations: number;
  maxVus: number;
  dataReceived: number;
  dataSent: number;
  durationMs: number;
}

export interface PerfTimePoint {
  timestamp: string;
  second: number;
  vus: number;
  rps: number;
  p95Ms: number;
  errorRate: number;
  requests: number;
}

export interface PerfThresholdResult {
  metric: string;
  expression: string;
  passed: boolean;
  threshold?: number;
}

export interface PerfBaselineMetricComparison {
  metric: string;
  label: string;
  baseline: number;
  current: number;
  deltaPct: number | null;
  status: 'improved' | 'degraded' | 'stable';
}

export interface PerfBaselineComparison {
  available: boolean;
  status: 'no_baseline' | 'improved' | 'degraded' | 'stable';
  tolerance: number;
  baselineId?: string;
  baselineRunId?: string | null;
  baselineScenarioVersion?: number;
  versionMatch?: boolean;
  metrics: PerfBaselineMetricComparison[];
  degradedMetrics: string[];
  improvedMetrics: string[];
}

export interface PerfInterpretation {
  summary: string;
  verdict: 'degraded' | 'stable' | 'improved' | 'threshold_failed' | 'no_baseline' | string;
  degradation: { detected: boolean; details: string };
  bottlenecks: Array<{ suspected: string; evidence: string[]; confidence: number }>;
  suggestions: Array<{ action: string; evidence: string[]; confidence: number }>;
  evidence: Record<string, unknown>;
  confidence: number;
  provider: string;
  model: string;
  promptVersion: string;
  generatedAt: string;
}

export interface PerfRun {
  id: string;
  projectId: string;
  scenarioId: string | null;
  scenarioName: string;
  scenarioVersion: number;
  environmentId: string | null;
  environmentName?: string | null;
  environmentBaseUrl?: string | null;
  name: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'error' | string;
  trigger: string;
  scriptSnapshot: string;
  loadProfile: PerfLoadProfile;
  thresholds: PerfThresholds;
  passedThresholds: boolean | null;
  metrics: PerfMetricsView;
  timeSeries: PerfTimePoint[];
  thresholdResults: PerfThresholdResult[];
  baselineComparison: PerfBaselineComparison;
  aiInterpretation: Partial<PerfInterpretation>;
  artifacts: Record<string, unknown>;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface PerfBaseline {
  id: string;
  projectId: string;
  scenarioId: string;
  scenarioName?: string | null;
  scenarioVersion: number;
  environmentId: string | null;
  environmentName?: string | null;
  runId: string | null;
  name: string;
  status: 'pending' | 'active' | 'archived' | string;
  metrics: PerfMetricsView;
  thresholds: PerfThresholds;
  createdBy: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const perfApi = {
  templates: (projectId: string) =>
    apiRequest<{ items: PerfTemplateInfo[] }>(`/projects/${projectId}/perf/templates`),
  generateScenario: (
    projectId: string,
    body: {
      name?: string;
      description?: string;
      template?: string;
      targetEndpoints?: string[];
      prompt?: string;
      locale?: 'zh-CN' | 'en-US';
    },
  ) =>
    apiRequest<PerfScenario>(`/projects/${projectId}/perf/scenarios/generate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listScenarios: (projectId: string) =>
    apiRequest<{ items: PerfScenario[] }>(`/projects/${projectId}/perf/scenarios`),
  createScenario: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      template?: string;
      targetEndpoints?: string[];
      stages?: PerfStage[];
      thresholds?: PerfThresholds;
      script?: string;
    },
  ) =>
    apiRequest<PerfScenario>(`/projects/${projectId}/perf/scenarios`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateScenario: (
    projectId: string,
    scenarioId: string,
    body: Partial<{
      name: string;
      description: string;
      template: string;
      targetEndpoints: string[];
      stages: PerfStage[];
      thresholds: PerfThresholds;
      script: string;
      regenerateScript: boolean;
    }>,
  ) =>
    apiRequest<PerfScenario>(`/projects/${projectId}/perf/scenarios/${scenarioId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approveScenario: (projectId: string, scenarioId: string) =>
    apiRequest<PerfScenario>(`/projects/${projectId}/perf/scenarios/${scenarioId}/approve`, {
      method: 'POST',
    }),
  archiveScenario: (projectId: string, scenarioId: string) =>
    apiRequest<PerfScenario>(`/projects/${projectId}/perf/scenarios/${scenarioId}/archive`, {
      method: 'POST',
    }),
  deleteScenario: (projectId: string, scenarioId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/perf/scenarios/${scenarioId}`, {
      method: 'DELETE',
    }),
  runScenario: (projectId: string, scenarioId: string, body: { environmentId?: string } = {}) =>
    apiRequest<PerfRun>(`/projects/${projectId}/perf/scenarios/${scenarioId}/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listRuns: (
    projectId: string,
    filters: { scenarioId?: string; status?: string; page?: number; pageSize?: number } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 50),
    });
    if (filters.scenarioId) params.set('scenarioId', filters.scenarioId);
    if (filters.status) params.set('status', filters.status);
    return apiRequest<Paginated<PerfRun>>(`/projects/${projectId}/perf/runs?${params.toString()}`);
  },
  getRun: (projectId: string, runId: string) =>
    apiRequest<PerfRun>(`/projects/${projectId}/perf/runs/${runId}`),
  getReport: (projectId: string, runId: string) =>
    apiRequest<Record<string, unknown>>(`/projects/${projectId}/perf/runs/${runId}/report`),
  artifact: (projectId: string, runId: string, artifact: 'summary' | 'metrics' | 'script') =>
    apiRequest<{ key: string; content: unknown }>(
      `/projects/${projectId}/perf/runs/${runId}/artifacts/${artifact}`,
    ),
  cancelRun: (projectId: string, runId: string) =>
    apiRequest<PerfRun>(`/projects/${projectId}/perf/runs/${runId}/cancel`, { method: 'POST' }),
  retryRun: (projectId: string, runId: string) =>
    apiRequest<PerfRun>(`/projects/${projectId}/perf/runs/${runId}/retry`, { method: 'POST' }),
  interpretRun: (projectId: string, runId: string) =>
    apiRequest<PerfRun>(`/projects/${projectId}/perf/runs/${runId}/interpret`, { method: 'POST' }),
  createBaseline: (projectId: string, runId: string, body: { name?: string } = {}) =>
    apiRequest<PerfBaseline>(`/projects/${projectId}/perf/runs/${runId}/baseline`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listBaselines: (
    projectId: string,
    filters: { scenarioId?: string; environmentId?: string; status?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.scenarioId) params.set('scenarioId', filters.scenarioId);
    if (filters.environmentId) params.set('environmentId', filters.environmentId);
    if (filters.status) params.set('status', filters.status);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{ items: PerfBaseline[] }>(`/projects/${projectId}/perf/baselines${suffix}`);
  },
  activateBaseline: (projectId: string, baselineId: string) =>
    apiRequest<PerfBaseline>(`/projects/${projectId}/perf/baselines/${baselineId}/activate`, {
      method: 'POST',
    }),
  archiveBaseline: (projectId: string, baselineId: string) =>
    apiRequest<PerfBaseline>(`/projects/${projectId}/perf/baselines/${baselineId}/archive`, {
      method: 'POST',
    }),
};

export interface UiLocatorView {
  strategy: string;
  role?: string;
  name?: string;
  value?: string;
  exact?: boolean;
  level?: number;
  nth?: number;
}

export interface UiStepView {
  id?: string;
  action: string;
  description?: string;
  path?: string;
  target?: UiLocatorView;
  fallbacks?: UiLocatorView[];
  value?: string;
  expected?: string;
  match?: 'exact' | 'contains';
  timeoutMs?: number;
}

export interface UiHealVerificationView {
  unique?: boolean;
  visible?: boolean;
  actionable?: boolean;
  actionSucceeded?: boolean;
}

export interface UiHealAttemptView {
  layer: number;
  status: string;
  locator?: UiLocatorView | null;
  confidence?: number;
  reason?: string;
}

export interface UiHealRecordView {
  stepIndex: number;
  stepAction: string;
  layer: number;
  status: 'healed' | 'failed' | 'blocked';
  kind?: string;
  oldLocator?: UiLocatorView | null;
  newLocator?: UiLocatorView | null;
  confidence: number;
  reason?: string;
  guardrail?: string;
  strategyDetail?: string;
  verification?: UiHealVerificationView;
  durationMs: number;
  snapshotKey?: string;
  ariaKey?: string;
  domKey?: string;
  screenshotKey?: string;
  provider?: string;
  model?: string;
  promptVersion?: string;
  attempts?: UiHealAttemptView[];
}

export interface UiStepResultView {
  index: number;
  action: string;
  description?: string;
  status: string;
  durationMs: number;
  target?: UiLocatorView | null;
  effectiveLocator?: UiLocatorView | null;
  value?: string;
  expected?: string | null;
  actual?: string | null;
  healed?: boolean;
  healLayer?: number | null;
  error?: string | null;
  screenshotKey?: string | null;
}

export interface UiSnapshotView {
  url?: string;
  title?: string;
  screenshotKey?: string | null;
  ariaKey?: string | null;
  domKey?: string | null;
}

export interface UiReviewSuggestionView {
  stepIndex: number;
  kind: 'assertion' | 'step' | string;
  reason: string;
  detail?: string;
  currentValue?: string;
  suggestedValue?: string;
  locator?: UiLocatorView | null;
  confidence?: number;
  provider?: string;
  model?: string;
}

export interface UiCaseItem {
  id: string;
  projectId: string;
  type: string;
  name: string;
  description: string;
  method: string;
  path: string;
  scenario: string;
  steps: UiStepView[];
  platform: string;
  request: {
    variables?: Record<string, string>;
    rationale?: string;
    [key: string]: unknown;
  };
  status: string;
  version: number;
  source: string;
  confidence: number;
  tags: string[];
  runCount: number;
  passCount: number;
  lastRunStatus: string | null;
  lastVerifiedAt: string | null;
  healCount: number;
  consecutiveHealCount: number;
  uiHealthStatus: string;
  lastHealedAt: string | null;
  createdAt: string;
  updatedAt: string;
  versions?: Array<{
    id?: string;
    version: number;
    changeSummary: string;
    createdAt: string;
  }>;
}

export interface UiCaseGenerateResult {
  items: UiCaseItem[];
  source: 'ai' | 'fixture' | string;
  provider: string;
  model: string;
  promptVersion: string;
  pageContextUsed: boolean;
  warnings: string[];
}

export interface UiHealProposal {
  id: string;
  projectId: string;
  caseId: string | null;
  caseName?: string | null;
  casePath?: string | null;
  caseVersion: number;
  runId: string | null;
  resultId: string | null;
  healEventId: string | null;
  kind: 'locator' | 'assertion' | 'step' | string;
  status: 'pending' | 'applied' | 'rejected' | string;
  stepIndex: number;
  stepAction: string;
  title: string;
  rationale: string;
  confidence: number;
  layer: number;
  oldLocator: UiLocatorView | null;
  newLocator: UiLocatorView | null;
  proposedChange: Record<string, unknown>;
  snapshotKey: string;
  verified: boolean;
  autoApplied: boolean;
  provider: string;
  model: string;
  appliedCaseId: string | null;
  appliedVersion: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface UiHealEventItem {
  id: string;
  projectId: string;
  runId: string | null;
  resultId: string | null;
  caseId: string | null;
  caseVersion: number;
  stepIndex: number;
  stepAction: string;
  layer: number;
  status: string;
  kind: string;
  oldLocator: UiLocatorView | null;
  newLocator: UiLocatorView | null;
  confidence: number;
  reason: string;
  guardrail: string;
  strategyDetail: string;
  verification: UiHealVerificationView & Record<string, unknown>;
  attempts: UiHealAttemptView[];
  snapshotKey: string;
  ariaKey: string;
  domKey: string;
  screenshotKey: string;
  provider: string;
  model: string;
  promptVersion: string;
  durationMs: number;
  createdAt: string;
}

export interface UiMetrics {
  uiCaseCount: number;
  webCaseCount?: number;
  electronCaseCount?: number;
  windowsCaseCount?: number;
  desktopCaseCount?: number;
  healAttempts: number;
  healedEvents: number;
  failedHealEvents: number;
  blockedEvents: number;
  guardrailBlocked: number;
  healSuccessRate: number;
  healedResults: number;
  failedAfterHeal: number;
  rejectedLocatorProposals: number;
  misRepairRate: number;
  avgHealDurationMs: number;
  byLayer: { layer1: number; layer2: number; layer3: number };
  flakyCases: number;
  needsMaintenanceCases: number;
  pendingProposals: number;
  autoAppliedProposals: number;
  autoApplyPolicy: string;
}

export const uiApi = {
  generateCases: (
    projectId: string,
    body: {
      name?: string;
      description?: string;
      prompt?: string;
      environmentId?: string;
      includePageContext?: boolean;
      platform?: string;
      locale?: 'zh-CN' | 'en-US';
    } = {},
  ) =>
    apiRequest<UiCaseGenerateResult>(`/projects/${projectId}/ui/cases/generate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listCases: (
    projectId: string,
    filters: { status?: string; scenario?: string; q?: string; platform?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.scenario) params.set('scenario', filters.scenario);
    if (filters.q) params.set('q', filters.q);
    if (filters.platform) params.set('platform', filters.platform);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{ items: UiCaseItem[] }>(`/projects/${projectId}/ui/cases${suffix}`);
  },
  getCase: (projectId: string, caseId: string) =>
    apiRequest<UiCaseItem>(`/projects/${projectId}/ui/cases/${caseId}`),
  createCase: (
    projectId: string,
    body: {
      name: string;
      description?: string;
      path?: string;
      scenario?: string;
      platform?: string;
      steps: UiStepView[];
      variables?: Record<string, string>;
      tags?: string[];
    },
  ) =>
    apiRequest<UiCaseItem>(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCase: (
    projectId: string,
    caseId: string,
    body: Partial<{
      name: string;
      description: string;
      path: string;
      scenario: string;
      platform: string;
      steps: UiStepView[];
      variables: Record<string, string>;
      tags: string[];
      changeSummary: string;
    }>,
  ) =>
    apiRequest<UiCaseItem>(`/projects/${projectId}/ui/cases/${caseId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approveCase: (projectId: string, caseId: string) =>
    apiRequest<UiCaseItem>(`/projects/${projectId}/ui/cases/${caseId}/approve`, { method: 'POST' }),
  archiveCase: (projectId: string, caseId: string) =>
    apiRequest<UiCaseItem>(`/projects/${projectId}/ui/cases/${caseId}/archive`, { method: 'POST' }),
  deleteCase: (projectId: string, caseId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/ui/cases/${caseId}`, { method: 'DELETE' }),
  listProposals: (
    projectId: string,
    filters: { status?: string; kind?: string; caseId?: string } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.kind) params.set('kind', filters.kind);
    if (filters.caseId) params.set('caseId', filters.caseId);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{ items: UiHealProposal[] }>(`/projects/${projectId}/ui/proposals${suffix}`);
  },
  acceptProposal: (projectId: string, proposalId: string, note?: string) =>
    apiRequest<{ proposal: UiHealProposal; case: UiCaseItem }>(
      `/projects/${projectId}/ui/proposals/${proposalId}/accept`,
      { method: 'POST', body: JSON.stringify({ ...(note ? { note } : {}) }) },
    ),
  rejectProposal: (projectId: string, proposalId: string, note?: string) =>
    apiRequest<UiHealProposal>(`/projects/${projectId}/ui/proposals/${proposalId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ ...(note ? { note } : {}) }),
    }),
  listHealEvents: (
    projectId: string,
    filters: { runId?: string; caseId?: string; status?: string; limit?: number } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.runId) params.set('runId', filters.runId);
    if (filters.caseId) params.set('caseId', filters.caseId);
    if (filters.status) params.set('status', filters.status);
    if (filters.limit) params.set('limit', String(filters.limit));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{ items: UiHealEventItem[] }>(
      `/projects/${projectId}/ui/heal-events${suffix}`,
    );
  },
  metrics: (projectId: string) => apiRequest<UiMetrics>(`/projects/${projectId}/ui/metrics`),
  resultArtifactBlob: (projectId: string, resultId: string, artifact: string) =>
    apiFetchBlob(
      `/projects/${projectId}/ui/results/${resultId}/artifacts/${encodeURIComponent(artifact)}`,
    ),
  artifactBlobByKey: (projectId: string, key: string) =>
    apiFetchBlob(`/projects/${projectId}/ui/artifact?key=${encodeURIComponent(key)}`),
};

export const defectsApi = {
  list: (
    projectId: string,
    filters: {
      status?: string;
      severity?: string;
      priority?: string;
      assigneeId?: string;
      environmentId?: string;
      q?: string;
      caseId?: string;
      runId?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ) => {
    const params = new URLSearchParams({
      page: String(filters.page ?? 1),
      pageSize: String(filters.pageSize ?? 100),
    });
    if (filters.status) params.set('status', filters.status);
    if (filters.severity) params.set('severity', filters.severity);
    if (filters.priority) params.set('priority', filters.priority);
    if (filters.assigneeId) params.set('assigneeId', filters.assigneeId);
    if (filters.environmentId) params.set('environmentId', filters.environmentId);
    if (filters.q) params.set('q', filters.q);
    if (filters.caseId) params.set('caseId', filters.caseId);
    if (filters.runId) params.set('runId', filters.runId);
    return apiRequest<Paginated<DefectItem>>(`/projects/${projectId}/defects?${params.toString()}`);
  },
  stats: (projectId: string) => apiRequest<DefectStats>(`/projects/${projectId}/defects/stats`),
  get: (projectId: string, defectId: string) =>
    apiRequest<DefectDetail>(`/projects/${projectId}/defects/${defectId}`),
  create: (
    projectId: string,
    body: {
      title: string;
      description?: string;
      severity?: DefectSeverity;
      priority?: DefectPriority;
      assigneeId?: string | null;
      environmentId?: string | null;
      foundVersion?: string;
      fixedVersion?: string;
      caseId?: string | null;
      runId?: string | null;
      resultId?: string | null;
      tags?: string[];
    },
  ) =>
    apiRequest<DefectItem>(`/projects/${projectId}/defects`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  fromResult: (
    projectId: string,
    body: {
      resultId: string;
      title?: string;
      description?: string;
      severity?: DefectSeverity;
      priority?: DefectPriority;
      assigneeId?: string | null;
      environmentId?: string | null;
      foundVersion?: string;
      fixedVersion?: string;
      tags?: string[];
    },
  ) =>
    apiRequest<DefectItem>(`/projects/${projectId}/defects/from-result`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    defectId: string,
    body: Partial<{
      title: string;
      description: string;
      severity: DefectSeverity;
      priority: DefectPriority;
      assigneeId: string | null;
      environmentId: string | null;
      foundVersion: string;
      fixedVersion: string;
      tags: string[];
    }>,
  ) =>
    apiRequest<DefectItem>(`/projects/${projectId}/defects/${defectId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  remove: (projectId: string, defectId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/defects/${defectId}`, {
      method: 'DELETE',
    }),
  transition: (
    projectId: string,
    defectId: string,
    body: { status: DefectStatus; comment?: string; fixedVersion?: string },
  ) =>
    apiRequest<DefectItem>(`/projects/${projectId}/defects/${defectId}/transition`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  comment: (projectId: string, defectId: string, content: string) =>
    apiRequest<DefectActivity>(`/projects/${projectId}/defects/${defectId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  activities: (projectId: string, defectId: string) =>
    apiRequest<{ items: DefectActivity[] }>(
      `/projects/${projectId}/defects/${defectId}/activities`,
    ),
  addLink: (
    projectId: string,
    defectId: string,
    body: { targetType: 'case' | 'run' | 'result' | 'artifact'; targetId: string; label?: string },
  ) =>
    apiRequest<DefectLink>(`/projects/${projectId}/defects/${defectId}/links`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  removeLink: (projectId: string, defectId: string, linkId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/defects/${defectId}/links/${linkId}`, {
      method: 'DELETE',
    }),
  regression: (
    projectId: string,
    defectId: string,
    body: { environmentId?: string; dataSetId?: string; timeoutMs?: number } = {},
  ) =>
    apiRequest<DefectRegressionResult>(`/projects/${projectId}/defects/${defectId}/regression`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export interface GlobalProjectOption {
  id: string;
  name: string;
}

export interface GlobalListParams {
  projectId?: string;
  q?: string;
  status?: string;
  type?: string;
  method?: string;
  riskLevel?: string;
  platform?: string;
  severity?: string;
  priority?: string;
  page?: number;
  pageSize?: number;
}

export interface GlobalFlow {
  id: string;
  modelId: string;
  projectId: string;
  projectName: string;
  name: string;
  description: string;
  endpointRefs: string[];
  riskLevel: string;
  modelVersion: number | null;
  modelTitle: string;
}

export interface GlobalEndpoint {
  id: string;
  modelId: string;
  projectId: string;
  projectName: string;
  method: string;
  path: string;
  operationId: string | null;
  summary: string | null;
  tags: string[];
  successCode: number;
  requiresAuth: boolean;
  riskLevel: string;
  source: string;
  modelVersion: number | null;
  modelTitle: string;
}

export interface GlobalTestPlan {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  scope: { endpoints: string[]; excluded: string[] };
  riskLevel: string;
  summary: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalTestCase {
  id: string;
  projectId: string;
  projectName: string;
  type: string;
  name: string;
  description: string;
  method: string;
  path: string;
  scenario: string;
  status: string;
  source: string;
  confidence: number;
  version: number;
  tags: string[];
  runCount: number;
  passCount: number;
  lastRunStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalSuite {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  description: string;
  type: string;
  caseIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GlobalDataSet {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  description: string;
  rowCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalPerfScenario {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  description: string;
  template: string;
  targetEndpoints: string[];
  version: number;
  status: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalUiCase {
  id: string;
  projectId: string;
  projectName: string;
  type: string;
  name: string;
  description: string;
  path: string;
  scenario: string;
  platform: string;
  status: string;
  version: number;
  tags: string[];
  runCount: number;
  passCount: number;
  lastRunStatus: string | null;
  healCount: number;
  uiHealthStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface GlobalRun {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  type: string;
  trigger: string;
  status: string;
  stats: RunStats;
  suiteName: string | null;
  environmentName: string | null;
  dataSetName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface GlobalDefect {
  id: string;
  projectId: string;
  projectName: string;
  number: number;
  code: string;
  title: string;
  description: string;
  status: DefectStatus;
  severity: DefectSeverity;
  priority: DefectPriority;
  caseId: string | null;
  runId: string | null;
  foundVersion: string;
  fixedVersion: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface GlobalAuditLog extends Omit<AuditLog, 'projectId'> {
  projectId: string | null;
  projectName: string | null;
}

function globalList<T>(resource: string, params: GlobalListParams): Promise<Paginated<T>> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const suffix = search.toString() ? `?${search.toString()}` : '';
  return apiRequest<Paginated<T>>(`/global/${resource}${suffix}`);
}

export const globalApi = {
  projects: () => apiRequest<{ items: GlobalProjectOption[] }>('/global/projects'),
  flows: (params: GlobalListParams = {}) => globalList<GlobalFlow>('flows', params),
  endpoints: (params: GlobalListParams = {}) => globalList<GlobalEndpoint>('endpoints', params),
  testPlans: (params: GlobalListParams = {}) => globalList<GlobalTestPlan>('test-plans', params),
  testCases: (params: GlobalListParams = {}) => globalList<GlobalTestCase>('test-cases', params),
  suites: (params: GlobalListParams = {}) => globalList<GlobalSuite>('suites', params),
  dataSets: (params: GlobalListParams = {}) => globalList<GlobalDataSet>('data-sets', params),
  perf: (params: GlobalListParams = {}) => globalList<GlobalPerfScenario>('perf', params),
  uiCases: (params: GlobalListParams = {}) => globalList<GlobalUiCase>('ui-cases', params),
  runs: (params: GlobalListParams = {}) => globalList<GlobalRun>('runs', params),
  defects: (params: GlobalListParams = {}) => globalList<GlobalDefect>('defects', params),
  tasks: (params: GlobalListParams = {}) => globalList<GlobalGenerationTask>('tasks', params),
  task: (taskId: string) => apiRequest<GlobalGenerationTask>(`/global/tasks/${taskId}`),
  auditLogs: (params: GlobalListParams = {}) => globalList<GlobalAuditLog>('audit-logs', params),
};

export type DoubleTemplate = 'http_stub' | 'sms' | 'email' | 'wechat';
export type DoubleStatus = 'draft' | 'approved' | 'archived';

export interface DoubleScenario {
  id: string;
  name?: string;
  fault?: 'none' | 'timeout' | 'error_5xx' | 'rate_limit' | 'invalid';
  delayMs?: number;
  status?: number;
  body?: unknown;
  when?: {
    jsCode?: string;
    contains?: string;
    header?: string;
    headerValue?: string;
    query?: string;
    queryValue?: string;
    method?: string;
    path?: string;
  };
  times?: number;
  default?: boolean;
}

export interface DoubleConfig {
  scenarios: DoubleScenario[];
  defaultCode?: string;
  upstream?: string;
  record?: boolean;
  users?: Array<{ jsCode: string; openid: string; unionid?: string }>;
}

export interface DoubleItem {
  id: string;
  projectId?: string;
  name: string;
  slug: string;
  template: DoubleTemplate;
  description?: string;
  hosts: string[];
  config: DoubleConfig;
  status: DoubleStatus;
  version: number;
  stubPath?: string;
  invocationCount?: number;
  lastInvocationAt?: string | null;
}

export interface DoubleInvocation {
  id: string;
  kind: 'stub' | 'recorded' | 'egress_blocked';
  host: string;
  method: string;
  path: string;
  scenario: string;
  fault: string;
  statusCode: number | null;
  durationMs: number;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  result: Record<string, unknown>;
  createdAt: string;
}

export interface DoubleInboxItem {
  id: string;
  createdAt: string;
  kind: string;
  to: string;
  code: string;
  subject: string;
  content: string;
  links: string[];
  result: Record<string, unknown>;
}

export interface IsolationCheck {
  key: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  hint?: string;
}

export interface IsolationEndpointOverride {
  doubleId: string;
  slug: string;
  name: string;
  template: DoubleTemplate;
  status: DoubleStatus;
  hosts: string[];
  stubPath: string;
  stubUrl: string;
  suggestedEnvKey: string;
}

export interface IsolationPreflight {
  found: boolean;
  environmentId?: string;
  environmentName?: string;
  kind?: EnvironmentKind;
  isolation?: IsolationLevel;
  canRun?: boolean;
  checks: IsolationCheck[];
  endpoints: IsolationEndpointOverride[];
  doubles: Array<{
    id: string;
    name: string;
    slug: string;
    template: DoubleTemplate;
    status: DoubleStatus;
    hosts: string[];
  }>;
}

export interface EnvironmentSession {
  id: string;
  projectId: string;
  environmentId: string;
  runId: string | null;
  status: 'starting' | 'running' | 'failed' | 'stopped';
  isolation: IsolationLevel;
  trigger: string;
  network: string;
  containers: Array<{ name?: string; role?: string; image?: string; ip?: string }>;
  endpoints: Record<string, unknown>;
  error: string;
  startedAt: string;
  stoppedAt: string | null;
  expiresAt: string | null;
}

export interface IsolationDrift {
  id: string;
  doubleId: string;
  doubleName: string;
  doubleSlug: string;
  method: string;
  path: string;
  expected: string;
  actual: string;
  sample: Record<string, unknown>;
  resolved: boolean;
  createdAt: string;
}

export interface IsolationOverview {
  gateway: {
    stubBasePath: string;
    publicBaseUrl: string;
    listenerPort: number;
    managedSupported: boolean;
    dockerVersion: string | null;
    gatewayImage: string;
  };
  environments: Array<{
    id: string;
    name: string;
    baseUrl: string;
    kind: EnvironmentKind;
    isolation: IsolationLevel;
    doubles: string[];
    blueprint: EnvironmentBlueprint;
    linkedDoubles: Array<{
      id: string;
      name: string;
      slug: string;
      status: DoubleStatus;
      template: DoubleTemplate;
    }>;
    missingDoubleIds: string[];
  }>;
  doubles: Array<{
    id: string;
    name: string;
    slug: string;
    template: DoubleTemplate;
    status: DoubleStatus;
    hosts: string[];
    config: DoubleConfig;
    version: number;
    stubUrl: string;
    invocationCount: number;
    lastInvocationAt: string | null;
  }>;
  counts: {
    doubles: number;
    approved: number;
    invocations24h: number;
    egressBlocked24h: number;
    drifts: number;
  };
  sessions: EnvironmentSession[];
  drifts: IsolationDrift[];
  templates: Array<{
    template: DoubleTemplate;
    label: string;
    summary: string;
    defaultHosts: string[];
    defaultPathHint: string;
  }>;
}

export interface RunExternalDependencies {
  runId: string;
  totalInvocations: number;
  doubles: Array<{
    doubleId: string | null;
    slug: string;
    name: string;
    template: string;
    calls: number;
    faults: number;
    scenarios: Record<string, number>;
    lastAt: string;
  }>;
  egressBlocked: Array<{
    host: string;
    method: string;
    path: string;
    count: number;
    lastAt: string;
  }>;
  drifts: IsolationDrift[];
}

export const doublesApi = {
  templates: (projectId: string) =>
    apiRequest<{ items: Array<{ template: DoubleTemplate; label: string; summary: string }> }>(
      `/projects/${projectId}/doubles/templates`,
    ),
  list: (projectId: string) =>
    apiRequest<{ items: DoubleItem[] }>(`/projects/${projectId}/doubles`),
  create: (
    projectId: string,
    body: {
      name: string;
      slug?: string;
      template: DoubleTemplate;
      description?: string;
      hosts?: string[];
      config?: unknown;
    },
  ) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  update: (
    projectId: string,
    id: string,
    body: { name?: string; description?: string; hosts?: string[]; config?: unknown },
  ) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  approve: (projectId: string, id: string) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles/${id}/approve`, { method: 'POST' }),
  archive: (projectId: string, id: string) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles/${id}/archive`, { method: 'POST' }),
  restore: (projectId: string, id: string) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles/${id}/restore`, { method: 'POST' }),
  remove: (projectId: string, id: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/doubles/${id}`, { method: 'DELETE' }),
  invocations: (
    projectId: string,
    id: string,
    params?: { runId?: string; kind?: string; limit?: number },
  ) => {
    const query = new URLSearchParams();
    if (params?.runId) query.set('runId', params.runId);
    if (params?.kind) query.set('kind', params.kind);
    if (params?.limit) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return apiRequest<{ items: DoubleInvocation[] }>(
      `/projects/${projectId}/doubles/${id}/invocations${suffix}`,
    );
  },
  inbox: (
    projectId: string,
    id: string,
    params?: { to?: string; runId?: string; limit?: number },
  ) => {
    const query = new URLSearchParams();
    if (params?.to) query.set('to', params.to);
    if (params?.runId) query.set('runId', params.runId);
    if (params?.limit) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return apiRequest<{ items: DoubleInboxItem[] }>(
      `/projects/${projectId}/doubles/${id}/inbox${suffix}`,
    );
  },
  promote: (projectId: string, id: string, invocationIds: string[]) =>
    apiRequest<DoubleItem>(`/projects/${projectId}/doubles/${id}/promote`, {
      method: 'POST',
      body: JSON.stringify({ invocationIds }),
    }),
};

export const isolationApi = {
  overview: (projectId: string) =>
    apiRequest<IsolationOverview>(`/projects/${projectId}/isolation/overview`),
  preflight: (projectId: string, environmentId?: string) =>
    apiRequest<IsolationPreflight>(
      `/projects/${projectId}/isolation/preflight${environmentId ? `?environmentId=${environmentId}` : ''}`,
    ),
  sessions: (projectId: string) =>
    apiRequest<{ items: EnvironmentSession[]; gatewayListenerPort: number }>(
      `/projects/${projectId}/isolation/sessions`,
    ),
  startSession: (projectId: string, environmentId: string) =>
    apiRequest<EnvironmentSession>(
      `/projects/${projectId}/isolation/environments/${environmentId}/sessions`,
      { method: 'POST' },
    ),
  stopSession: (projectId: string, sessionId: string) =>
    apiRequest<EnvironmentSession>(`/projects/${projectId}/isolation/sessions/${sessionId}/stop`, {
      method: 'POST',
    }),
  runExternal: (projectId: string, runId: string) =>
    apiRequest<RunExternalDependencies>(`/projects/${projectId}/isolation/runs/${runId}/external`),
  resolveDrift: (projectId: string, driftId: string) =>
    apiRequest<{ ok: boolean }>(`/projects/${projectId}/isolation/drifts/${driftId}/resolve`, {
      method: 'POST',
    }),
};

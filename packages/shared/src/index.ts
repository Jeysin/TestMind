import type { SupportedLocale } from './locale';

export const APP_NAME = 'TestMind';
export const APP_VERSION = '0.1.0';

export {
  DEFAULT_LOCALE,
  isSupportedLocale,
  matchAcceptLanguage,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './locale';

export const QUEUE_NAMES = {
  ai: 'ai',
  api: 'api',
  perf: 'perf',
  uiWeb: 'ui-web',
  uiDesktop: 'ui-desktop',
  system: 'system',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** PostgreSQL major versions that TestMind supports for external instances (18 is recommended). */
export const PG_SUPPORTED_MAJOR_VERSIONS = [16, 17, 18, 19] as const;
export const PG_RECOMMENDED_MAJOR_VERSION = 18;

export type TestCaseType = 'api' | 'perf' | 'ui_web' | 'ui_desktop';
export type TestCaseSource = 'ai' | 'human' | 'import' | 'traffic';

export interface PlanPassCriteriaDefaults {
  minPassRate: number;
  minCoverage: number;
  maxHighRiskFailures: number;
}

/**
 * Product-defined default acceptance criteria for test plans (strict mode):
 * all executed results pass, every endpoint in the plan scope is covered,
 * and no high-risk endpoint fails.
 */
export const DEFAULT_PLAN_PASS_CRITERIA: PlanPassCriteriaDefaults = {
  minPassRate: 1,
  minCoverage: 1,
  maxHighRiskFailures: 0,
};

export function defaultPlanPassCriteria(): PlanPassCriteriaDefaults {
  return { ...DEFAULT_PLAN_PASS_CRITERIA };
}

export const PROJECT_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

const ROLE_RANK: Record<ProjectRole, number> = {
  viewer: 1,
  member: 2,
  admin: 3,
  owner: 4,
};

export function isProjectRole(value: string): value is ProjectRole {
  return (PROJECT_ROLES as readonly string[]).includes(value);
}

export function roleAtLeast(actual: ProjectRole, required: ProjectRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export const MODEL_PROVIDERS = ['openai-compatible', 'anthropic'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  AUTH_INVALID_CREDENTIALS: 'AUTH_INVALID_CREDENTIALS',
  AUTH_TOKEN_INVALID: 'AUTH_TOKEN_INVALID',
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  SETUP_ALREADY_COMPLETED: 'SETUP_ALREADY_COMPLETED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  DATA_READINESS_BLOCKED_ENV_READ_ONLY: 'DATA_READINESS_BLOCKED_ENV_READ_ONLY',
  DATA_FIXTURE_NOT_APPROVED: 'DATA_FIXTURE_NOT_APPROVED',
  DATA_FIXTURE_ARCHIVED: 'DATA_FIXTURE_ARCHIVED',
  DATA_FIXTURE_IN_USE: 'DATA_FIXTURE_IN_USE',
  DEFECT_FROM_BLOCKED_RESULT: 'DEFECT_FROM_BLOCKED_RESULT',
  DATA_SOURCE_IN_USE: 'DATA_SOURCE_IN_USE',
  DATA_QUERY_REJECTED: 'DATA_QUERY_REJECTED',
  NO_BLOCKED_RESULTS: 'NO_BLOCKED_RESULTS',
  DOUBLE_NOT_APPROVED: 'DOUBLE_NOT_APPROVED',
  DOUBLE_ARCHIVED: 'DOUBLE_ARCHIVED',
  DOUBLE_HOST_IN_USE: 'DOUBLE_HOST_IN_USE',
  ISOLATION_RUNTIME_FAILED: 'ISOLATION_RUNTIME_FAILED',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const RESULT_STATUSES = ['passed', 'failed', 'error', 'blocked'] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'blocked',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const BLOCKED_REASON_CODES = {
  DATA_UNBOUND: 'data_unbound',
  ENV_MISSING: 'env_missing',
  DATASET_FIELD_MISSING: 'dataset_field_missing',
  RESOURCE_MISSING: 'resource_missing',
  RESOURCE_DISABLED: 'resource_disabled',
  RESOURCE_EMPTY: 'resource_empty',
  RESOURCE_INVALID: 'resource_invalid',
  RESOURCE_ERROR: 'resource_error',
  SETUP_FAILED: 'setup_failed',
  SETUP_EXTRACT_MISSING: 'setup_extract_missing',
  UNRESOLVED_VARIABLE: 'unresolved_variable',
  FIXTURE_NOT_APPROVED: 'fixture_not_approved',
  FIXTURE_ARCHIVED: 'fixture_archived',
  FIXTURE_NOT_ATTACHED: 'fixture_not_attached',
  READ_ONLY_ENVIRONMENT: 'read_only_environment',
  DOUBLE_UNAVAILABLE: 'double_unavailable',
  DOUBLE_NOT_APPROVED: 'double_not_approved',
  DOUBLE_ARCHIVED: 'double_archived',
  DOUBLE_FIELD_MISSING: 'double_field_missing',
  EGRESS_BLOCKED: 'egress_blocked',
  ENV_NOT_READY: 'env_not_ready',
} as const;
export type BlockedReasonCode = (typeof BLOCKED_REASON_CODES)[keyof typeof BLOCKED_REASON_CODES];

export const ISOLATION = {
  environmentKinds: ['attached', 'managed'] as const,
  levels: ['shared', 'ephemeral', 'hermetic'] as const,
  doubleTemplates: ['http_stub', 'sms', 'email', 'wechat'] as const,
  doubleStatuses: ['draft', 'approved', 'archived'] as const,
  invocationKinds: ['stub', 'recorded', 'egress_blocked'] as const,
  maxScenariosPerDouble: 40,
  maxHostsPerDouble: 20,
  maxInvocationsPerDoublePerRun: 2000,
} as const;
export type EnvironmentKind = (typeof ISOLATION.environmentKinds)[number];
export type IsolationLevel = (typeof ISOLATION.levels)[number];
export type DoubleTemplate = (typeof ISOLATION.doubleTemplates)[number];
export type DoubleStatus = (typeof ISOLATION.doubleStatuses)[number];
export type InvocationKind = (typeof ISOLATION.invocationKinds)[number];

export const DATA_PROVISIONING_MODES = ['allow', 'read_only'] as const;
export type DataProvisioningMode = (typeof DATA_PROVISIONING_MODES)[number];

export const DATA_LIMITS = {
  maxFixtureSteps: 20,
  maxFixturesPerRun: 20,
  defaultResourceQueryTimeoutMs: 5000,
  defaultResourceMaxRows: 100,
  maxFixtureRunsQuery: 200,
} as const;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ApiErrorPayload {
  error: {
    code: ErrorCode | string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface UserSummary {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  /** Personal UI language preference; null means "not set" (follow browser then instance default). */
  locale?: SupportedLocale | null;
}

/**
 * Generates a UUIDv7 (timestamp-ordered) in the application layer.
 * This keeps TestMind compatible with PostgreSQL 16/17 where uuidv7() is unavailable.
 */
export function uuidv7(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = (
    globalThis as {
      crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  const now = BigInt(Date.now());
  bytes[0] = Number((now >> 40n) & 0xffn);
  bytes[1] = Number((now >> 32n) & 0xffn);
  bytes[2] = Number((now >> 24n) & 0xffn);
  bytes[3] = Number((now >> 16n) & 0xffn);
  bytes[4] = Number((now >> 8n) & 0xffn);
  bytes[5] = Number(now & 0xffn);

  // version 7
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  // RFC 4122 variant
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

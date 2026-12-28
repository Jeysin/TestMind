import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  name: text('name').notNull(),
  role: text('role').notNull().default('user'),
  locale: text('locale'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('refresh_tokens_token_hash_idx').on(table.tokenHash),
    index('refresh_tokens_user_id_idx').on(table.userId),
  ],
);

export const userSshKeys = pgTable('user_ssh_keys', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  publicKey: text('public_key').notNull(),
  privateKeyEncrypted: text('private_key_encrypted').notNull(),
  fingerprint: text('fingerprint').notNull().default(''),
  comment: text('comment').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('api_tokens_token_hash_idx').on(table.tokenHash),
    index('api_tokens_user_id_idx').on(table.userId),
  ],
);

export const modelConfigs = pgTable('model_configs', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  provider: text('provider').notNull(),
  baseUrl: text('base_url').notNull(),
  model: text('model').notNull(),
  apiKeyEncrypted: text('api_key_encrypted').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  repoUrl: text('repo_url').notNull().default(''),
  repoBranch: text('repo_branch').notNull().default(''),
  gitSyncStatus: text('git_sync_status').notNull().default('never'),
  gitSyncError: text('git_sync_error').notNull().default(''),
  gitSyncAt: timestamp('git_sync_at', { withTimezone: true }),
  modelConfigId: uuid('model_config_id').references(() => modelConfigs.id, {
    onDelete: 'set null',
  }),
  contentLocale: text('content_locale'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('project_members_project_user_idx').on(table.projectId, table.userId),
    index('project_members_user_id_idx').on(table.userId),
  ],
);

export const environments = pgTable(
  'environments',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    variables: jsonb('variables').$type<Record<string, string>>().notNull().default({}),
    dataPolicy: jsonb('data_policy')
      .$type<{ provisioningMode?: string; allowSeedScripts?: boolean }>()
      .notNull()
      .default({}),
    /** attached: TestMind only calls an existing baseUrl; managed: TestMind boots SUT + infra per run. */
    kind: text('kind').notNull().default('attached'),
    /** shared | ephemeral | hermetic (must be shared for attached environments). */
    isolation: text('isolation').notNull().default('shared'),
    /** Linked dependency double ids for this environment. */
    doubles: jsonb('doubles').$type<string[]>().notNull().default([]),
    /** Managed runtime blueprint (sut image/command/env/port, infra list). */
    blueprint: jsonb('blueprint').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('environments_project_name_idx').on(table.projectId, table.name)],
);

export const secrets = pgTable(
  'secrets',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    key: text('key').notNull(),
    valueEncrypted: text('value_encrypted').notNull(),
    description: text('description').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('secrets_project_id_idx').on(table.projectId)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id'),
    actorId: uuid('actor_id'),
    actorEmail: text('actor_email'),
    action: text('action').notNull(),
    resourceType: text('resource_type'),
    resourceId: text('resource_id'),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_logs_project_id_idx').on(table.projectId),
    index('audit_logs_actor_id_idx').on(table.actorId),
    index('audit_logs_project_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const systemModels = pgTable(
  'system_models',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    sourceType: text('source_type').notNull(),
    sourceRef: text('source_ref').notNull().default(''),
    title: text('title').notNull(),
    apiVersion: text('api_version').notNull().default(''),
    summary: text('summary').notNull().default(''),
    riskProfile: jsonb('risk_profile')
      .$type<{ high: number; medium: number; low: number }>()
      .notNull()
      .default({ high: 0, medium: 0, low: 0 }),
    schemas: jsonb('schemas').$type<Record<string, unknown>>().notNull().default({}),
    sourceContext: jsonb('source_context')
      .$type<Array<{ path: string; content: string }>>()
      .notNull()
      .default([]),
    rawSpec: text('raw_spec'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('system_models_project_id_idx').on(table.projectId)],
);

export const apiEndpoints = pgTable(
  'api_endpoints',
  {
    id: uuid('id').primaryKey(),
    modelId: uuid('model_id')
      .notNull()
      .references(() => systemModels.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    path: text('path').notNull(),
    operationId: text('operation_id'),
    summary: text('summary'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    parameters: jsonb('parameters').$type<unknown[]>().notNull().default([]),
    requestSchema: jsonb('request_schema').$type<unknown>(),
    responseSchema: jsonb('response_schema').$type<unknown>(),
    requestContentType: text('request_content_type'),
    analysis: jsonb('analysis').$type<Record<string, unknown>>().notNull().default({}),
    successCode: integer('success_code').notNull().default(200),
    requiresAuth: boolean('requires_auth').notNull().default(false),
    riskLevel: text('risk_level').notNull().default('low'),
    source: text('source').notNull().default('openapi'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('api_endpoints_model_id_idx').on(table.modelId)],
);

export const businessFlows = pgTable(
  'business_flows',
  {
    id: uuid('id').primaryKey(),
    modelId: uuid('model_id')
      .notNull()
      .references(() => systemModels.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    endpointRefs: jsonb('endpoint_refs').$type<string[]>().notNull().default([]),
    riskLevel: text('risk_level').notNull().default('low'),
  },
  (table) => [index('business_flows_model_id_idx').on(table.modelId)],
);

export const testPlans = pgTable(
  'test_plans',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    modelId: uuid('model_id').references(() => systemModels.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    scope: jsonb('scope').$type<{ endpoints: string[]; excluded: string[] }>().notNull(),
    riskLevel: text('risk_level').notNull().default('medium'),
    strategy: jsonb('strategy')
      .$type<{ approach: string; scenarios: string[]; notes?: string[] }>()
      .notNull(),
    passCriteria: jsonb('pass_criteria')
      .$type<{ minPassRate: number; minCoverage: number; maxHighRiskFailures: number }>()
      .notNull(),
    summary: text('summary').notNull().default(''),
    status: text('status').notNull().default('draft'),
    fixtureIds: jsonb('fixture_ids').$type<string[]>().notNull().default([]),
    defaultDataSetId: uuid('default_data_set_id').references(() => testDataSets.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('test_plans_project_id_idx').on(table.projectId)],
);

export const testCases = pgTable(
  'test_cases',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    modelId: uuid('model_id').references(() => systemModels.id, { onDelete: 'set null' }),
    type: text('type').notNull().default('api'),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    method: text('method').notNull(),
    path: text('path').notNull(),
    scenario: text('scenario').notNull(),
    request: jsonb('request').$type<Record<string, unknown>>().notNull().default({}),
    assertions: jsonb('assertions').$type<unknown[]>().notNull().default([]),
    variables: jsonb('variables').$type<unknown[]>().notNull().default([]),
    source: text('source').notNull().default('ai'),
    confidence: real('confidence').notNull().default(0),
    assertionStrength: integer('assertion_strength').notNull().default(1),
    validationReport: jsonb('validation_report')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('draft'),
    taskId: uuid('task_id'),
    createdBy: uuid('created_by').references(() => users.id),
    version: integer('version').notNull().default(1),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    scripts: jsonb('scripts').$type<{ pre?: string; post?: string }>().notNull().default({}),
    extractions: jsonb('extractions').$type<Array<Record<string, unknown>>>().notNull().default([]),
    steps: jsonb('steps').$type<unknown[]>().notNull().default([]),
    platform: text('platform').notNull().default(''),
    healCount: integer('heal_count').notNull().default(0),
    consecutiveHealCount: integer('consecutive_heal_count').notNull().default(0),
    uiHealthStatus: text('ui_health_status').notNull().default('healthy'),
    lastHealedAt: timestamp('last_healed_at', { withTimezone: true }),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    lastRunStatus: text('last_run_status'),
    runCount: integer('run_count').notNull().default(0),
    passCount: integer('pass_count').notNull().default(0),
    avgDurationMs: real('avg_duration_ms').notNull().default(0),
    stabilityScore: real('stability_score').notNull().default(0),
    dataRequirements: jsonb('data_requirements').$type<unknown[]>().notNull().default([]),
    fixtureIds: jsonb('fixture_ids').$type<string[]>().notNull().default([]),
    blockedCount: integer('blocked_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('test_cases_project_id_idx').on(table.projectId),
    index('test_cases_status_idx').on(table.status),
    index('test_cases_project_type_idx').on(table.projectId, table.type),
    index('test_cases_project_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const testPlanCases = pgTable(
  'test_plan_cases',
  {
    planId: uuid('plan_id')
      .notNull()
      .references(() => testPlans.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.planId, table.caseId] }),
    index('test_plan_cases_case_id_idx').on(table.caseId),
  ],
);

export const testCaseVersions = pgTable(
  'test_case_versions',
  {
    id: uuid('id').primaryKey(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => testCases.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    changeSummary: text('change_summary').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('test_case_versions_case_version_idx').on(table.caseId, table.version),
    index('test_case_versions_case_id_idx').on(table.caseId),
  ],
);

export const testSuites = pgTable(
  'test_suites',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull().default('custom'),
    caseIds: jsonb('case_ids').$type<string[]>().notNull().default([]),
    fixtureIds: jsonb('fixture_ids').$type<string[]>().notNull().default([]),
    defaultDataSetId: uuid('default_data_set_id').references(() => testDataSets.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('test_suites_project_id_idx').on(table.projectId)],
);

export const testDataSets = pgTable(
  'test_data_sets',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    rows: jsonb('rows').$type<Array<Record<string, unknown>>>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('test_data_sets_project_id_idx').on(table.projectId)],
);

export const testRuns = pgTable(
  'test_runs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    suiteId: uuid('suite_id').references(() => testSuites.id, { onDelete: 'set null' }),
    planId: uuid('plan_id').references(() => testPlans.id, { onDelete: 'set null' }),
    planSnapshot: jsonb('plan_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    dataSetId: uuid('data_set_id').references(() => testDataSets.id, { onDelete: 'set null' }),
    fixtureIds: jsonb('fixture_ids').$type<string[]>().notNull().default([]),
    dataPlan: jsonb('data_plan').$type<Record<string, unknown>>().notNull().default({}),
    caseIds: jsonb('case_ids').$type<string[]>().notNull().default([]),
    name: text('name').notNull(),
    type: text('type').notNull().default('suite'),
    trigger: text('trigger').notNull().default('manual'),
    status: text('status').notNull().default('queued'),
    stats: jsonb('stats').$type<Record<string, unknown>>().notNull().default({}),
    shareToken: text('share_token').unique(),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    error: text('error'),
  },
  (table) => [
    index('test_runs_project_id_idx').on(table.projectId),
    index('test_runs_project_created_idx').on(table.projectId, table.createdAt),
    index('test_runs_plan_id_idx').on(table.planId),
  ],
);

export const testResults = pgTable(
  'test_results',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => testRuns.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id').references(() => testCases.id, { onDelete: 'set null' }),
    caseVersion: integer('case_version').notNull().default(1),
    caseSnapshot: jsonb('case_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    iteration: integer('iteration').notNull().default(0),
    status: text('status').notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    requestSnapshot: jsonb('request_snapshot')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    responseSnapshot: jsonb('response_snapshot')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    assertionResults: jsonb('assertion_results').$type<unknown[]>().notNull().default([]),
    error: text('error'),
    blockedReason: jsonb('blocked_reason').$type<Record<string, unknown> | null>(),
    dataTrace: jsonb('data_trace').$type<Record<string, unknown>>().notNull().default({}),
    artifacts: jsonb('artifacts').$type<Record<string, unknown>>().notNull().default({}),
    healed: boolean('healed').notNull().default(false),
    healRecords: jsonb('heal_records').$type<unknown[]>().notNull().default([]),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('test_results_run_id_idx').on(table.runId),
    index('test_results_case_id_idx').on(table.caseId),
    index('test_results_case_executed_idx').on(table.caseId, table.executedAt),
  ],
);

export const defects = pgTable(
  'defects',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: text('status').notNull().default('new'),
    severity: text('severity').notNull().default('major'),
    priority: text('priority').notNull().default('medium'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    foundVersion: text('found_version').notNull().default(''),
    fixedVersion: text('fixed_version').notNull().default(''),
    caseId: uuid('case_id').references(() => testCases.id, { onDelete: 'set null' }),
    caseVersion: integer('case_version'),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    resultId: uuid('result_id').references(() => testResults.id, { onDelete: 'set null' }),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    regressionRunId: uuid('regression_run_id').references(() => testRuns.id, {
      onDelete: 'set null',
    }),
    lastRegressionRunId: uuid('last_regression_run_id').references(() => testRuns.id, {
      onDelete: 'set null',
    }),
    lastRegressionResultId: uuid('last_regression_result_id').references(() => testResults.id, {
      onDelete: 'set null',
    }),
    lastRegressionStatus: text('last_regression_status'),
    lastRegressionAt: timestamp('last_regression_at', { withTimezone: true }),
    reopenCount: integer('reopen_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('defects_project_number_idx').on(table.projectId, table.number),
    index('defects_project_id_idx').on(table.projectId),
    index('defects_status_idx').on(table.status),
    index('defects_assignee_id_idx').on(table.assigneeId),
    index('defects_project_updated_idx').on(table.projectId, table.updatedAt),
  ],
);

export const defectActivities = pgTable(
  'defect_activities',
  {
    id: uuid('id').primaryKey(),
    defectId: uuid('defect_id')
      .notNull()
      .references(() => defects.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    content: text('content').notNull().default(''),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('defect_activities_defect_id_idx').on(table.defectId),
    index('defect_activities_project_id_idx').on(table.projectId),
  ],
);

export const defectLinks = pgTable(
  'defect_links',
  {
    id: uuid('id').primaryKey(),
    defectId: uuid('defect_id')
      .notNull()
      .references(() => defects.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    label: text('label').notNull().default(''),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('defect_links_unique_idx').on(table.defectId, table.targetType, table.targetId),
    index('defect_links_defect_id_idx').on(table.defectId),
    index('defect_links_target_idx').on(table.targetType, table.targetId),
  ],
);

export const changeEvents = pgTable(
  'change_events',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    provider: text('provider').notNull().default('manual'),
    eventType: text('event_type').notNull().default('manual_sync'),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    status: text('status').notNull().default('received'),
    dedupeKey: text('dedupe_key'),
    deliveryId: text('delivery_id'),
    repository: text('repository').notNull().default(''),
    branch: text('branch').notNull().default(''),
    baseRef: text('base_ref').notNull().default(''),
    headRef: text('head_ref').notNull().default(''),
    baseCommit: text('base_commit').notNull().default(''),
    headCommit: text('head_commit').notNull().default(''),
    sourceRef: text('source_ref').notNull().default(''),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    incoming: jsonb('incoming').$type<Record<string, unknown>>().notNull().default({}),
    diff: jsonb('diff').$type<Record<string, unknown>>().notNull().default({}),
    impact: jsonb('impact').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    baselineModelId: uuid('baseline_model_id').references(() => systemModels.id, {
      onDelete: 'set null',
    }),
    appliedModelId: uuid('applied_model_id').references(() => systemModels.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    analyzedAt: timestamp('analyzed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('change_events_project_dedupe_idx').on(table.projectId, table.dedupeKey),
    index('change_events_project_id_idx').on(table.projectId),
    index('change_events_status_idx').on(table.status),
    index('change_events_project_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const updateProposals = pgTable(
  'update_proposals',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    changeEventId: uuid('change_event_id')
      .notNull()
      .references(() => changeEvents.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id').references(() => testCases.id, { onDelete: 'set null' }),
    type: text('type').notNull().default('update_case'),
    status: text('status').notNull().default('pending'),
    title: text('title').notNull(),
    rationale: text('rationale').notNull().default(''),
    confidence: real('confidence').notNull().default(0),
    category: text('category').notNull().default(''),
    currentVersion: integer('current_version'),
    proposedCase: jsonb('proposed_case').$type<Record<string, unknown>>().notNull().default({}),
    diff: jsonb('diff').$type<unknown[]>().notNull().default([]),
    provider: text('provider').notNull().default('fixture'),
    model: text('model').notNull().default(''),
    promptVersion: text('prompt_version').notNull().default(''),
    appliedCaseId: uuid('applied_case_id').references(() => testCases.id, {
      onDelete: 'set null',
    }),
    appliedVersion: integer('applied_version'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewNote: text('review_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('update_proposals_project_id_idx').on(table.projectId),
    index('update_proposals_event_id_idx').on(table.changeEventId),
    index('update_proposals_status_idx').on(table.status),
  ],
);

export const perfScenarios = pgTable(
  'perf_scenarios',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    template: text('template').notNull().default('ramp'),
    targetEndpoints: jsonb('target_endpoints').$type<string[]>().notNull().default([]),
    loadProfile: jsonb('load_profile').$type<Record<string, unknown>>().notNull().default({}),
    thresholds: jsonb('thresholds').$type<Record<string, unknown>>().notNull().default({}),
    script: text('script').notNull().default(''),
    scriptLanguage: text('script_language').notNull().default('js'),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('draft'),
    source: text('source').notNull().default('manual'),
    modelId: uuid('model_id').references(() => modelConfigs.id, { onDelete: 'set null' }),
    confidence: real('confidence').notNull().default(0),
    rationale: text('rationale').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('perf_scenarios_project_id_idx').on(table.projectId)],
);

export const perfRuns = pgTable(
  'perf_runs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scenarioId: uuid('scenario_id').references(() => perfScenarios.id, { onDelete: 'set null' }),
    scenarioName: text('scenario_name').notNull().default(''),
    scenarioVersion: integer('scenario_version').notNull().default(1),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    status: text('status').notNull().default('queued'),
    trigger: text('trigger').notNull().default('manual'),
    scriptSnapshot: text('script_snapshot').notNull().default(''),
    loadProfile: jsonb('load_profile').$type<Record<string, unknown>>().notNull().default({}),
    thresholds: jsonb('thresholds').$type<Record<string, unknown>>().notNull().default({}),
    passedThresholds: boolean('passed_thresholds'),
    metrics: jsonb('metrics').$type<Record<string, unknown>>().notNull().default({}),
    timeSeries: jsonb('time_series').$type<unknown[]>().notNull().default([]),
    thresholdResults: jsonb('threshold_results').$type<unknown[]>().notNull().default([]),
    baselineComparison: jsonb('baseline_comparison')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    aiInterpretation: jsonb('ai_interpretation')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    artifacts: jsonb('artifacts').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('perf_runs_project_id_idx').on(table.projectId),
    index('perf_runs_scenario_id_idx').on(table.scenarioId),
    index('perf_runs_status_idx').on(table.status),
  ],
);

export const perfBaselines = pgTable(
  'perf_baselines',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    scenarioId: uuid('scenario_id')
      .notNull()
      .references(() => perfScenarios.id, { onDelete: 'cascade' }),
    scenarioVersion: integer('scenario_version').notNull().default(1),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id').references(() => perfRuns.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    status: text('status').notNull().default('pending'),
    metrics: jsonb('metrics').$type<Record<string, unknown>>().notNull().default({}),
    thresholds: jsonb('thresholds').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    activatedBy: uuid('activated_by').references(() => users.id, { onDelete: 'set null' }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('perf_baselines_project_id_idx').on(table.projectId),
    index('perf_baselines_scenario_id_idx').on(table.scenarioId),
    index('perf_baselines_status_idx').on(table.status),
  ],
);

export const uiHealEvents = pgTable(
  'ui_heal_events',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    resultId: uuid('result_id'),
    caseId: uuid('case_id').references(() => testCases.id, { onDelete: 'set null' }),
    caseVersion: integer('case_version').notNull().default(1),
    stepIndex: integer('step_index').notNull().default(0),
    stepAction: text('step_action').notNull().default(''),
    layer: integer('layer').notNull().default(0),
    status: text('status').notNull().default('healed'),
    kind: text('kind').notNull().default('locator'),
    oldLocator: jsonb('old_locator').$type<Record<string, unknown> | null>(),
    newLocator: jsonb('new_locator').$type<Record<string, unknown> | null>(),
    confidence: real('confidence').notNull().default(0),
    reason: text('reason').notNull().default(''),
    guardrail: text('guardrail').notNull().default(''),
    strategyDetail: text('strategy_detail').notNull().default(''),
    verification: jsonb('verification').$type<Record<string, unknown>>().notNull().default({}),
    attempts: jsonb('attempts').$type<unknown[]>().notNull().default([]),
    snapshotKey: text('snapshot_key').notNull().default(''),
    ariaKey: text('aria_key').notNull().default(''),
    domKey: text('dom_key').notNull().default(''),
    screenshotKey: text('screenshot_key').notNull().default(''),
    provider: text('provider').notNull().default(''),
    model: text('model').notNull().default(''),
    promptVersion: text('prompt_version').notNull().default(''),
    durationMs: integer('duration_ms').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ui_heal_events_project_id_idx').on(table.projectId),
    index('ui_heal_events_case_id_idx').on(table.caseId),
    index('ui_heal_events_run_id_idx').on(table.runId),
    index('ui_heal_events_case_created_idx').on(table.caseId, table.createdAt),
  ],
);

export const uiHealProposals = pgTable(
  'ui_heal_proposals',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    caseId: uuid('case_id').references(() => testCases.id, { onDelete: 'set null' }),
    caseVersion: integer('case_version').notNull().default(1),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    resultId: uuid('result_id'),
    healEventId: uuid('heal_event_id').references(() => uiHealEvents.id, { onDelete: 'set null' }),
    kind: text('kind').notNull().default('locator'),
    status: text('status').notNull().default('pending'),
    stepIndex: integer('step_index').notNull().default(0),
    stepAction: text('step_action').notNull().default(''),
    title: text('title').notNull(),
    rationale: text('rationale').notNull().default(''),
    confidence: real('confidence').notNull().default(0),
    layer: integer('layer').notNull().default(0),
    oldLocator: jsonb('old_locator').$type<Record<string, unknown> | null>(),
    newLocator: jsonb('new_locator').$type<Record<string, unknown> | null>(),
    proposedChange: jsonb('proposed_change').$type<Record<string, unknown>>().notNull().default({}),
    snapshotKey: text('snapshot_key').notNull().default(''),
    verified: boolean('verified').notNull().default(false),
    autoApplied: boolean('auto_applied').notNull().default(false),
    provider: text('provider').notNull().default(''),
    model: text('model').notNull().default(''),
    appliedCaseId: uuid('applied_case_id').references(() => testCases.id, {
      onDelete: 'set null',
    }),
    appliedVersion: integer('applied_version'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewNote: text('review_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ui_heal_proposals_project_id_idx').on(table.projectId),
    index('ui_heal_proposals_case_id_idx').on(table.caseId),
    index('ui_heal_proposals_status_idx').on(table.status),
  ],
);

export const generationTasks = pgTable(
  'generation_tasks',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    status: text('status').notNull().default('pending'),
    progress: integer('progress').notNull().default(0),
    stage: text('stage').notNull().default(''),
    input: jsonb('input').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    checkpoint: jsonb('checkpoint').$type<Record<string, unknown>>().notNull().default({}),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    provider: text('provider'),
    model: text('model'),
    promptVersion: text('prompt_version'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    index('generation_tasks_project_id_idx').on(table.projectId),
    index('generation_tasks_project_created_idx').on(table.projectId, table.createdAt),
  ],
);

export const aiCallLogs = pgTable(
  'ai_call_logs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id'),
    taskId: uuid('task_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    purpose: text('purpose').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    status: text('status').notNull().default('success'),
    error: text('error'),
    cacheHit: boolean('cache_hit').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_call_logs_project_id_idx').on(table.projectId)],
);

export const dataSources = pgTable(
  'data_sources',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').notNull().default('postgres'),
    configEncrypted: text('config_encrypted').notNull(),
    status: text('status').notNull().default('unknown'),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('data_sources_project_name_idx').on(table.projectId, table.name),
    index('data_sources_project_id_idx').on(table.projectId),
  ],
);

export const dataResourceTemplates = pgTable(
  'data_resource_templates',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull().default('static'),
    validation: jsonb('validation').$type<Record<string, unknown>>().notNull().default({}),
    sensitive: boolean('sensitive').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('data_resource_templates_project_key_idx').on(table.projectId, table.key),
    index('data_resource_templates_project_id_idx').on(table.projectId),
  ],
);

export const dataResources = pgTable(
  'data_resources',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id').references(() => dataSources.id, { onDelete: 'set null' }),
    templateId: uuid('template_id').references(() => dataResourceTemplates.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    valueEncrypted: text('value_encrypted'),
    validation: jsonb('validation').$type<Record<string, unknown>>().notNull().default({}),
    sensitive: boolean('sensitive').notNull().default(false),
    cacheTtlSeconds: integer('cache_ttl_seconds').notNull().default(0),
    enabled: boolean('enabled').notNull().default(true),
    lastStatus: text('last_status').notNull().default('unknown'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('data_resources_environment_name_idx').on(table.environmentId, table.name),
    index('data_resources_project_id_idx').on(table.projectId),
    index('data_resources_environment_id_idx').on(table.environmentId),
    index('data_resources_source_id_idx').on(table.sourceId),
  ],
);

export const dataFixtures = pgTable(
  'data_fixtures',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull().default('api'),
    source: text('source').notNull().default('human'),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    provides: jsonb('provides').$type<string[]>().notNull().default([]),
    confidence: real('confidence').notNull().default(0),
    rationale: text('rationale').notNull().default(''),
    validationReport: jsonb('validation_report')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('data_fixtures_project_id_idx').on(table.projectId),
    index('data_fixtures_project_status_idx').on(table.projectId, table.status),
  ],
);

export const dataFixtureVersions = pgTable(
  'data_fixture_versions',
  {
    id: uuid('id').primaryKey(),
    fixtureId: uuid('fixture_id')
      .notNull()
      .references(() => dataFixtures.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull().default({}),
    changeSummary: text('change_summary').notNull().default(''),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('data_fixture_versions_fixture_version_idx').on(table.fixtureId, table.version),
    index('data_fixture_versions_fixture_id_idx').on(table.fixtureId),
  ],
);

export const fixtureRuns = pgTable(
  'fixture_runs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'cascade' }),
    // No FK on result_id: fixture evidence is persisted before the result row within a case execution.
    resultId: uuid('result_id'),
    fixtureId: uuid('fixture_id').references(() => dataFixtures.id, { onDelete: 'set null' }),
    fixtureSnapshot: jsonb('fixture_snapshot')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    scope: text('scope').notNull().default('run'),
    phase: text('phase').notNull(),
    status: text('status').notNull(),
    steps: jsonb('steps').$type<unknown[]>().notNull().default([]),
    durationMs: integer('duration_ms').notNull().default(0),
    error: text('error'),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('fixture_runs_run_id_idx').on(table.runId),
    index('fixture_runs_project_executed_idx').on(table.projectId, table.executedAt),
    index('fixture_runs_fixture_id_idx').on(table.fixtureId),
  ],
);

export const dataSeedScripts = pgTable(
  'data_seed_scripts',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('data_seed_scripts_project_id_idx').on(table.projectId),
    index('data_seed_scripts_project_status_idx').on(table.projectId, table.status),
  ],
);

export const seedRuns = pgTable(
  'seed_runs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    seedScriptId: uuid('seed_script_id').references(() => dataSeedScripts.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    status: text('status').notNull(),
    affectedRows: integer('affected_rows').notNull().default(0),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    executedBy: uuid('executed_by').references(() => users.id, { onDelete: 'set null' }),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('seed_runs_project_script_idx').on(table.projectId, table.seedScriptId),
    index('seed_runs_run_id_idx').on(table.runId),
  ],
);

export const dataCleanupJobs = pgTable(
  'data_cleanup_jobs',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    fixtureId: uuid('fixture_id').references(() => dataFixtures.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error').notNull().default(''),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('data_cleanup_jobs_status_scheduled_idx').on(table.status, table.scheduledAt),
    index('data_cleanup_jobs_project_id_idx').on(table.projectId),
  ],
);

export const dependencyDoubles = pgTable(
  'dependency_doubles',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    template: text('template').notNull().default('http_stub'),
    description: text('description').notNull().default(''),
    hosts: jsonb('hosts').$type<string[]>().notNull().default([]),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('dependency_doubles_project_slug_idx').on(table.projectId, table.slug),
    index('dependency_doubles_project_id_idx').on(table.projectId),
  ],
);

export const doubleInvocations = pgTable(
  'double_invocations',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    doubleId: uuid('double_id').references(() => dependencyDoubles.id, { onDelete: 'set null' }),
    doubleSlug: text('double_slug').notNull().default(''),
    environmentId: uuid('environment_id').references(() => environments.id, {
      onDelete: 'set null',
    }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    /** stub | recorded | egress_blocked */
    kind: text('kind').notNull().default('stub'),
    host: text('host').notNull().default(''),
    method: text('method').notNull().default(''),
    path: text('path').notNull().default(''),
    scenario: text('scenario').notNull().default(''),
    fault: text('fault').notNull().default(''),
    statusCode: integer('status_code'),
    durationMs: integer('duration_ms').notNull().default(0),
    request: jsonb('request').$type<Record<string, unknown>>().notNull().default({}),
    response: jsonb('response').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('double_invocations_project_created_idx').on(table.projectId, table.createdAt),
    index('double_invocations_double_created_idx').on(table.doubleId, table.createdAt),
    index('double_invocations_run_idx').on(table.runId),
  ],
);

export const doubleDriftEvents = pgTable(
  'double_drift_events',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    doubleId: uuid('double_id')
      .notNull()
      .references(() => dependencyDoubles.id, { onDelete: 'cascade' }),
    method: text('method').notNull().default(''),
    path: text('path').notNull().default(''),
    expected: text('expected').notNull().default(''),
    actual: text('actual').notNull().default(''),
    sample: jsonb('sample').$type<Record<string, unknown>>().notNull().default({}),
    resolved: boolean('resolved').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('double_drift_events_project_created_idx').on(table.projectId, table.createdAt),
    index('double_drift_events_double_idx').on(table.doubleId),
  ],
);

export const environmentSessions = pgTable(
  'environment_sessions',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => testRuns.id, { onDelete: 'set null' }),
    /** starting | running | failed | stopped */
    status: text('status').notNull().default('starting'),
    isolation: text('isolation').notNull().default('ephemeral'),
    trigger: text('trigger').notNull().default('run'),
    network: text('network').notNull().default(''),
    containers: jsonb('containers').$type<Array<Record<string, unknown>>>().notNull().default([]),
    endpoints: jsonb('endpoints').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error').notNull().default(''),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('environment_sessions_project_created_idx').on(table.projectId, table.createdAt),
    index('environment_sessions_env_idx').on(table.environmentId),
    index('environment_sessions_status_idx').on(table.status),
  ],
);

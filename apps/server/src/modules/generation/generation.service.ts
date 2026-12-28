import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  type ApiCaseTargetCell,
  buildApiCasesMessages,
  buildBusinessFlowsMessages,
  buildCaseDataRequirementsBackfillMessages,
  buildDataFixturesMessages,
  buildEndpointSchemasMessages,
  buildManagedEnvironmentMessages,
  buildSystemContext,
  buildTestDataSetsMessages,
  buildTestPlanMessages,
  buildTestPlanRevisionMessages,
  buildTestSuitesMessages,
  generateFixtureApiCases,
  generateFixtureDataFixtures,
  generateFixtureManagedEnvironment,
  generateFixtureTestPlan,
  type ManagedEnvironmentDraft,
  type OutputLocale,
  PROMPT_VERSIONS,
  reviseFixtureTestPlan,
  type SystemModelLike,
  type TestPlanDraft,
} from '@testmind/ai';
import {
  type ApiAssertion,
  assertionStrength,
  caseSignature,
  computeCoverage,
  type DataRequirement,
  dedupeGeneratedCases,
  type GeneratedApiCase,
  isValidVariableName,
  type NormalizedEndpoint,
  normalizeBlueprint,
  normalizeCaseVariables,
  normalizeDataRequirements,
  normalizeFixtureConfig,
  repairGeneratedCase,
  validateApiCase,
} from '@testmind/core';
import {
  defaultPlanPassCriteria,
  normalizeLocale,
  type SupportedLocale,
  uuidv7,
} from '@testmind/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { stringify as stringifyYaml } from 'yaml';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  dataFixtures,
  dataResources,
  dependencyDoubles,
  environments,
  generationTasks,
  projects,
  testCases,
  testCaseVersions,
  testDataSets,
  testPlanCases,
  testPlans,
  testResults,
  testRuns,
  testSuites,
} from '../../db/schema';
import { logger } from '../../logger';
import { AiService, type ProjectGateway } from '../ai/ai.service';
import { findUncoveredPlanEndpoints, resolvePlanCoverageTarget } from '../runs/plan-criteria';
import {
  buildFlowsFromEndpoints,
  isEnvironmentConfigFile,
  type RepoFile,
} from '../system-model/git-parser';
import {
  type SystemModelDetail,
  SystemModelService,
  toSystemModelLike,
} from '../system-model/system-model.service';
import { DataFixturesService } from '../test-data/data-fixtures.service';
import { DataReadinessService } from '../test-data/data-readiness.service';
import {
  buildPlanCoverage,
  buildTargetCells,
  type CoverageEndpoint,
  type CoverageLinkedCase,
  type CoveragePlanResult,
  type CoverageTargetCell,
  coverageCellKey,
} from './case-coverage';
import {
  buildCaseSnapshot,
  diffSnapshots,
  type SnapshotDiffEntry,
  summarizeChanges,
} from './case-versions';
import { buildProjectEndpointCoverage } from './endpoint-coverage';
import {
  autoRetryDelayMs,
  hasResumableCheckpoint,
  isNonRetryableGenerationError,
  MAX_GENERATION_ATTEMPTS,
  normalizeGenerationCheckpoint,
  wrapGatewayWithAiCache,
} from './generation-checkpoint';
import { resumeInterruptedGenerationTasks } from './interrupted-tasks';
import { filterEndpointsByPlanScope } from './plan-scope';
import { normalizePlanDraft, sanitizePlanFinalText } from './plan-text';
import { runCasesInSandbox } from './sandbox-runner';
import { generationTaskPublicColumns } from './task-columns';

type TaskRow = typeof generationTasks.$inferSelect;
type CaseRow = typeof testCases.$inferSelect;
type CaseView = CaseRow & { planIds: string[]; planId: string | null };

export type GenerationTaskType =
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

const SUPPORTED_TASK_TYPES: GenerationTaskType[] = [
  'test_plan',
  'api_cases',
  'test_suites',
  'test_data_sets',
  'business_flows',
  'endpoint_schemas',
  'data_fixtures',
  'data_binding_suggestions',
  'case_data_requirements_backfill',
  'managed_environment',
];

function normalizePrompt(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 2000) : '';
}

export interface CaseUpdateInput {
  name?: string;
  description?: string;
  method?: string;
  path?: string;
  request?: Record<string, unknown>;
  assertions?: Array<Record<string, unknown>>;
  variables?: unknown[];
  dataRequirements?: unknown[];
  fixtureIds?: string[];
  scenario?: string;
  confidence?: number;
  tags?: string[];
  scripts?: { pre?: string; post?: string };
  extractions?: Array<Record<string, unknown>>;
  changeSummary?: string;
  planId?: string | null;
  planIds?: string[] | null;
}

export interface CaseFilters {
  status?: string;
  planId?: string;
  scenario?: string;
  q?: string;
  tag?: string;
  source?: string;
  method?: string;
  type?: string;
}

const CHUNK_SIZE = 8;

const SCHEMA_PARAM_LOCATIONS = new Set(['path', 'query', 'header', 'cookie']);

function isJsonSchemaObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return ['type', 'properties', '$ref', 'items', 'enum', 'oneOf', 'anyOf', 'allOf'].some(
    (key) => key in record,
  );
}

function normalizeAiSchema(value: unknown): Record<string, unknown> | undefined {
  if (!isJsonSchemaObject(value)) return undefined;
  try {
    if (JSON.stringify(value).length > 60_000) return undefined;
  } catch {
    return undefined;
  }
  return value;
}

function normalizeAiParameters(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const result: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    const location = typeof record.in === 'string' ? record.in : 'query';
    if (!name || !SCHEMA_PARAM_LOCATIONS.has(location)) continue;
    const key = `${location}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const schema = isJsonSchemaObject(record.schema) ? record.schema : { type: 'string' };
    result.push({
      name,
      in: location,
      ...(typeof record.required === 'boolean' ? { required: record.required } : {}),
      schema,
    });
    if (result.length >= 100) break;
  }
  return result;
}

function endpointNeedsSchemaCompletion(endpoint: {
  method: string;
  parameters: unknown[];
  requestSchema: unknown;
  responseSchema: unknown;
  analysis?: unknown;
}): boolean {
  const method = endpoint.method.toUpperCase();
  const analysis =
    endpoint.analysis && typeof endpoint.analysis === 'object'
      ? (endpoint.analysis as Record<string, unknown>)
      : {};
  const requestKind =
    typeof analysis.requestBodyKind === 'string' ? analysis.requestBodyKind : undefined;
  const responseKind =
    typeof analysis.responseBodyKind === 'string' ? analysis.responseBodyKind : undefined;
  const hasUnresolvedGap = Array.isArray(analysis.gaps) && analysis.gaps.length > 0;
  const requestNeeds = requestKind
    ? requestKind === 'unknown'
    : ['POST', 'PUT', 'PATCH'].includes(method) && !endpoint.requestSchema;
  const responseNeeds = responseKind ? responseKind === 'unknown' : !endpoint.responseSchema;
  if (requestNeeds || responseNeeds || hasUnresolvedGap) return true;
  if (requestKind || responseKind) return false;
  // Legacy models without semantic kinds fall back to schema presence checks.
  if (!Array.isArray(endpoint.parameters) || endpoint.parameters.length === 0) return true;
  return false;
}

function normalizeRawCase(raw: unknown, index: number): GeneratedApiCase {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const request = (
    record.request && typeof record.request === 'object' ? record.request : {}
  ) as Record<string, unknown>;
  const dataRequirements = normalizeDataRequirements(record.dataRequirements);
  const rawVariables = Array.isArray(record.variables)
    ? normalizeCaseVariables(record.variables)
    : [];
  const requiredVariables = new Set(
    dataRequirements.filter((item) => item.required !== false).map((item) => item.variable),
  );
  const variables = rawVariables.map((variable) => ({
    ...variable,
    // Data-dependent variables must not carry a fake example value, otherwise preflight
    // would treat them as resolved literals and hide missing real data.
    ...(requiredVariables.has(variable.name) ? { example: '' } : {}),
  }));
  return {
    ...(typeof record.cellKey === 'string' && record.cellKey.trim()
      ? { cellKey: record.cellKey.trim() }
      : {}),
    method: String(record.method ?? '').toUpperCase(),
    path: String(record.path ?? ''),
    scenario: String(record.scenario ?? 'positive'),
    title: String(record.title ?? record.name ?? `case-${index + 1}`),
    description: typeof record.description === 'string' ? record.description : undefined,
    request: {
      pathParams: (request.pathParams as Record<string, string> | undefined) ?? {},
      query: (request.query as Record<string, string> | undefined) ?? {},
      headers: (request.headers as Record<string, string> | undefined) ?? {},
      body: request.body,
      auth: request.auth === undefined ? true : Boolean(request.auth),
    },
    assertions: Array.isArray(record.assertions) ? (record.assertions as ApiAssertion[]) : [],
    variables,
    dataRequirements,
    confidence: typeof record.confidence === 'number' ? record.confidence : 0.75,
    rationale: typeof record.rationale === 'string' ? record.rationale : undefined,
  };
}

interface SuiteDraft {
  name: string;
  description: string;
  type: 'smoke' | 'regression' | 'custom';
  caseIds: string[];
}

interface DataSetDraft {
  name: string;
  description: string;
  rows: Array<Record<string, unknown>>;
}

interface FlowDraft {
  name: string;
  description: string;
  riskLevel: 'high' | 'medium' | 'low';
  endpointRefs: string[];
}

function normalizeFlowRisk(value: unknown): FlowDraft['riskLevel'] {
  return value === 'high' || value === 'medium' || value === 'low' ? value : 'medium';
}

function normalizeEndpointRef(value: string): string {
  const match = /^\s*([A-Za-z]+)\s+(.+?)\s*$/.exec(value);
  if (!match) return value.trim();
  const path = match[2].trim().replace(/\/+$/, '') || '/';
  return `${match[1].toUpperCase()} ${path}`;
}

function normalizeSuiteType(value: unknown): SuiteDraft['type'] {
  return value === 'smoke' || value === 'regression' ? value : 'custom';
}

function buildFixtureSuiteDrafts(cases: CaseRow[], locale: OutputLocale = 'zh-CN'): SuiteDraft[] {
  const zh = locale !== 'en-US';
  const smokeCases = cases
    .filter(
      (item) =>
        ['smoke', 'login', 'critical_path', 'positive'].includes(item.scenario) ||
        (item.tags ?? []).some((tag) => /smoke|冒烟/i.test(tag)),
    )
    .slice(0, 30);
  const drafts: SuiteDraft[] = [];
  if (smokeCases.length > 0) {
    drafts.push({
      name: zh ? '核心冒烟套件' : 'Core Smoke Suite',
      description: zh
        ? '覆盖登录、关键路径与正向核心场景，用于快速验证主链路'
        : 'Covers login, critical paths and core positive scenarios for quick verification of the main flow',
      type: 'smoke',
      caseIds: smokeCases.map((item) => item.id),
    });
  }
  const regression = cases.slice(0, 100);
  if (regression.length > 0) {
    const sameAsSmoke =
      drafts.length === 1 &&
      regression.length === smokeCases.length &&
      regression.every((item, index) => item.id === smokeCases[index]?.id);
    if (!sameAsSmoke) {
      drafts.push({
        name: zh ? '全量回归套件' : 'Full Regression Suite',
        description: zh
          ? '覆盖当前全部可用用例，用于迭代回归验证'
          : 'Covers all currently available cases for iterative regression verification',
        type: 'regression',
        caseIds: regression.map((item) => item.id),
      });
    }
  }
  if (drafts.length === 0) {
    drafts.push({
      name: zh ? '自定义套件' : 'Custom Suite',
      description: zh ? '基于现有用例整理' : 'Organized from existing test cases',
      type: 'custom',
      caseIds: cases.slice(0, 30).map((item) => item.id),
    });
  }
  return drafts;
}

function collectDataFieldHints(
  modelDetail: SystemModelDetail | null,
  cases: CaseRow[],
): Array<[string, string]> {
  const hints = new Map<string, string>();
  const add = (name: string, example?: unknown) => {
    const key = name.trim();
    if (!key || hints.has(key)) return;
    const text =
      typeof example === 'string' || typeof example === 'number' || typeof example === 'boolean'
        ? String(example)
        : '';
    hints.set(key, text || 'sample');
  };
  for (const endpoint of modelDetail?.endpoints ?? []) {
    for (const match of endpoint.path.matchAll(/\{([^}]+)\}/g)) {
      add(match[1], '1');
    }
  }
  for (const row of cases) {
    const request = (row.request ?? {}) as Record<string, unknown>;
    for (const groupKey of ['pathParams', 'query']) {
      const group = request[groupKey];
      if (group && typeof group === 'object' && !Array.isArray(group)) {
        for (const [name, value] of Object.entries(group as Record<string, unknown>)) {
          add(name, value);
        }
      }
    }
    for (const variable of Array.isArray(row.variables) ? row.variables : []) {
      if (variable && typeof variable === 'object') {
        const record = variable as Record<string, unknown>;
        add(String(record.name ?? ''), record.example ?? record.default ?? record.value);
      }
    }
  }
  return [...hints.entries()].slice(0, 20);
}

function buildFixtureDataSets(
  modelDetail: SystemModelDetail | null,
  cases: CaseRow[],
  locale: OutputLocale = 'zh-CN',
): DataSetDraft[] {
  const zh = locale !== 'en-US';
  const title = modelDetail?.title ?? (zh ? '接口' : 'API');
  const hints = collectDataFieldHints(modelDetail, cases);
  if (hints.length === 0) {
    return [
      {
        name: zh ? `${title} 示例测试数据` : `${title} Sample Test Data`,
        description: zh
          ? '通用示例数据，可按需修改字段'
          : 'Generic sample data; adjust fields as needed',
        rows: [{ sample: 'demo' }, { sample: 'boundary' }],
      },
    ];
  }
  const primary: Record<string, unknown> = {};
  const alternative: Record<string, unknown> = {};
  for (const [name, example] of hints) {
    primary[name] = example;
    alternative[name] = /^\d+$/.test(example) ? String(Number(example) + 1) : `${example}-2`;
  }
  return [
    {
      name: zh ? `${title} 标准测试数据` : `${title} Standard Test Data`,
      description: zh
        ? `覆盖 ${hints.map(([name]) => name).join('、')} 等字段的常规与备选取值`
        : `Primary and alternative values for fields such as ${hints.map(([name]) => name).join(', ')}`,
      rows: [primary, alternative],
    },
  ];
}

function selectManagedEnvironmentSourceFiles(
  files: RepoFile[],
  maxFiles = 16,
  maxChars = 80_000,
): Array<{ path: string; content: string }> {
  const ranked = [...files].sort((a, b) => {
    const aScore = isEnvironmentConfigFile(a.path) ? 0 : 1;
    const bScore = isEnvironmentConfigFile(b.path) ? 0 : 1;
    return aScore - bScore;
  });
  const selected: Array<{ path: string; content: string }> = [];
  let total = 0;
  for (const file of ranked) {
    if (selected.length >= maxFiles || total >= maxChars) break;
    const remaining = maxChars - total;
    const content =
      file.content.length > remaining ? file.content.slice(0, remaining) : file.content;
    if (!content) continue;
    selected.push({ path: file.path, content });
    total += content.length;
  }
  return selected;
}

function uniqueEnvironmentName(base: string, existing: Set<string>): string {
  const root = (base.trim() || '托管环境').slice(0, 80);
  if (!existing.has(root)) return root;
  for (let index = 2; ; index += 1) {
    const suffix = ` (${index})`;
    const candidate = `${root.slice(0, Math.max(1, 80 - suffix.length))}${suffix}`;
    if (!existing.has(candidate)) return candidate;
  }
}

function normalizeEnvironmentVariables(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 50) break;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      result[key] = String(value).slice(0, 4000);
      count += 1;
    }
  }
  return result;
}

@Injectable()
export class GenerationService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly systemModel: SystemModelService,
    private readonly ai: AiService,
    private readonly dataFixtures: DataFixturesService,
    private readonly dataReadiness: DataReadinessService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Standalone perf worker reuses AppModule but never executes generation tasks; skip there.
    if (process.env.PERF_WORKER_ONLY === 'true') return;
    const recovered = await resumeInterruptedGenerationTasks(this.db.db);
    for (const taskId of recovered.resumedIds) {
      setImmediate(() => {
        void this.runTask(taskId).catch((error) => {
          logger.error({ err: error, taskId }, 'resumed generation task crashed');
        });
      });
    }
  }

  /** 为任务网关挂上持久化 AI 响应缓存，重试/恢复时复用已完成调用的结果，避免重复消耗 token。 */
  private async createTaskGateway(task: TaskRow): Promise<ProjectGateway> {
    const ai = await this.ai.createGateway(task.projectId, task.id);
    if (!ai.gateway) return ai;
    const checkpoint = normalizeGenerationCheckpoint(task.checkpoint);
    const wrappedGateway = wrapGatewayWithAiCache(ai.gateway, checkpoint, async (next) => {
      try {
        await this.db.db
          .update(generationTasks)
          .set({ checkpoint: next as unknown as Record<string, unknown>, updatedAt: new Date() })
          .where(eq(generationTasks.id, task.id));
      } catch (error) {
        logger.warn({ err: error, taskId: task.id }, 'failed to persist generation checkpoint');
      }
    });
    return { ...ai, gateway: wrappedGateway };
  }

  // ---------- Generation tasks ----------

  async createTask(
    projectId: string,
    userId: string,
    input: {
      type: GenerationTaskType;
      planId?: string;
      modelId?: string;
      environmentId?: string;
      caseIds?: string[];
      fixtureIds?: string[];
      requirement?: Record<string, unknown>;
      prompt?: string;
      locale?: SupportedLocale;
      mode?: 'full' | 'fill_gaps';
      cellKeys?: string[];
      endpointRefs?: string[];
    },
  ) {
    if (!SUPPORTED_TASK_TYPES.includes(input.type)) {
      throw new AppError('VALIDATION_ERROR', 'Unsupported task type', 400);
    }
    if (input.planId) {
      await this.getPlan(projectId, input.planId);
    }
    const prompt = normalizePrompt(input.prompt);
    const locale = normalizeLocale(input.locale);
    const [task] = await this.db.db
      .insert(generationTasks)
      .values({
        id: uuidv7(),
        projectId,
        type: input.type,
        status: 'pending',
        progress: 0,
        stage: 'queued',
        input: {
          ...(input.planId ? { planId: input.planId } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.environmentId ? { environmentId: input.environmentId } : {}),
          ...(input.caseIds && input.caseIds.length > 0 ? { caseIds: input.caseIds } : {}),
          ...(input.fixtureIds && input.fixtureIds.length > 0
            ? { fixtureIds: input.fixtureIds }
            : {}),
          ...(input.requirement ? { requirement: input.requirement } : {}),
          ...(prompt ? { prompt } : {}),
          ...(locale ? { locale } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.cellKeys && input.cellKeys.length > 0 ? { cellKeys: input.cellKeys } : {}),
          ...(input.endpointRefs && input.endpointRefs.length > 0
            ? { endpointRefs: input.endpointRefs }
            : {}),
        },
        createdBy: userId,
      })
      .returning();
    setImmediate(() => {
      void this.runTask(task.id).catch((error) => {
        logger.error({ err: error, taskId: task.id }, 'generation task crashed');
      });
    });
    return task;
  }

  async getTask(projectId: string, taskId: string) {
    const [task] = await this.db.db
      .select(generationTaskPublicColumns)
      .from(generationTasks)
      .where(and(eq(generationTasks.id, taskId), eq(generationTasks.projectId, projectId)))
      .limit(1);
    if (!task) {
      throw notFound('Generation task not found');
    }
    return task;
  }

  async listTasks(projectId: string) {
    return this.db.db
      .select(generationTaskPublicColumns)
      .from(generationTasks)
      .where(eq(generationTasks.projectId, projectId))
      .orderBy(desc(generationTasks.createdAt))
      .limit(50);
  }

  async cancelTask(projectId: string, taskId: string) {
    const task = await this.getTask(projectId, taskId);
    if (['succeeded', 'failed'].includes(task.status)) {
      throw conflict('Task has already finished');
    }
    if (task.status === 'cancelled') return task;
    const [updated] = await this.db.db
      .update(generationTasks)
      .set({
        status: 'cancelled',
        stage: 'cancelled',
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(generationTasks.id, taskId),
          inArray(generationTasks.status, ['pending', 'running']),
        ),
      )
      .returning();
    return updated ?? (await this.getTask(projectId, taskId));
  }

  async retryTask(projectId: string, taskId: string) {
    const [current] = await this.db.db
      .select({
        id: generationTasks.id,
        progress: generationTasks.progress,
        checkpoint: generationTasks.checkpoint,
      })
      .from(generationTasks)
      .where(and(eq(generationTasks.id, taskId), eq(generationTasks.projectId, projectId)))
      .limit(1);
    if (!current) {
      throw notFound('Generation task not found');
    }
    const resumable = hasResumableCheckpoint(current.checkpoint);
    const [updated] = await this.db.db
      .update(generationTasks)
      .set({
        status: 'pending',
        progress: resumable ? current.progress : 0,
        stage: resumable ? `resuming 1/${MAX_GENERATION_ATTEMPTS}` : 'queued',
        error: null,
        result: {},
        attempts: 0,
        startedAt: null,
        finishedAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(generationTasks.id, taskId),
          eq(generationTasks.projectId, projectId),
          inArray(generationTasks.status, ['failed', 'cancelled']),
        ),
      )
      .returning({ id: generationTasks.id });
    if (!updated) {
      throw conflict('Only failed or cancelled tasks can be retried');
    }
    setImmediate(() => {
      void this.runTask(taskId).catch((error) => {
        logger.error({ err: error, taskId }, 'generation retry crashed');
      });
    });
    return this.getTask(projectId, taskId);
  }

  private async patchTask(taskId: string, patch: Partial<typeof generationTasks.$inferInsert>) {
    await this.db.db
      .update(generationTasks)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(generationTasks.id, taskId));
  }

  /** 仅当任务未被取消时写入终态，避免取消后被并发完成覆盖。 */
  private async finishTask(taskId: string, patch: Partial<typeof generationTasks.$inferInsert>) {
    const values =
      patch.status === 'succeeded'
        ? { ...patch, checkpoint: {}, error: null, updatedAt: new Date() }
        : { ...patch, updatedAt: new Date() };
    const updated = await this.db.db
      .update(generationTasks)
      .set(values)
      .where(and(eq(generationTasks.id, taskId), ne(generationTasks.status, 'cancelled')))
      .returning({ id: generationTasks.id });
    return updated.length > 0;
  }

  private async scheduleAutoRetry(taskId: string, nextAttempt: number, lastError: string) {
    const delayMs = autoRetryDelayMs(nextAttempt);
    const updated = await this.db.db
      .update(generationTasks)
      .set({
        status: 'pending',
        stage: `retrying ${nextAttempt}/${MAX_GENERATION_ATTEMPTS}`,
        error: lastError,
        finishedAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(generationTasks.id, taskId), eq(generationTasks.status, 'running')))
      .returning({ id: generationTasks.id });
    if (updated.length === 0) return;
    logger.warn(
      { taskId, nextAttempt, delayMs, error: lastError },
      'scheduling automatic retry for generation task',
    );
    const timer = setTimeout(() => {
      void this.runTask(taskId).catch((error) => {
        logger.error({ err: error, taskId }, 'generation auto retry crashed');
      });
    }, delayMs);
    timer.unref?.();
  }

  private async isCancelled(taskId: string): Promise<boolean> {
    const [row] = await this.db.db
      .select({ status: generationTasks.status })
      .from(generationTasks)
      .where(eq(generationTasks.id, taskId))
      .limit(1);
    return !row || row.status === 'cancelled';
  }

  /**
   * Resolves the output language for a generation task.
   * Priority: per-task override > project content language > instance default language.
   */
  private async getProjectContentLocale(projectId: string): Promise<SupportedLocale> {
    const [project] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return normalizeLocale(project?.contentLocale) ?? loadConfig().defaultLocale;
  }

  private async resolveTaskLocale(task: TaskRow): Promise<SupportedLocale> {
    return normalizeLocale(task.input?.locale) ?? this.getProjectContentLocale(task.projectId);
  }

  private async runTask(taskId: string): Promise<void> {
    const [task] = await this.db.db
      .select()
      .from(generationTasks)
      .where(eq(generationTasks.id, taskId))
      .limit(1);
    if (task?.status !== 'pending') return;

    const nextAttempt = Math.max(0, Number(task.attempts ?? 0)) + 1;
    const resuming = hasResumableCheckpoint(task.checkpoint);
    await this.patchTask(taskId, {
      status: 'running',
      stage: resuming ? task.stage || 'loading_system_model' : 'loading_system_model',
      progress: resuming ? Math.max(task.progress, 5) : 5,
      attempts: nextAttempt,
      error: null,
      startedAt: task.startedAt ?? new Date(),
    });

    try {
      const modelDetail = await this.systemModel.getLatest(task.projectId);
      const requiresModel =
        task.type === 'test_plan' ||
        task.type === 'api_cases' ||
        task.type === 'business_flows' ||
        task.type === 'endpoint_schemas' ||
        task.type === 'data_fixtures';
      if (requiresModel && !modelDetail) {
        throw new Error(
          'No system model found. Scan a Git repository, import an OpenAPI document or add endpoints manually first.',
        );
      }
      if (await this.isCancelled(taskId)) return;

      if (task.type === 'test_plan' && modelDetail) {
        await this.runTestPlanTask(task, modelDetail);
      } else if (task.type === 'api_cases' && modelDetail) {
        await this.runApiCasesTask(task, modelDetail);
      } else if (task.type === 'test_suites') {
        await this.runTestSuitesTask(task, modelDetail);
      } else if (task.type === 'test_data_sets') {
        await this.runTestDataSetsTask(task, modelDetail);
      } else if (task.type === 'business_flows' && modelDetail) {
        await this.runBusinessFlowsTask(task, modelDetail);
      } else if (task.type === 'endpoint_schemas' && modelDetail) {
        await this.runEndpointSchemasTask(task, modelDetail);
      } else if (task.type === 'data_fixtures' && modelDetail) {
        await this.runDataFixturesTask(task, modelDetail);
      } else if (task.type === 'data_binding_suggestions') {
        await this.runDataBindingSuggestionsTask(task);
      } else if (task.type === 'case_data_requirements_backfill') {
        await this.runCaseDataRequirementsBackfillTask(task);
      } else if (task.type === 'managed_environment') {
        await this.runManagedEnvironmentTask(task, modelDetail);
      } else {
        throw new Error(`Unsupported task type: ${task.type}`);
      }
    } catch (error) {
      logger.warn({ err: error, taskId, attempt: nextAttempt }, 'generation task failed');
      if (await this.isCancelled(taskId)) return;
      const message = error instanceof Error ? error.message : String(error);
      const nonRetryable = isNonRetryableGenerationError(error);
      if (!nonRetryable && nextAttempt < MAX_GENERATION_ATTEMPTS) {
        await this.scheduleAutoRetry(taskId, nextAttempt + 1, message);
        return;
      }
      const exhausted = !nonRetryable && nextAttempt >= MAX_GENERATION_ATTEMPTS;
      await this.finishTask(taskId, {
        status: 'failed',
        stage: 'failed',
        error: exhausted
          ? `${message}（已自动重试 ${MAX_GENERATION_ATTEMPTS - 1} 次仍失败，可手动重试）`
          : message,
        finishedAt: new Date(),
        ...(nonRetryable ? { checkpoint: {} } : {}),
      });
    }
  }

  private async buildCaseDataContext(projectId: string, environmentId?: string) {
    const conditions = [eq(environments.projectId, projectId)];
    if (environmentId) conditions.push(eq(environments.id, environmentId));
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(...conditions))
      .orderBy(asc(environments.createdAt))
      .limit(1);
    if (!environment) return undefined;
    const [resources, fixtures] = await Promise.all([
      this.db.db
        .select({
          name: dataResources.name,
          description: dataResources.description,
          type: dataResources.type,
          sensitive: dataResources.sensitive,
        })
        .from(dataResources)
        .where(
          and(
            eq(dataResources.projectId, projectId),
            eq(dataResources.environmentId, environment.id),
            eq(dataResources.enabled, true),
          ),
        )
        .orderBy(asc(dataResources.name))
        .limit(100),
      this.db.db
        .select({ id: dataFixtures.id, name: dataFixtures.name, provides: dataFixtures.provides })
        .from(dataFixtures)
        .where(and(eq(dataFixtures.projectId, projectId), eq(dataFixtures.status, 'approved')))
        .limit(50),
    ]);
    return {
      envVariables: Object.keys(environment.variables ?? {}).slice(0, 100),
      resources: resources.map((item) => ({
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        type: item.type,
        ...(item.sensitive ? { sensitive: true } : {}),
      })),
      fixtures: fixtures.map((item) => ({
        id: item.id,
        name: item.name,
        provides: item.provides ?? [],
      })),
    };
  }

  private async runDataFixturesTask(task: TaskRow, modelDetail: SystemModelDetail) {
    const locale = await this.resolveTaskLocale(task);
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_data_requirements', progress: 15 });
    const caseIds = Array.isArray(task.input.caseIds)
      ? task.input.caseIds.filter((item): item is string => typeof item === 'string')
      : [];
    const caseRows =
      caseIds.length > 0
        ? await this.db.db
            .select()
            .from(testCases)
            .where(and(eq(testCases.projectId, task.projectId), inArray(testCases.id, caseIds)))
            .limit(50)
        : await this.db.db
            .select()
            .from(testCases)
            .where(
              and(
                eq(testCases.projectId, task.projectId),
                ne(testCases.status, 'archived'),
                ne(testCases.status, 'rejected'),
              ),
            )
            .orderBy(desc(testCases.updatedAt))
            .limit(20);
    if (caseRows.length === 0) {
      throw new Error('没有可用于生成前置造数夹具的用例');
    }
    const environmentId =
      typeof task.input.environmentId === 'string' ? task.input.environmentId : undefined;
    const envConditions = [eq(environments.projectId, task.projectId)];
    if (environmentId) envConditions.push(eq(environments.id, environmentId));
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(...envConditions))
      .orderBy(asc(environments.createdAt))
      .limit(1);
    const resources = environment
      ? await this.db.db
          .select({
            name: dataResources.name,
            description: dataResources.description,
            type: dataResources.type,
            sensitive: dataResources.sensitive,
          })
          .from(dataResources)
          .where(
            and(
              eq(dataResources.projectId, task.projectId),
              eq(dataResources.environmentId, environment.id),
            ),
          )
          .limit(50)
      : [];
    const existingFixtures = await this.db.db
      .select({
        id: dataFixtures.id,
        name: dataFixtures.name,
        status: dataFixtures.status,
        provides: dataFixtures.provides,
      })
      .from(dataFixtures)
      .where(eq(dataFixtures.projectId, task.projectId))
      .limit(50);

    const requirements: Array<DataRequirement & { caseId?: string }> = [];
    if (task.input.requirement && typeof task.input.requirement === 'object') {
      const normalized = normalizeDataRequirements([task.input.requirement]);
      for (const requirement of normalized) {
        requirements.push({
          ...requirement,
          ...(caseIds[0] ? { caseId: caseIds[0] } : {}),
        });
      }
    }
    if (requirements.length === 0) {
      for (const row of caseRows) {
        for (const requirement of normalizeDataRequirements(row.dataRequirements)) {
          requirements.push({ ...requirement, caseId: row.id });
        }
      }
    }
    if (requirements.length === 0) {
      for (const row of caseRows.slice(0, 5)) {
        for (const variable of normalizeCaseVariables(row.variables)) {
          if (variable.name.startsWith('__') || /idempotency/i.test(variable.name)) continue;
          requirements.push({
            variable: variable.name,
            description: variable.source ?? '',
            kind: 'entity',
            required: true,
            caseId: row.id,
          });
        }
      }
    }
    if (requirements.length === 0) {
      throw new Error('所选用例没有可识别的数据需求，请先在用例中声明数据需求或绑定数据来源');
    }

    const endpoints = modelDetail.endpoints.slice(0, 80).map((endpoint) => ({
      method: endpoint.method.toUpperCase(),
      path: endpoint.path,
      summary: endpoint.summary ?? null,
      requestSchema: endpoint.requestSchema,
      responseSchema: endpoint.responseSchema,
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
    }));
    const ai = await this.createTaskGateway(task);
    await this.patchTask(task.id, { stage: 'generating_data_fixtures', progress: 40 });
    let rawFixtures: unknown[] = [];
    let unresolved: Array<Record<string, unknown>> = [];
    let promptVersion = 'fixture-v1';
    if (ai.isFixture || !ai.gateway) {
      const primary = requirements[0];
      const fallback = generateFixtureDataFixtures({
        schemas: modelDetail.schemas ?? {},
        endpoints,
        requirement: primary,
        ...(primary.caseId ? { caseId: primary.caseId } : {}),
      });
      rawFixtures = fallback.fixtures;
      unresolved = fallback.unresolved;
    } else {
      const messages = buildDataFixturesMessages({
        requirement: requirements[0] as unknown as Record<string, unknown>,
        cases: caseRows.slice(0, 10).map((row) => ({
          id: row.id,
          name: row.name,
          method: row.method,
          path: row.path,
          scenario: row.scenario,
          request: row.request,
          variables: normalizeCaseVariables(row.variables),
          dataRequirements: normalizeDataRequirements(row.dataRequirements),
        })),
        endpoints: endpoints.slice(0, 50),
        resources: resources.map((item) => ({
          name: item.name,
          description: item.description,
          type: item.type,
          sensitive: item.sensitive,
        })),
        existingFixtures: existingFixtures.map((item) => ({
          id: item.id,
          name: item.name,
          status: item.status,
          provides: item.provides ?? [],
        })),
        environment: environment ? { name: environment.name, baseUrl: environment.baseUrl } : null,
        ...(prompt ? { prompt } : {}),
        locale,
      });
      const response = await ai.gateway.completeJson<Record<string, unknown>>({
        messages,
        purpose: 'data_fixtures',
        temperature: 0.2,
      });
      rawFixtures = Array.isArray(response.data?.fixtures) ? response.data.fixtures : [];
      unresolved = Array.isArray(response.data?.unresolved)
        ? (response.data.unresolved as Array<Record<string, unknown>>)
        : [];
      promptVersion = PROMPT_VERSIONS.dataFixtures;
    }
    if (await this.isCancelled(task.id)) return;

    await this.patchTask(task.id, { stage: 'validating_data_fixtures', progress: 70 });
    const endpointSet = new Set(
      modelDetail.endpoints.map((endpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`),
    );
    const savedIds: string[] = [];
    const savedNames: string[] = [];
    const rejected: Array<{ name: string; errors: string[] }> = [];
    let index = 0;
    for (const raw of rawFixtures.slice(0, 3)) {
      index += 1;
      const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const name =
        typeof record.name === 'string' && record.name.trim()
          ? record.name.trim().slice(0, 200)
          : `AI 前置造数 ${index}`;
      const { config, issues } = normalizeFixtureConfig({
        setupSteps: record.setupSteps,
        teardownSteps: record.teardownSteps,
        variables: record.variables,
      });
      const errors = [...issues];
      if (config.setupSteps.length === 0) errors.push('缺少 setupSteps');
      for (const step of [...config.setupSteps, ...config.teardownSteps]) {
        if (step.kind === 'db_seed') {
          errors.push('AI 生成夹具不允许包含 DB Seed 步骤');
          continue;
        }
        const key = `${step.method.toUpperCase()} ${step.path}`;
        if (!endpointSet.has(key)) {
          errors.push(`接口不存在于系统模型：${key}`);
        }
      }
      if (errors.length > 0) {
        rejected.push({ name, errors });
        continue;
      }
      const created = await this.dataFixtures.create(
        task.projectId,
        { id: task.createdBy ?? null },
        {
          name,
          description: typeof record.description === 'string' ? record.description : '',
          config,
          source: 'ai',
          confidence:
            typeof record.confidence === 'number'
              ? Math.max(0, Math.min(1, record.confidence))
              : 0.6,
          rationale: typeof record.rationale === 'string' ? record.rationale : '',
        },
      );
      savedIds.push(created.id);
      savedNames.push(created.name);
    }
    if (await this.isCancelled(task.id)) return;
    if (unresolved.length === 0 && rawFixtures.length === 0) {
      unresolved.push({
        variable: requirements[0]?.variable ?? 'data',
        reason: 'AI 未返回可用的前置造数夹具',
        suggestions: ['绑定数据资源或数据集', '手工创建数据夹具'],
      });
    }
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        generatedCount: rawFixtures.length,
        savedCount: savedIds.length,
        fixtureIds: savedIds,
        names: savedNames,
        unresolved,
        rejected,
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  private async runDataBindingSuggestionsTask(task: TaskRow) {
    await this.patchTask(task.id, { stage: 'matching_data_bindings', progress: 30 });
    const caseIds = Array.isArray(task.input.caseIds)
      ? task.input.caseIds.filter((item): item is string => typeof item === 'string')
      : [];
    const cases =
      caseIds.length > 0
        ? await this.db.db
            .select({ id: testCases.id })
            .from(testCases)
            .where(and(eq(testCases.projectId, task.projectId), inArray(testCases.id, caseIds)))
        : await this.db.db
            .select({ id: testCases.id })
            .from(testCases)
            .where(and(eq(testCases.projectId, task.projectId), ne(testCases.status, 'archived')))
            .orderBy(desc(testCases.updatedAt))
            .limit(100);
    if (cases.length === 0) {
      throw new Error('没有可分析的测试用例');
    }
    const environmentId =
      typeof task.input.environmentId === 'string' ? task.input.environmentId : undefined;
    const preflight = await this.dataReadiness.preflight(task.projectId, {
      caseIds: cases.map((item) => item.id),
      ...(environmentId ? { environmentId } : {}),
      ...(Array.isArray(task.input.fixtureIds)
        ? { fixtureIds: task.input.fixtureIds as string[] }
        : {}),
    });
    const allowedActions = new Set(['bind_env', 'bind_resource', 'bind_dataset', 'attach_fixture']);
    const suggestions: Array<Record<string, unknown>> = [];
    for (const caseView of preflight.cases) {
      for (const requirement of caseView.requirements) {
        if (
          requirement.status === 'resolved_static' ||
          requirement.status === 'resolvable_runtime'
        ) {
          continue;
        }
        for (const suggestion of requirement.suggestions) {
          if (!allowedActions.has(suggestion.action)) continue;
          suggestions.push({
            caseId: caseView.caseId,
            caseName: caseView.name,
            variable: requirement.variable,
            description: requirement.description,
            action: suggestion.action,
            label: suggestion.label,
            ...(suggestion.key ? { key: suggestion.key } : {}),
            ...(suggestion.resourceName ? { resourceName: suggestion.resourceName } : {}),
            ...(suggestion.fixtureId ? { fixtureId: suggestion.fixtureId } : {}),
            ...(suggestion.fixtureName ? { fixtureName: suggestion.fixtureName } : {}),
            ...(suggestion.datasetId ? { datasetId: suggestion.datasetId } : {}),
            ...(suggestion.datasetName ? { datasetName: suggestion.datasetName } : {}),
          });
        }
      }
    }
    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: 'deterministic',
      model: 'readiness-matcher',
      promptVersion: 'deterministic-v1',
      result: {
        suggestions,
        count: suggestions.length,
        environmentId: preflight.environmentId,
        provider: 'deterministic',
        model: 'readiness-matcher',
      },
      finishedAt: new Date(),
    });
  }

  private async runCaseDataRequirementsBackfillTask(task: TaskRow) {
    const locale = await this.resolveTaskLocale(task);
    await this.patchTask(task.id, { stage: 'analyzing_existing_cases', progress: 25 });
    const caseIds = Array.isArray(task.input.caseIds)
      ? task.input.caseIds.filter((item): item is string => typeof item === 'string')
      : [];
    const rows =
      caseIds.length > 0
        ? await this.db.db
            .select()
            .from(testCases)
            .where(and(eq(testCases.projectId, task.projectId), inArray(testCases.id, caseIds)))
            .limit(100)
        : await this.db.db
            .select()
            .from(testCases)
            .where(and(eq(testCases.projectId, task.projectId), ne(testCases.status, 'archived')))
            .orderBy(desc(testCases.updatedAt))
            .limit(80);
    if (rows.length === 0) throw new Error('没有可补全数据需求的用例');
    const ai = await this.createTaskGateway(task);
    const fallbackSuggestion = (row: CaseRow) => {
      const scenario = row.scenario;
      if (!['positive', 'boundary', 'idempotency'].includes(scenario)) {
        return {
          caseId: row.id,
          upToDate: true,
          dataRequirements: [],
          variables: [],
          rationale: '',
        };
      }
      const dataRequirements = normalizeDataRequirements(row.dataRequirements);
      const variables = normalizeCaseVariables(row.variables);
      const requirementVars = new Set(
        dataRequirements.filter((item) => item.required !== false).map((item) => item.variable),
      );
      let changed = false;
      const request = (row.request ?? {}) as Record<string, unknown>;
      const sources: Array<[Record<string, unknown> | undefined, string]> = [
        [request.pathParams as Record<string, unknown> | undefined, 'path'],
        [request.query as Record<string, unknown> | undefined, 'query'],
      ];
      for (const [source, location] of sources) {
        for (const [key, value] of Object.entries(source ?? {})) {
          if (!isValidVariableName(key)) continue;
          if (typeof value !== 'string' || !value.trim() || value.includes('{{')) continue;
          if (dataRequirements.some((item) => item.variable === key)) continue;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
          if (location === 'query' && !/(^id$|Id$|_id$|uuid)$/i.test(key)) continue;
          dataRequirements.push({
            variable: key,
            description: `${key} 对应的有效测试数据（${location} 参数）`,
            kind: 'entity',
            required: true,
          });
          requirementVars.add(key);
          changed = true;
        }
      }
      for (const requirement of dataRequirements) {
        if (requirement.required === false) continue;
        const existing = variables.find((item) => item.name === requirement.variable);
        if (!existing) {
          variables.push({
            name: requirement.variable,
            source: 'data_requirement',
            example: '',
          });
          changed = true;
        } else if (existing.example && existing.example.trim() !== '') {
          existing.example = '';
          changed = true;
        }
      }
      if (!changed) {
        return { caseId: row.id, upToDate: true, dataRequirements, variables, rationale: '' };
      }
      return {
        caseId: row.id,
        upToDate: false,
        dataRequirements,
        variables,
        rationale:
          locale === 'en-US'
            ? 'Detected literal data in data-dependent scenario and suggested variableized data requirements'
            : '检测到数据依赖场景中的写死数据，建议变量化并声明数据需求',
      };
    };
    let suggestions: Array<Record<string, unknown>> = [];
    let promptVersion = 'deterministic-v1';
    let provider = 'deterministic';
    let model = 'backfill-heuristic';
    if (!ai.isFixture && ai.gateway) {
      const messages = buildCaseDataRequirementsBackfillMessages({
        cases: rows.slice(0, 60).map((row) => ({
          caseId: row.id,
          name: row.name,
          method: row.method,
          path: row.path,
          scenario: row.scenario,
          request: row.request,
          variables: normalizeCaseVariables(row.variables),
          dataRequirements: normalizeDataRequirements(row.dataRequirements),
        })),
        locale,
      });
      try {
        const response = await ai.gateway.completeJson<{ suggestions?: unknown[] }>({
          messages,
          purpose: 'case_data_requirements_backfill',
          temperature: 0.1,
        });
        const caseIdSet = new Set(rows.map((row) => row.id));
        const parsed = Array.isArray(response.data?.suggestions) ? response.data.suggestions : [];
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const record = item as Record<string, unknown>;
          const caseId = typeof record.caseId === 'string' ? record.caseId : '';
          if (!caseIdSet.has(caseId)) continue;
          suggestions.push({
            caseId,
            upToDate: record.upToDate === true,
            dataRequirements: normalizeDataRequirements(record.dataRequirements),
            variables: normalizeCaseVariables(record.variables),
            rationale: typeof record.rationale === 'string' ? record.rationale : '',
          });
        }
        promptVersion = PROMPT_VERSIONS.caseDataRequirementsBackfill;
        provider = ai.provider;
        model = ai.model;
      } catch (error) {
        logger.warn(
          { err: error, taskId: task.id },
          'AI backfill failed, using heuristic fallback',
        );
        suggestions = [];
      }
    }
    if (suggestions.length === 0) {
      suggestions = rows.map(fallbackSuggestion);
    }
    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider,
      model,
      promptVersion,
      result: {
        suggestions,
        count: suggestions.filter((item) => item.upToDate === false).length,
        analyzedCount: rows.length,
        provider,
        model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  private async runTestPlanTask(task: TaskRow, modelDetail: SystemModelDetail) {
    const locale = await this.resolveTaskLocale(task);
    const modelLike = toSystemModelLike(modelDetail);
    const ai = await this.createTaskGateway(task);
    const existingPlan = task.input.planId
      ? await this.getPlan(task.projectId, String(task.input.planId))
      : null;
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, {
      stage: existingPlan ? 'revising_test_plan' : 'generating_test_plan',
      progress: 25,
    });

    const currentDraft: TestPlanDraft | null = existingPlan
      ? {
          name: existingPlan.name,
          scope: existingPlan.scope,
          riskLevel:
            existingPlan.riskLevel === 'high' ||
            existingPlan.riskLevel === 'medium' ||
            existingPlan.riskLevel === 'low'
              ? existingPlan.riskLevel
              : 'medium',
          strategy: existingPlan.strategy,
          passCriteria: existingPlan.passCriteria,
          summary: existingPlan.summary,
        }
      : null;

    let plan: TestPlanDraft;
    let promptVersion: string;
    if (ai.isFixture || !ai.gateway) {
      plan = sanitizePlanFinalText(
        currentDraft
          ? reviseFixtureTestPlan(currentDraft, prompt, locale)
          : generateFixtureTestPlan(modelLike, locale),
        locale,
      );
      promptVersion = 'fixture-v1';
    } else if (currentDraft) {
      const messages = buildTestPlanRevisionMessages(
        buildSystemContext(modelLike, { compact: true }),
        {
          currentPlan: currentDraft,
          ...(prompt ? { prompt } : {}),
          locale,
        },
      );
      const result = await ai.gateway.completeJson<TestPlanDraft>({
        messages,
        purpose: 'test_plan',
        temperature: 0.2,
      });
      plan = normalizePlanDraft(
        result.data,
        existingPlan?.name ?? currentDraft.name,
        locale,
        existingPlan?.passCriteria ?? currentDraft.passCriteria,
      );
      promptVersion = PROMPT_VERSIONS.testPlan;
    } else {
      const messages = buildTestPlanMessages(buildSystemContext(modelLike, { compact: true }), {
        ...(prompt ? { prompt } : {}),
        locale,
      });
      const result = await ai.gateway.completeJson<TestPlanDraft>({
        messages,
        purpose: 'test_plan',
        temperature: 0.2,
      });
      plan = normalizePlanDraft(
        result.data,
        locale === 'en-US' ? `${modelDetail.title} Test Plan` : `${modelDetail.title} 测试计划`,
        locale,
      );
      promptVersion = PROMPT_VERSIONS.testPlan;
    }

    if (await this.isCancelled(task.id)) return;
    await this.patchTask(task.id, {
      stage: existingPlan ? 'saving_test_plan_revision' : 'saving_test_plan',
      progress: 80,
    });

    let savedPlan: typeof testPlans.$inferSelect;
    if (existingPlan) {
      const [updated] = await this.db.db
        .update(testPlans)
        .set({
          modelId: modelDetail.id,
          name: plan.name,
          scope: plan.scope,
          riskLevel: plan.riskLevel,
          strategy: plan.strategy,
          passCriteria: plan.passCriteria,
          summary: plan.summary ?? '',
          updatedAt: new Date(),
        })
        .where(and(eq(testPlans.id, existingPlan.id), eq(testPlans.projectId, task.projectId)))
        .returning();
      savedPlan = updated;
    } else {
      const [created] = await this.db.db
        .insert(testPlans)
        .values({
          id: uuidv7(),
          projectId: task.projectId,
          modelId: modelDetail.id,
          name: plan.name,
          scope: plan.scope,
          riskLevel: plan.riskLevel,
          strategy: plan.strategy,
          passCriteria: plan.passCriteria,
          summary: plan.summary ?? '',
          status: 'draft',
          createdBy: task.createdBy,
        })
        .returning();
      savedPlan = created;
    }

    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        planId: savedPlan.id,
        name: savedPlan.name,
        riskLevel: savedPlan.riskLevel,
        endpointCount: modelDetail.endpoints.length,
        updated: Boolean(existingPlan),
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  private async runApiCasesTask(task: TaskRow, modelDetail: SystemModelDetail) {
    const locale = await this.resolveTaskLocale(task);
    const plan = task.input.planId
      ? await this.getPlan(task.projectId, String(task.input.planId))
      : null;
    const planScopedEndpoints = plan
      ? filterEndpointsByPlanScope(modelDetail.endpoints, plan.scope)
      : modelDetail.endpoints;
    if (plan && planScopedEndpoints.length === 0) {
      throw new Error('测试计划范围内没有可用于生成用例的接口，请检查计划的覆盖接口与排除接口配置');
    }
    const requestedEndpointRefs = Array.isArray(task.input.endpointRefs)
      ? task.input.endpointRefs.filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        )
      : [];
    const requestedEndpointRefSet = new Set(requestedEndpointRefs);
    const scopedEndpoints =
      requestedEndpointRefSet.size > 0
        ? planScopedEndpoints.filter((endpoint) =>
            requestedEndpointRefSet.has(`${endpoint.method} ${endpoint.path}`),
          )
        : planScopedEndpoints;
    if (requestedEndpointRefSet.size > 0 && scopedEndpoints.length === 0) {
      throw new Error('所选接口在当前系统模型中不存在，请刷新后重新选择要生成用例的接口');
    }
    const scopedModelDetail = { ...modelDetail, endpoints: scopedEndpoints };
    const modelLike = toSystemModelLike(scopedModelDetail);
    const scopedEndpointRefs = scopedEndpoints.map(
      (endpoint) => `${endpoint.method} ${endpoint.path}`,
    );
    const endpoints = scopedEndpoints.map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      operationId: endpoint.operationId ?? undefined,
      summary: endpoint.summary ?? undefined,
      tags: endpoint.tags,
      parameters: endpoint.parameters,
      requestSchema: endpoint.requestSchema ?? undefined,
      responseSchema: endpoint.responseSchema ?? undefined,
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
      source: endpoint.source as 'openapi' | 'git',
      riskLevel: endpoint.riskLevel as 'high' | 'medium' | 'low',
    })) as unknown as NormalizedEndpoint[];
    const schemas = modelDetail.schemas ?? {};
    const dataContext = await this.buildCaseDataContext(
      task.projectId,
      typeof task.input.environmentId === 'string' ? task.input.environmentId : undefined,
    );

    const projectCases = await this.db.db
      .select({
        id: testCases.id,
        name: testCases.name,
        status: testCases.status,
        source: testCases.source,
        method: testCases.method,
        path: testCases.path,
        scenario: testCases.scenario,
        validationReport: testCases.validationReport,
      })
      .from(testCases)
      .where(
        and(
          eq(testCases.projectId, task.projectId),
          ne(testCases.status, 'rejected'),
          ne(testCases.status, 'archived'),
        ),
      );
    const projectCaseByKey = new Map<string, (typeof projectCases)[number]>();
    for (const item of projectCases) {
      const key = caseSignature(item);
      const existing = projectCaseByKey.get(key);
      if (!existing || (item.status === 'approved' && existing.status !== 'approved')) {
        projectCaseByKey.set(key, item);
      }
    }
    const linkedKeys = new Set<string>();
    if (plan) {
      const linkedRows = await this.db.db
        .select({
          method: testCases.method,
          path: testCases.path,
          scenario: testCases.scenario,
          status: testCases.status,
        })
        .from(testPlanCases)
        .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
        .where(eq(testPlanCases.planId, plan.id));
      for (const row of linkedRows) {
        if (['rejected', 'archived'].includes(row.status)) continue;
        linkedKeys.add(caseSignature(row));
      }
    }

    let cellsToGenerate: CoverageTargetCell[] = [];
    let reusedCount = 0;
    if (plan) {
      const targetCellsAll = buildTargetCells(
        scopedEndpoints as unknown as CoverageEndpoint[],
        plan.strategy?.scenarios ?? [],
        schemas,
      );
      const requestedKeys = Array.isArray(task.input.cellKeys)
        ? task.input.cellKeys.filter((item): item is string => typeof item === 'string')
        : [];
      let requestedCells = targetCellsAll;
      if (requestedKeys.length > 0) {
        const requestedSet = new Set(requestedKeys);
        requestedCells = targetCellsAll.filter((cell) => requestedSet.has(cell.cellKey));
      }
      for (const cell of requestedCells) {
        if (linkedKeys.has(cell.cellKey)) continue;
        const existingCase = projectCaseByKey.get(cell.cellKey);
        if (existingCase) {
          await this.db.db
            .insert(testPlanCases)
            .values({ planId: plan.id, caseId: existingCase.id })
            .onConflictDoNothing();
          linkedKeys.add(cell.cellKey);
          reusedCount += 1;
        }
      }
      cellsToGenerate = requestedCells.filter((cell) => !linkedKeys.has(cell.cellKey));
    }

    const ai = await this.createTaskGateway(task);
    const progressFloor = hasResumableCheckpoint(task.checkpoint) ? task.progress : 0;
    await this.patchTask(task.id, {
      stage: 'generating_api_cases',
      progress: Math.max(15, progressFloor),
    });

    let rawCases: GeneratedApiCase[] = [];
    let promptVersion: string;

    const targetCellByKey = new Map(cellsToGenerate.map((cell) => [cell.cellKey, cell]));
    const targetKeys = new Set(cellsToGenerate.map((cell) => cell.cellKey));
    const alignForPlan = (items: GeneratedApiCase[]): GeneratedApiCase[] => {
      if (!plan) return items;
      const aligned: GeneratedApiCase[] = [];
      for (const item of items) {
        const key =
          item.cellKey && targetCellByKey.has(item.cellKey) ? item.cellKey : caseSignature(item);
        const target = targetCellByKey.get(key);
        if (!target) continue;
        aligned.push({
          ...item,
          cellKey: target.cellKey,
          method: target.method,
          path: target.path,
          scenario: target.scenario,
        });
      }
      return aligned;
    };

    if (plan && cellsToGenerate.length === 0) {
      promptVersion = ai.isFixture || !ai.gateway ? 'fixture-v1' : PROMPT_VERSIONS.apiCases;
      await this.patchTask(task.id, {
        stage: 'validating_cases',
        progress: Math.max(60, progressFloor),
      });
    } else if (ai.isFixture || !ai.gateway) {
      rawCases = generateFixtureApiCases(modelLike, {
        ...(plan || scopedEndpointRefs.length > 0 ? { endpointRefs: scopedEndpointRefs } : {}),
        locale,
      }) as unknown as GeneratedApiCase[];
      promptVersion = 'fixture-v1';
      await this.patchTask(task.id, {
        stage: 'validating_cases',
        progress: Math.max(55, progressFloor),
      });
    } else {
      promptVersion = PROMPT_VERSIONS.apiCases;
      const prompt = normalizePrompt(task.input.prompt);
      if (plan) {
        const cellChunkSize = 16;
        for (let index = 0; index < cellsToGenerate.length; index += cellChunkSize) {
          if (await this.isCancelled(task.id)) return;
          const chunk = cellsToGenerate.slice(index, index + cellChunkSize);
          const chunkRefs = [...new Set(chunk.map((cell) => `${cell.method} ${cell.path}`))];
          const chunkContext = buildSystemContext(modelLike, {
            endpointRefs: chunkRefs,
            maxEndpoints: chunkRefs.length,
          });
          const messages = buildApiCasesMessages(chunkContext, {
            plan,
            targetCells: chunk as ApiCaseTargetCell[],
            endpointRefs: chunkRefs,
            ...(prompt ? { prompt } : {}),
            ...(dataContext ? { dataContext } : {}),
            locale,
          });
          const response = await ai.gateway.completeJson<{ cases?: unknown[] }>({
            messages,
            purpose: 'api_cases',
            temperature: 0.2,
          });
          const chunkCases = Array.isArray(response.data?.cases) ? response.data.cases : [];
          rawCases.push(
            ...chunkCases.map((item, caseIndex) => normalizeRawCase(item, index + caseIndex)),
          );
          const done = Math.min(index + cellChunkSize, cellsToGenerate.length);
          const progress = 15 + Math.round((done / cellsToGenerate.length) * 40);
          await this.patchTask(task.id, {
            progress: Math.max(progress, progressFloor),
            stage: `generated ${done}/${cellsToGenerate.length} cells`,
          });
        }
      } else {
        const chunkSize = CHUNK_SIZE;
        for (let index = 0; index < endpoints.length; index += chunkSize) {
          if (await this.isCancelled(task.id)) return;
          const chunk = endpoints.slice(index, index + chunkSize);
          const chunkRefs = chunk.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
          const chunkContext = buildSystemContext(modelLike, {
            endpointRefs: chunkRefs,
            maxEndpoints: chunk.length,
          });
          const messages = buildApiCasesMessages(chunkContext, {
            plan,
            existingSignatures: [],
            endpointRefs: chunkRefs,
            ...(prompt ? { prompt } : {}),
            ...(dataContext ? { dataContext } : {}),
            locale,
          });
          const response = await ai.gateway.completeJson<{ cases?: unknown[] }>({
            messages,
            purpose: 'api_cases',
            temperature: 0.2,
          });
          const chunkCases = Array.isArray(response.data?.cases) ? response.data.cases : [];
          rawCases.push(
            ...chunkCases.map((item, caseIndex) => normalizeRawCase(item, index + caseIndex)),
          );
          const progress =
            15 +
            Math.round((Math.min(index + chunkSize, endpoints.length) / endpoints.length) * 40);
          await this.patchTask(task.id, {
            progress: Math.max(progress, progressFloor),
            stage: `generated ${Math.min(index + chunkSize, endpoints.length)}/${endpoints.length} endpoints`,
          });
        }
      }
      await this.patchTask(task.id, {
        stage: 'validating_cases',
        progress: Math.max(60, progressFloor),
      });
    }

    if (await this.isCancelled(task.id)) return;

    const repairAndValidate = (items: GeneratedApiCase[]) => {
      const valid: Array<{ testCase: GeneratedApiCase; repairs: string[] }> = [];
      const invalid: Array<{
        testCase: GeneratedApiCase;
        errors: string[];
        repairs: string[];
      }> = [];
      for (const item of items) {
        const { testCase, repairs } = repairGeneratedCase(item, endpoints);
        if (plan) {
          const key = coverageCellKey(testCase.method, testCase.path, testCase.scenario);
          if (!targetKeys.has(key)) continue;
          testCase.cellKey = key;
        }
        const validation = validateApiCase(testCase, endpoints);
        if (validation.valid) valid.push({ testCase, repairs });
        else invalid.push({ testCase, errors: validation.errors, repairs });
      }
      return { valid, invalid };
    };

    let alignedRaw = alignForPlan(rawCases);
    let processed = repairAndValidate(alignedRaw);

    if (plan && ai.gateway && !ai.isFixture) {
      const validKeys = new Set(processed.valid.map((item) => caseSignature(item.testCase)));
      const retryCells = cellsToGenerate.filter((cell) => !validKeys.has(cell.cellKey));
      if (retryCells.length > 0) {
        await this.patchTask(task.id, {
          stage: 'repairing_api_cases',
          progress: Math.max(65, progressFloor),
        });
        const retryPrompt = normalizePrompt(task.input.prompt);
        const retryRaw: GeneratedApiCase[] = [];
        const retryChunkSize = 16;
        for (let index = 0; index < retryCells.length; index += retryChunkSize) {
          if (await this.isCancelled(task.id)) return;
          const chunk = retryCells.slice(index, index + retryChunkSize);
          const chunkRefs = [...new Set(chunk.map((cell) => `${cell.method} ${cell.path}`))];
          const chunkContext = buildSystemContext(modelLike, {
            endpointRefs: chunkRefs,
            maxEndpoints: chunkRefs.length,
          });
          const retryHint =
            locale === 'en-US'
              ? 'Regenerate the target cells below that were missing or failed validation in the previous attempt. Strictly follow the output schema.'
              : '请重新生成下列目标场景：上一次生成缺失或未通过校验。请严格按输出格式与校验规则输出。';
          const messages = buildApiCasesMessages(chunkContext, {
            plan,
            targetCells: chunk as ApiCaseTargetCell[],
            endpointRefs: chunkRefs,
            prompt: retryPrompt ? `${retryPrompt}\n${retryHint}` : retryHint,
            ...(dataContext ? { dataContext } : {}),
            locale,
          });
          const response = await ai.gateway.completeJson<{ cases?: unknown[] }>({
            messages,
            purpose: 'api_cases',
            temperature: 0.1,
          });
          const chunkCases = Array.isArray(response.data?.cases) ? response.data.cases : [];
          retryRaw.push(
            ...chunkCases.map((item, caseIndex) =>
              normalizeRawCase(item, rawCases.length + index + caseIndex),
            ),
          );
        }
        if (retryRaw.length > 0) {
          rawCases.push(...retryRaw);
          alignedRaw = [...alignedRaw, ...alignForPlan(retryRaw)];
          processed = repairAndValidate(alignedRaw);
        }
      }
    }

    const finalValidKeys = new Set(processed.valid.map((item) => caseSignature(item.testCase)));
    const rejected: Array<{ title: string; errors: string[]; cellKey?: string }> = [];
    for (const item of processed.invalid) {
      if (finalValidKeys.has(caseSignature(item.testCase))) continue;
      rejected.push({
        title: item.testCase.title,
        errors: item.errors,
        ...(item.testCase.cellKey ? { cellKey: item.testCase.cellKey } : {}),
      });
    }

    const repairMap = new Map<string, string[]>();
    const validCandidates: GeneratedApiCase[] = [];
    for (const item of processed.valid) {
      const signature = caseSignature(item.testCase);
      if (!repairMap.has(signature)) repairMap.set(signature, item.repairs);
      validCandidates.push(item.testCase);
    }

    const { unique, duplicates } = dedupeGeneratedCases(validCandidates);
    const duplicateCount = duplicates.length;
    const freshCandidates: GeneratedApiCase[] = [];
    let skippedExistingCount = 0;
    for (const testCase of unique) {
      const signature = caseSignature(testCase);
      if (plan) {
        if (linkedKeys.has(signature)) {
          skippedExistingCount += 1;
          continue;
        }
        const existingCase = projectCaseByKey.get(signature);
        if (existingCase) {
          await this.db.db
            .insert(testPlanCases)
            .values({ planId: plan.id, caseId: existingCase.id })
            .onConflictDoNothing();
          linkedKeys.add(signature);
          reusedCount += 1;
          skippedExistingCount += 1;
          continue;
        }
      } else if (projectCaseByKey.has(signature)) {
        skippedExistingCount += 1;
        continue;
      }
      freshCandidates.push(testCase);
    }

    await this.patchTask(task.id, {
      stage: 'sandbox_execution',
      progress: Math.max(75, progressFloor),
    });
    const sandboxResults = await runCasesInSandbox(modelLike as SystemModelLike, freshCandidates);

    const savedIds: string[] = [];
    const savedCases: GeneratedApiCase[] = [];
    let needsReviewCount = 0;
    let repairedCount = 0;
    const strengths: number[] = [];
    const distribution: Record<string, number> = {};
    let confidenceSum = 0;

    if (freshCandidates.length > 0) {
      await this.patchTask(task.id, {
        stage: 'saving_cases',
        progress: Math.max(90, progressFloor),
      });
      await this.db.db.transaction(async (tx) => {
        for (const testCase of freshCandidates) {
          const signature = caseSignature(testCase);
          const validation = validateApiCase(testCase, endpoints);
          const sandbox = sandboxResults.get(signature) ?? {
            passed: false,
            reason: 'not executed',
            advisory: true as const,
          };
          const needsReview = !sandbox.passed;
          if (needsReview) needsReviewCount += 1;
          const repairs = repairMap.get(signature) ?? [];
          if (repairs.length > 0) repairedCount += 1;
          const warnings = [
            ...validation.warnings,
            ...(needsReview
              ? [`sandbox precheck mismatch (advisory): ${sandbox.reason ?? 'unknown'}`]
              : []),
          ];
          strengths.push(validation.assertionStrength);
          distribution[String(validation.assertionStrength)] =
            (distribution[String(validation.assertionStrength)] ?? 0) + 1;
          confidenceSum += testCase.confidence ?? 0.75;

          const id = uuidv7();
          const [created] = await tx
            .insert(testCases)
            .values({
              id,
              projectId: task.projectId,
              modelId: modelDetail.id,
              type: 'api',
              name: testCase.title,
              description: testCase.description ?? '',
              method: testCase.method,
              path: testCase.path,
              scenario: testCase.scenario,
              request: testCase.request as unknown as Record<string, unknown>,
              assertions: testCase.assertions as unknown[],
              variables: (testCase.variables ?? []) as unknown[],
              dataRequirements: (testCase.dataRequirements ?? []) as unknown[],
              source: 'ai',
              confidence: Math.max(0, Math.min(1, testCase.confidence ?? 0.75)),
              assertionStrength: validation.assertionStrength,
              validationReport: {
                valid: true,
                warnings,
                errors: [],
                repairs,
                sandbox: {
                  passed: sandbox.passed,
                  status: sandbox.status,
                  reason: sandbox.reason,
                  advisory: true,
                },
                reviewStatus: needsReview ? 'needs_review' : 'ok',
                coverage: { cellKey: signature },
                ...(validation.dataReadinessHints.length > 0
                  ? { dataReadinessHints: validation.dataReadinessHints }
                  : {}),
                provider: ai.provider,
                model: ai.model,
                promptVersion,
                rationale: testCase.rationale ?? '',
              },
              status: 'draft',
              taskId: task.id,
              createdBy: task.createdBy,
              version: 1,
              tags: [testCase.scenario],
            })
            .returning();
          await tx.insert(testCaseVersions).values({
            id: uuidv7(),
            caseId: created.id,
            projectId: task.projectId,
            version: created.version,
            snapshot: buildCaseSnapshot(created as unknown as Record<string, unknown>),
            changeSummary: locale === 'en-US' ? 'AI generated initial version' : 'AI 生成初始版本',
            createdBy: task.createdBy,
          });
          if (plan) {
            await tx
              .insert(testPlanCases)
              .values({ planId: plan.id, caseId: created.id })
              .onConflictDoNothing();
          }
          savedIds.push(id);
          savedCases.push(testCase);
        }
      });
    }

    if (await this.isCancelled(task.id)) return;

    const gapReasons: Record<string, string> = {};
    if (plan) {
      const savedKeys = new Set(savedCases.map((item) => caseSignature(item)));
      const invalidByKey = new Map<string, string>();
      for (const item of processed.invalid) {
        const key = item.testCase.cellKey ?? caseSignature(item.testCase);
        if (!invalidByKey.has(key)) {
          invalidByKey.set(key, `invalid: ${item.errors[0] ?? 'validation failed'}`);
        }
      }
      for (const cell of cellsToGenerate) {
        if (savedKeys.has(cell.cellKey) || linkedKeys.has(cell.cellKey)) continue;
        gapReasons[cell.cellKey] = invalidByKey.get(cell.cellKey) ?? 'llm_missing';
      }
    }
    const planCoverage = plan
      ? await this.computePlanCoverage(plan, modelDetail, gapReasons)
      : null;

    let coverageResult: Record<string, unknown>;
    if (plan && planCoverage) {
      const summary = planCoverage.summary;
      coverageResult = {
        targetCells: summary.targetCells,
        coveredCells: summary.coveredCells,
        approvedCells: summary.approvedCells,
        draftCells: summary.draftCells,
        reviewCells: summary.reviewCells,
        gapCells: summary.gapCells,
        endpointTotal: summary.endpointTotal,
        endpointCovered: summary.endpointCovered,
        endpointApproved: summary.endpointApproved,
        ratio: summary.targetCells === 0 ? 0 : summary.coveredCells / summary.targetCells,
        uncovered: planCoverage.gaps
          .map((gap) => `${gap.method} ${gap.path}::${gap.scenario}`)
          .slice(0, 200),
      };
    } else {
      const endpointCoverage = computeCoverage(
        [
          ...projectCases.map((item) => ({ method: item.method, path: item.path })),
          ...savedCases.map((item) => ({ method: item.method, path: item.path })),
        ],
        endpoints,
      );
      coverageResult = {
        endpointTotal: endpointCoverage.total,
        endpointCovered: endpointCoverage.covered,
        ratio: endpointCoverage.ratio,
        uncovered: endpointCoverage.uncovered,
      };
    }

    const rejectedByReason: Record<string, number> = {};
    for (const item of rejected) {
      for (const error of item.errors) {
        rejectedByReason[error] = (rejectedByReason[error] ?? 0) + 1;
      }
    }
    const averageStrength =
      strengths.length > 0
        ? strengths.reduce((sum, value) => sum + value, 0) / strengths.length
        : 0;
    const averageConfidence = savedCases.length > 0 ? confidenceSum / savedCases.length : 0;
    const gaps =
      planCoverage?.gaps.slice(0, 200).map((gap) => ({
        cellKey: gap.cellKey,
        method: gap.method,
        path: gap.path,
        scenario: gap.scenario,
        reason: gap.reason,
      })) ?? [];

    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        version: 2,
        planId: plan?.id ?? null,
        modelId: modelDetail.id,
        modelVersion: modelDetail.version,
        mode: task.input.mode === 'fill_gaps' ? 'fill_gaps' : 'full',
        generatedCount: rawCases.length,
        validCount: validCandidates.length,
        savedCount: savedIds.length,
        rejectedCount: rejected.length,
        duplicateCount,
        repairedCount,
        skippedExistingCount,
        reusedCount,
        needsReviewCount,
        gapCount: planCoverage?.summary.gapCells ?? 0,
        coverage: coverageResult,
        gaps,
        rejectedByReason,
        assertionStrength: {
          average: averageStrength,
          distribution,
        },
        averageConfidence,
        provider: ai.provider,
        model: ai.model,
        promptVersion,
        rejected: rejected.slice(0, 100),
        caseIds: savedIds,
      },
      finishedAt: new Date(),
    });
  }

  private async computePlanCoverage(
    plan: typeof testPlans.$inferSelect,
    modelDetail: SystemModelDetail | null,
    gapReasons: Record<string, string> = {},
  ): Promise<CoveragePlanResult> {
    const endpoints = filterEndpointsByPlanScope(modelDetail?.endpoints ?? [], plan.scope);
    const linkedRows = await this.db.db
      .select({
        id: testCases.id,
        name: testCases.name,
        status: testCases.status,
        source: testCases.source,
        method: testCases.method,
        path: testCases.path,
        scenario: testCases.scenario,
        validationReport: testCases.validationReport,
      })
      .from(testPlanCases)
      .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
      .where(eq(testPlanCases.planId, plan.id));
    const linkedCases: CoverageLinkedCase[] = linkedRows.map((row) => ({
      ...row,
      validationReport: row.validationReport as Record<string, unknown> | null,
    }));
    const availableRows = await this.db.db
      .select({
        id: testCases.id,
        name: testCases.name,
        status: testCases.status,
        source: testCases.source,
        method: testCases.method,
        path: testCases.path,
        scenario: testCases.scenario,
        validationReport: testCases.validationReport,
      })
      .from(testCases)
      .where(
        and(
          eq(testCases.projectId, plan.projectId),
          eq(testCases.type, 'api'),
          ne(testCases.status, 'rejected'),
          ne(testCases.status, 'archived'),
        ),
      );
    const availableCases: CoverageLinkedCase[] = availableRows.map((row) => ({
      ...row,
      validationReport: row.validationReport as Record<string, unknown> | null,
    }));
    return buildPlanCoverage({
      endpoints: endpoints as unknown as CoverageEndpoint[],
      scenarios: plan.strategy?.scenarios ?? [],
      schemas: modelDetail?.schemas ?? {},
      linkedCases,
      availableCases,
      gapReasons,
    });
  }

  async getProjectEndpointCoverage(projectId: string) {
    const modelDetail = await this.systemModel.getLatest(projectId);
    const rows = await this.db.db
      .select({
        id: testCases.id,
        name: testCases.name,
        status: testCases.status,
        source: testCases.source,
        method: testCases.method,
        path: testCases.path,
        scenario: testCases.scenario,
        version: testCases.version,
        lastRunStatus: testCases.lastRunStatus,
        validationReport: testCases.validationReport,
      })
      .from(testCases)
      .where(
        and(
          eq(testCases.projectId, projectId),
          eq(testCases.type, 'api'),
          ne(testCases.status, 'rejected'),
          ne(testCases.status, 'archived'),
        ),
      );
    const result = buildProjectEndpointCoverage({
      endpoints: (modelDetail?.endpoints ?? []) as unknown as CoverageEndpoint[],
      cases: rows.map((row) => ({
        ...row,
        validationReport: row.validationReport as Record<string, unknown> | null,
      })),
      schemas: modelDetail?.schemas ?? {},
    });
    return {
      modelId: modelDetail?.id ?? null,
      modelVersion: modelDetail?.version ?? null,
      ...result,
    };
  }

  async getPlanCoverage(projectId: string, planId: string) {
    const [plan] = await this.db.db
      .select()
      .from(testPlans)
      .where(and(eq(testPlans.id, planId), eq(testPlans.projectId, projectId)))
      .limit(1);
    if (!plan) {
      throw notFound('Test plan not found');
    }
    const modelDetail = await this.systemModel.getLatest(projectId);
    const gapReasons: Record<string, string> = {};
    const [latestTask] = await this.db.db
      .select({ id: generationTasks.id, result: generationTasks.result })
      .from(generationTasks)
      .where(
        and(
          eq(generationTasks.projectId, projectId),
          eq(generationTasks.type, 'api_cases'),
          sql`${generationTasks.input}->>'planId' = ${planId}`,
        ),
      )
      .orderBy(desc(generationTasks.createdAt))
      .limit(1);
    const latestResult = latestTask?.result as Record<string, unknown> | undefined;
    if (latestResult && Array.isArray(latestResult.gaps)) {
      for (const rawGap of latestResult.gaps) {
        if (!rawGap || typeof rawGap !== 'object') continue;
        const gap = rawGap as Record<string, unknown>;
        if (typeof gap.cellKey === 'string' && typeof gap.reason === 'string') {
          gapReasons[gap.cellKey] = gap.reason;
        }
      }
    }
    const coverage = await this.computePlanCoverage(plan, modelDetail, gapReasons);
    return {
      planId: plan.id,
      planName: plan.name,
      ...coverage,
    };
  }

  private async runBusinessFlowsTask(task: TaskRow, modelDetail: SystemModelDetail) {
    const locale = await this.resolveTaskLocale(task);
    const endpointRows = modelDetail.endpoints;
    if (endpointRows.length === 0) {
      throw new Error('当前项目还没有接口，请先扫描 Git 仓库、导入 OpenAPI 或手工新建接口');
    }
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_source_context', progress: 15 });

    const ai = await this.createTaskGateway(task);
    await this.patchTask(task.id, { stage: 'generating_business_flows', progress: 35 });

    let drafts: FlowDraft[];
    let promptVersion: string;
    if (ai.isFixture || !ai.gateway) {
      const fixtureEndpoints = endpointRows.map((endpoint) => ({
        method: endpoint.method as NormalizedEndpoint['method'],
        path: endpoint.path,
        operationId: endpoint.operationId ?? undefined,
        summary: endpoint.summary ?? undefined,
        tags: endpoint.tags,
        parameters: endpoint.parameters as NormalizedEndpoint['parameters'],
        requestSchema: endpoint.requestSchema as NormalizedEndpoint['requestSchema'],
        responseSchema: endpoint.responseSchema as NormalizedEndpoint['responseSchema'],
        successCode: endpoint.successCode,
        requiresAuth: endpoint.requiresAuth,
        source: (endpoint.source ?? 'git') as NormalizedEndpoint['source'],
        riskLevel: endpoint.riskLevel as NormalizedEndpoint['riskLevel'],
      }));
      drafts = buildFlowsFromEndpoints(fixtureEndpoints, locale).map((flow) => ({
        name: flow.name,
        description: flow.description,
        riskLevel: flow.riskLevel,
        endpointRefs: flow.endpointRefs,
      }));
      promptVersion = 'fixture-v1';
    } else {
      const messages = buildBusinessFlowsMessages({
        endpoints: endpointRows.slice(0, 200).map((endpoint) => ({
          method: endpoint.method,
          path: endpoint.path,
          summary: endpoint.summary,
          tags: endpoint.tags,
          riskLevel: endpoint.riskLevel,
          requiresAuth: endpoint.requiresAuth,
        })),
        sourceFiles: (modelDetail.sourceContext ?? []).slice(0, 24).map((file) => ({
          path: file.path,
          content: file.content.length > 8000 ? file.content.slice(0, 8000) : file.content,
        })),
        existingFlows: modelDetail.flows.map((flow) => flow.name),
        ...(prompt ? { prompt } : {}),
        locale,
      });
      const response = await ai.gateway.completeJson<{ flows?: unknown[] }>({
        messages,
        purpose: 'business_flows',
        temperature: 0.2,
      });
      const raw = Array.isArray(response.data?.flows) ? response.data.flows : [];
      drafts = raw.map((item) => {
        const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          name: typeof record.name === 'string' ? record.name : '',
          description: typeof record.description === 'string' ? record.description : '',
          riskLevel: normalizeFlowRisk(record.riskLevel),
          endpointRefs: Array.isArray(record.endpointRefs)
            ? record.endpointRefs.filter((ref): ref is string => typeof ref === 'string')
            : [],
        };
      });
      promptVersion = PROMPT_VERSIONS.businessFlows;
    }

    if (await this.isCancelled(task.id)) return;
    const validRefs = new Set(
      endpointRows.map((endpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`),
    );
    const seenNames = new Set<string>();
    const generatedCount = drafts.length;
    const normalized: FlowDraft[] = [];
    for (const draft of drafts) {
      const name = draft.name.trim().slice(0, 200);
      const endpointRefs = [...new Set(draft.endpointRefs.map((ref) => normalizeEndpointRef(ref)))]
        .filter((ref) => validRefs.has(ref))
        .slice(0, 100);
      if (!name || endpointRefs.length === 0 || seenNames.has(name)) continue;
      seenNames.add(name);
      normalized.push({
        name,
        description: draft.description.trim().slice(0, 2000),
        riskLevel: draft.riskLevel,
        endpointRefs,
      });
      if (normalized.length >= 12) break;
    }
    if (normalized.length === 0) {
      throw new Error('AI 未生成有效的业务流，请补充提示词后重试');
    }
    await this.patchTask(task.id, { stage: 'saving_business_flows', progress: 80 });

    const savedModel = await this.systemModel.replaceFlowsWithAi(task.projectId, task.createdBy, {
      flows: normalized,
      sourceRef: `ai-flows@model-v${modelDetail.version}`,
      locale,
    });

    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        generatedCount,
        savedCount: normalized.length,
        flowIds: savedModel.flows.map((flow) => flow.id),
        names: normalized.map((item) => item.name),
        modelId: savedModel.id,
        modelVersion: savedModel.version,
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  private async runEndpointSchemasTask(task: TaskRow, modelDetail: SystemModelDetail) {
    const locale = await this.resolveTaskLocale(task);
    const endpointRows = modelDetail.endpoints;
    if (endpointRows.length === 0) {
      throw new Error('当前项目还没有接口，请先扫描 Git 仓库、导入 OpenAPI 或手工新建接口');
    }
    const targets = endpointRows
      .filter((endpoint) =>
        endpointNeedsSchemaCompletion({
          method: endpoint.method,
          parameters: endpoint.parameters as unknown[],
          requestSchema: endpoint.requestSchema,
          responseSchema: endpoint.responseSchema,
          analysis: endpoint.analysis,
        }),
      )
      .slice(0, 60);
    if (targets.length === 0) {
      await this.finishTask(task.id, {
        status: 'succeeded',
        stage: 'completed',
        progress: 100,
        result: {
          updatedCount: 0,
          message: '当前接口信息均已采集完整，无需 AI 补全',
        },
        finishedAt: new Date(),
      });
      return;
    }

    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_source_context', progress: 15 });
    const ai = await this.createTaskGateway(task);
    if (ai.isFixture || !ai.gateway) {
      throw new Error(
        '当前项目未配置可用的 AI 模型，请先在项目设置中关联模型配置后再使用 AI 补全接口模型',
      );
    }
    await this.patchTask(task.id, { stage: 'generating_endpoint_schemas', progress: 30 });

    const targetKeys = new Set(targets.map((row) => `${row.method.toUpperCase()} ${row.path}`));
    const sourceFiles: Array<{ path: string; content: string }> = [];
    let contextChars = 0;
    for (const file of modelDetail.sourceContext ?? []) {
      if (sourceFiles.length >= 32 || contextChars >= 120_000) break;
      const remaining = 120_000 - contextChars;
      const content = file.content.length > 12_000 ? file.content.slice(0, 12_000) : file.content;
      const clipped = content.length > remaining ? content.slice(0, remaining) : content;
      if (!clipped) continue;
      sourceFiles.push({ path: file.path, content: clipped });
      contextChars += clipped.length;
    }

    const messages = buildEndpointSchemasMessages({
      endpoints: targets.map((endpoint) => ({
        method: endpoint.method,
        path: endpoint.path,
        summary: endpoint.summary,
        tags: endpoint.tags,
        parameters: endpoint.parameters,
        requestContentType: endpoint.requestContentType,
        requestSchema: endpoint.requestSchema,
        responseSchema: endpoint.responseSchema,
        successCode: endpoint.successCode,
        requiresAuth: endpoint.requiresAuth,
        analysis: endpoint.analysis,
      })),
      sourceFiles,
      ...(prompt ? { prompt } : {}),
      locale,
    });
    const response = await ai.gateway.completeJson<{ endpoints?: unknown[] }>({
      messages,
      purpose: 'endpoint_schemas',
      temperature: 0.1,
    });
    if (await this.isCancelled(task.id)) return;

    const raw = Array.isArray(response.data?.endpoints) ? response.data.endpoints : [];
    const updates = new Map<
      string,
      {
        method: string;
        path: string;
        parameters?: unknown[];
        requestContentType?: string | null;
        requestSchema?: unknown;
        responseSchema?: unknown;
        successCode?: number;
        requiresAuth?: boolean;
        summary?: string;
      }
    >();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      if (typeof record.method !== 'string' || typeof record.path !== 'string') continue;
      const key = `${record.method.toUpperCase()} ${record.path}`;
      if (!targetKeys.has(key)) continue;
      const update: {
        method: string;
        path: string;
        parameters?: unknown[];
        requestContentType?: string | null;
        requestSchema?: unknown;
        responseSchema?: unknown;
        successCode?: number;
        requiresAuth?: boolean;
        summary?: string;
      } = { method: record.method.toUpperCase(), path: record.path };
      let hasChange = false;
      const parameters = normalizeAiParameters(record.parameters);
      if (parameters.length > 0) {
        update.parameters = parameters;
        hasChange = true;
      }
      const requestSchema = normalizeAiSchema(record.requestSchema);
      if (requestSchema) {
        update.requestSchema = requestSchema;
        update.requestContentType =
          typeof record.requestContentType === 'string' && record.requestContentType.trim()
            ? record.requestContentType.trim().slice(0, 100)
            : 'application/json';
        hasChange = true;
      }
      const responseSchema = normalizeAiSchema(record.responseSchema);
      if (responseSchema) {
        update.responseSchema = responseSchema;
        hasChange = true;
      }
      if (
        typeof record.successCode === 'number' &&
        Number.isInteger(record.successCode) &&
        record.successCode >= 100 &&
        record.successCode <= 599
      ) {
        update.successCode = record.successCode;
        hasChange = true;
      }
      if (typeof record.requiresAuth === 'boolean') {
        update.requiresAuth = record.requiresAuth;
        hasChange = true;
      }
      if (typeof record.summary === 'string' && record.summary.trim()) {
        update.summary = record.summary.trim().slice(0, 1000);
        hasChange = true;
      }
      if (hasChange) updates.set(key, update);
    }
    if (updates.size === 0) {
      throw new Error('AI 未生成有效的接口模型，请补充提示词后重试');
    }

    await this.patchTask(task.id, { stage: 'saving_endpoint_schemas', progress: 80 });
    const saved = await this.systemModel.applyEndpointSchemaUpdates(
      task.projectId,
      task.createdBy,
      {
        updates: [...updates.values()],
        sourceRef: `ai-schemas@model-v${modelDetail.version}`,
        locale,
      },
    );
    if (await this.isCancelled(task.id)) return;
    const remainingCount = saved.model.endpoints.filter((endpoint) =>
      endpointNeedsSchemaCompletion({
        method: endpoint.method,
        parameters: endpoint.parameters as unknown[],
        requestSchema: endpoint.requestSchema,
        responseSchema: endpoint.responseSchema,
        analysis: endpoint.analysis,
      }),
    ).length;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion: PROMPT_VERSIONS.endpointSchemas,
      result: {
        targetCount: targets.length,
        generatedCount: updates.size,
        updatedCount: saved.updatedCount,
        remainingCount,
        modelId: saved.model.id,
        modelVersion: saved.model.version,
        endpointRefs: [...updates.keys()].slice(0, 60),
        provider: ai.provider,
        model: ai.model,
        promptVersion: PROMPT_VERSIONS.endpointSchemas,
      },
      finishedAt: new Date(),
    });
  }

  private async runTestSuitesTask(task: TaskRow, modelDetail: SystemModelDetail | null) {
    const locale = await this.resolveTaskLocale(task);
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_test_cases', progress: 15 });
    const caseRows = await this.db.db
      .select()
      .from(testCases)
      .where(
        and(
          eq(testCases.projectId, task.projectId),
          ne(testCases.status, 'rejected'),
          ne(testCases.status, 'archived'),
        ),
      )
      .orderBy(desc(testCases.updatedAt))
      .limit(300);
    if (caseRows.length === 0) {
      throw new Error('暂无可用于生成套件的测试用例，请先创建或生成测试用例');
    }
    if (await this.isCancelled(task.id)) return;

    const ai = await this.createTaskGateway(task);
    await this.patchTask(task.id, { stage: 'generating_test_suites', progress: 35 });

    let drafts: SuiteDraft[];
    let promptVersion: string;
    if (ai.isFixture || !ai.gateway) {
      drafts = buildFixtureSuiteDrafts(caseRows, locale);
      promptVersion = 'fixture-v1';
    } else {
      const messages = buildTestSuitesMessages({
        context: {
          title:
            modelDetail?.title ??
            (locale === 'en-US' ? 'Manually maintained assets' : '手工维护的测试资产'),
          version: modelDetail?.version ?? 1,
          summary: modelDetail?.summary ?? '',
          endpoints: (modelDetail?.endpoints ?? []).map((endpoint) => ({
            method: endpoint.method,
            path: endpoint.path,
            summary: endpoint.summary,
            tags: endpoint.tags,
          })),
          flows: (modelDetail?.flows ?? []).map((flow) => ({
            name: flow.name,
            endpointRefs: flow.endpointRefs,
          })),
        },
        cases: caseRows.map((item) => ({
          id: item.id,
          name: item.name,
          method: item.method,
          path: item.path,
          scenario: item.scenario,
          type: item.type,
          tags: item.tags,
          status: item.status,
        })),
        ...(prompt ? { prompt } : {}),
        locale,
      });
      const response = await ai.gateway.completeJson<{ suites?: unknown[] }>({
        messages,
        purpose: 'test_suites',
        temperature: 0.2,
      });
      const raw = Array.isArray(response.data?.suites) ? response.data.suites : [];
      drafts = raw.map((item) => {
        const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          name: typeof record.name === 'string' ? record.name : '',
          description: typeof record.description === 'string' ? record.description : '',
          type: normalizeSuiteType(record.type),
          caseIds: Array.isArray(record.caseIds) ? record.caseIds.map(String) : [],
        };
      });
      promptVersion = PROMPT_VERSIONS.testSuites;
    }

    if (await this.isCancelled(task.id)) return;
    const validCaseIds = new Set(caseRows.map((item) => item.id));
    const seenNames = new Set<string>();
    const generatedCount = drafts.length;
    const normalized: SuiteDraft[] = [];
    for (const draft of drafts) {
      const name = draft.name.trim().slice(0, 200);
      const caseIds = [...new Set(draft.caseIds)]
        .filter((id) => validCaseIds.has(id))
        .slice(0, 500);
      if (!name || caseIds.length === 0 || seenNames.has(name)) continue;
      seenNames.add(name);
      normalized.push({
        name,
        description: draft.description.trim().slice(0, 2000),
        type: draft.type,
        caseIds,
      });
      if (normalized.length >= 10) break;
    }
    if (normalized.length === 0) {
      throw new Error('AI 未生成有效的测试套件，请补充提示词后重试');
    }
    await this.patchTask(task.id, { stage: 'saving_test_suites', progress: 80 });

    const suiteIds: string[] = [];
    await this.db.db.transaction(async (tx) => {
      for (const item of normalized) {
        const [created] = await tx
          .insert(testSuites)
          .values({
            id: uuidv7(),
            projectId: task.projectId,
            name: item.name,
            description: item.description,
            type: item.type,
            caseIds: item.caseIds,
            createdBy: task.createdBy,
          })
          .returning();
        suiteIds.push(created.id);
      }
    });

    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        generatedCount,
        savedCount: suiteIds.length,
        suiteIds,
        names: normalized.map((item) => item.name),
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  private async runTestDataSetsTask(task: TaskRow, modelDetail: SystemModelDetail | null) {
    const locale = await this.resolveTaskLocale(task);
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_test_cases', progress: 15 });
    const caseRows = await this.db.db
      .select()
      .from(testCases)
      .where(
        and(
          eq(testCases.projectId, task.projectId),
          ne(testCases.status, 'rejected'),
          ne(testCases.status, 'archived'),
        ),
      )
      .orderBy(desc(testCases.updatedAt))
      .limit(300);
    if (!modelDetail && caseRows.length === 0) {
      throw new Error('暂无可用于生成测试数据的接口或用例，请先导入接口或创建测试用例');
    }
    if (await this.isCancelled(task.id)) return;

    const ai = await this.createTaskGateway(task);
    await this.patchTask(task.id, { stage: 'generating_test_data_sets', progress: 35 });

    let drafts: DataSetDraft[];
    let promptVersion: string;
    if (ai.isFixture || !ai.gateway) {
      drafts = buildFixtureDataSets(modelDetail, caseRows, locale);
      promptVersion = 'fixture-v1';
    } else {
      const messages = buildTestDataSetsMessages({
        context: {
          title:
            modelDetail?.title ??
            (locale === 'en-US' ? 'Manually maintained API model' : '手工维护的接口模型'),
          version: modelDetail?.version ?? 1,
          summary: modelDetail?.summary ?? '',
          endpoints: (modelDetail?.endpoints ?? []).slice(0, 80).map((endpoint) => ({
            method: endpoint.method,
            path: endpoint.path,
            summary: endpoint.summary,
            requestSchema: endpoint.requestSchema,
          })),
        },
        cases: caseRows.slice(0, 120).map((item) => ({
          method: item.method,
          path: item.path,
          scenario: item.scenario,
          request: item.request,
          variables: item.variables,
          dataRequirements: item.dataRequirements,
        })),
        ...(prompt ? { prompt } : {}),
        locale,
      });
      const response = await ai.gateway.completeJson<{ datasets?: unknown[] }>({
        messages,
        purpose: 'test_data_sets',
        temperature: 0.2,
      });
      const raw = Array.isArray(response.data?.datasets) ? response.data.datasets : [];
      drafts = raw.map((item) => {
        const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const rows = Array.isArray(record.rows)
          ? record.rows
              .filter(
                (row): row is Record<string, unknown> =>
                  Boolean(row) && typeof row === 'object' && !Array.isArray(row),
              )
              .slice(0, 500)
          : [];
        return {
          name: typeof record.name === 'string' ? record.name : '',
          description: typeof record.description === 'string' ? record.description : '',
          rows,
        };
      });
      promptVersion = PROMPT_VERSIONS.testDataSets;
    }

    if (await this.isCancelled(task.id)) return;
    const seenNames = new Set<string>();
    const generatedCount = drafts.length;
    const normalized: DataSetDraft[] = [];
    for (const draft of drafts) {
      const name = draft.name.trim().slice(0, 200);
      if (!name || draft.rows.length === 0 || seenNames.has(name)) continue;
      seenNames.add(name);
      normalized.push({
        name,
        description: draft.description.trim().slice(0, 2000),
        rows: draft.rows,
      });
      if (normalized.length >= 10) break;
    }
    if (normalized.length === 0) {
      throw new Error('AI 未生成有效的测试数据，请补充提示词后重试');
    }
    await this.patchTask(task.id, { stage: 'saving_test_data_sets', progress: 80 });

    const datasetIds: string[] = [];
    await this.db.db.transaction(async (tx) => {
      for (const item of normalized) {
        const [created] = await tx
          .insert(testDataSets)
          .values({
            id: uuidv7(),
            projectId: task.projectId,
            name: item.name,
            description: item.description,
            rows: item.rows,
          })
          .returning();
        datasetIds.push(created.id);
      }
    });

    if (await this.isCancelled(task.id)) return;
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        generatedCount,
        savedCount: datasetIds.length,
        datasetIds,
        names: normalized.map((item) => item.name),
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }

  // ---------- Test plans ----------

  private async getPlanCaseCounts(planIds: string[]) {
    const result = new Map<string, { caseCount: number; approvedCaseCount: number }>();
    if (planIds.length === 0) return result;
    const rows = await this.db.db
      .select({
        planId: testPlanCases.planId,
        caseCount: count(),
        approvedCaseCount: sql<number>`count(*) filter (where ${testCases.status} = 'approved')`,
      })
      .from(testPlanCases)
      .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
      .where(inArray(testPlanCases.planId, planIds))
      .groupBy(testPlanCases.planId);
    for (const row of rows) {
      result.set(row.planId, {
        caseCount: Number(row.caseCount ?? 0),
        approvedCaseCount: Number(row.approvedCaseCount ?? 0),
      });
    }
    return result;
  }

  private async getPlanIdsForCases(caseIds: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (caseIds.length === 0) return result;
    const rows = await this.db.db
      .select({ caseId: testPlanCases.caseId, planId: testPlanCases.planId })
      .from(testPlanCases)
      .where(inArray(testPlanCases.caseId, caseIds))
      .orderBy(testPlanCases.createdAt, testPlanCases.planId);
    for (const row of rows) {
      const list = result.get(row.caseId) ?? [];
      list.push(row.planId);
      result.set(row.caseId, list);
    }
    return result;
  }

  private async decorateCases<T extends CaseRow>(rows: T[]): Promise<Array<T & CaseView>> {
    const planIdsByCase = await this.getPlanIdsForCases(rows.map((row) => row.id));
    return rows.map((row) => {
      const planIds = planIdsByCase.get(row.id) ?? [];
      return { ...row, planIds, planId: planIds[0] ?? null };
    });
  }

  private async validatePlanIds(projectId: string, planIds: string[]): Promise<string[]> {
    const unique = [...new Set(planIds)];
    if (unique.length === 0) return [];
    const rows = await this.db.db
      .select({ id: testPlans.id })
      .from(testPlans)
      .where(and(eq(testPlans.projectId, projectId), inArray(testPlans.id, unique)));
    const found = new Set(rows.map((row) => row.id));
    const missing = unique.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw validationError({ missing }, `Unknown test plan ids: ${missing.join(', ')}`);
    }
    return unique;
  }

  async createPlan(
    projectId: string,
    userId: string,
    input: {
      name: string;
      summary?: string;
      riskLevel?: 'high' | 'medium' | 'low';
      scope?: { endpoints: string[]; excluded: string[] };
      strategy?: { approach: string; scenarios: string[]; notes?: string[] };
      passCriteria?: { minPassRate: number; minCoverage: number; maxHighRiskFailures: number };
      fixtureIds?: string[];
      defaultDataSetId?: string | null;
    },
  ) {
    const modelDetail = await this.systemModel.getLatest(projectId);
    const fixtureIds = input.fixtureIds
      ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
          allowUnapproved: true,
        })
      : [];
    if (input.defaultDataSetId) {
      const [dataSet] = await this.db.db
        .select({ id: testDataSets.id })
        .from(testDataSets)
        .where(
          and(eq(testDataSets.id, input.defaultDataSetId), eq(testDataSets.projectId, projectId)),
        )
        .limit(1);
      if (!dataSet) throw validationError(undefined, '默认测试数据集不存在');
    }
    const [created] = await this.db.db
      .insert(testPlans)
      .values({
        id: uuidv7(),
        projectId,
        modelId: modelDetail?.id ?? null,
        name: input.name.trim(),
        scope: input.scope ?? { endpoints: [], excluded: [] },
        riskLevel: input.riskLevel ?? 'medium',
        strategy: input.strategy ?? {
          approach:
            (await this.getProjectContentLocale(projectId)) === 'en-US' ? 'Manual' : '手工创建',
          scenarios: [],
        },
        passCriteria: input.passCriteria ?? defaultPlanPassCriteria(),
        summary: input.summary ?? '',
        fixtureIds,
        defaultDataSetId: input.defaultDataSetId ?? null,
        status: 'draft',
        createdBy: userId,
      })
      .returning();
    return { ...created, caseCount: 0, approvedCaseCount: 0 };
  }

  async listPlans(projectId: string) {
    const rows = await this.db.db
      .select()
      .from(testPlans)
      .where(eq(testPlans.projectId, projectId))
      .orderBy(desc(testPlans.createdAt));
    const counts = await this.getPlanCaseCounts(rows.map((row) => row.id));
    return rows.map((row) => ({
      ...row,
      caseCount: counts.get(row.id)?.caseCount ?? 0,
      approvedCaseCount: counts.get(row.id)?.approvedCaseCount ?? 0,
    }));
  }

  async getPlan(projectId: string, planId: string) {
    const [plan] = await this.db.db
      .select()
      .from(testPlans)
      .where(and(eq(testPlans.id, planId), eq(testPlans.projectId, projectId)))
      .limit(1);
    if (!plan) {
      throw notFound('Test plan not found');
    }
    const counts = await this.getPlanCaseCounts([planId]);
    const modelDetail = await this.systemModel.getLatest(projectId);
    const targetRefs = resolvePlanCoverageTarget(
      plan.scope,
      (modelDetail?.endpoints ?? []).map((endpoint) => ({
        method: endpoint.method,
        path: endpoint.path,
      })),
    );
    let uncoveredScopeEndpoints: string[] = [];
    if (targetRefs.length > 0) {
      const approvedRows = await this.db.db
        .select({ method: testCases.method, path: testCases.path })
        .from(testPlanCases)
        .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
        .where(
          and(
            eq(testPlanCases.planId, planId),
            eq(testCases.projectId, projectId),
            eq(testCases.status, 'approved'),
          ),
        );
      uncoveredScopeEndpoints = findUncoveredPlanEndpoints(targetRefs, approvedRows);
    }
    return {
      ...plan,
      caseCount: counts.get(planId)?.caseCount ?? 0,
      approvedCaseCount: counts.get(planId)?.approvedCaseCount ?? 0,
      scopeEndpointCount: targetRefs.length,
      coveredScopeEndpointCount: targetRefs.length - uncoveredScopeEndpoints.length,
      uncoveredScopeEndpoints,
    };
  }

  async updatePlan(
    projectId: string,
    planId: string,
    input: Partial<{
      name: string;
      scope: { endpoints: string[]; excluded: string[] };
      riskLevel: 'high' | 'medium' | 'low';
      strategy: { approach: string; scenarios: string[]; notes?: string[] };
      passCriteria: { minPassRate: number; minCoverage: number; maxHighRiskFailures: number };
      summary: string;
      fixtureIds: string[];
      defaultDataSetId: string | null;
    }>,
  ) {
    await this.getPlan(projectId, planId);
    const fixtureIds =
      input.fixtureIds !== undefined
        ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
            allowUnapproved: true,
          })
        : undefined;
    if (input.defaultDataSetId) {
      const [dataSet] = await this.db.db
        .select({ id: testDataSets.id })
        .from(testDataSets)
        .where(
          and(eq(testDataSets.id, input.defaultDataSetId), eq(testDataSets.projectId, projectId)),
        )
        .limit(1);
      if (!dataSet) throw validationError(undefined, '默认测试数据集不存在');
    }
    const [updated] = await this.db.db
      .update(testPlans)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
        ...(input.strategy !== undefined ? { strategy: input.strategy } : {}),
        ...(input.passCriteria !== undefined ? { passCriteria: input.passCriteria } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(fixtureIds !== undefined ? { fixtureIds } : {}),
        ...(input.defaultDataSetId !== undefined
          ? { defaultDataSetId: input.defaultDataSetId }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(testPlans.id, planId))
      .returning();
    const counts = await this.getPlanCaseCounts([planId]);
    return {
      ...updated,
      caseCount: counts.get(planId)?.caseCount ?? 0,
      approvedCaseCount: counts.get(planId)?.approvedCaseCount ?? 0,
    };
  }

  async setPlanStatus(
    projectId: string,
    planId: string,
    status: 'approved' | 'archived' | 'draft',
  ) {
    await this.getPlan(projectId, planId);
    const [updated] = await this.db.db
      .update(testPlans)
      .set({ status, updatedAt: new Date() })
      .where(eq(testPlans.id, planId))
      .returning();
    const counts = await this.getPlanCaseCounts([planId]);
    return {
      ...updated,
      caseCount: counts.get(planId)?.caseCount ?? 0,
      approvedCaseCount: counts.get(planId)?.approvedCaseCount ?? 0,
    };
  }

  async deletePlan(projectId: string, planId: string) {
    await this.getPlan(projectId, planId);
    await this.db.db.delete(testPlans).where(eq(testPlans.id, planId));
  }

  async listPlanCases(projectId: string, planId: string): Promise<CaseView[]> {
    await this.getPlan(projectId, planId);
    const rows = await this.db.db
      .select({ ...getTableColumns(testCases) })
      .from(testPlanCases)
      .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
      .where(and(eq(testPlanCases.planId, planId), eq(testCases.projectId, projectId)))
      .orderBy(desc(testPlanCases.createdAt), desc(testCases.createdAt));
    return this.decorateCases(rows as CaseRow[]);
  }

  async addCasesToPlan(projectId: string, planId: string, caseIds: string[]) {
    await this.getPlan(projectId, planId);
    const unique = [...new Set(caseIds)];
    if (unique.length === 0) {
      const counts = await this.getPlanCaseCounts([planId]);
      return { added: 0, ...(counts.get(planId) ?? { caseCount: 0, approvedCaseCount: 0 }) };
    }
    const rows = await this.db.db
      .select({ id: testCases.id })
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, unique)));
    const found = new Set(rows.map((row) => row.id));
    const missing = unique.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw validationError({ missing }, `Unknown test case ids: ${missing.join(', ')}`);
    }
    const inserted = await this.db.db
      .insert(testPlanCases)
      .values(unique.map((caseId) => ({ planId, caseId })))
      .onConflictDoNothing()
      .returning({ caseId: testPlanCases.caseId });
    const counts = await this.getPlanCaseCounts([planId]);
    return {
      added: inserted.length,
      ...(counts.get(planId) ?? { caseCount: 0, approvedCaseCount: 0 }),
    };
  }

  async removeCaseFromPlan(projectId: string, planId: string, caseId: string) {
    await this.getPlan(projectId, planId);
    await this.db.db
      .delete(testPlanCases)
      .where(and(eq(testPlanCases.planId, planId), eq(testPlanCases.caseId, caseId)));
    const counts = await this.getPlanCaseCounts([planId]);
    return { ok: true, ...(counts.get(planId) ?? { caseCount: 0, approvedCaseCount: 0 }) };
  }

  // ---------- Test cases ----------

  async listCases(
    projectId: string,
    filters: CaseFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(testCases.projectId, projectId)];
    if (filters.status) conditions.push(eq(testCases.status, filters.status));
    if (filters.planId) {
      const linkedCaseIds = this.db.db
        .select({ caseId: testPlanCases.caseId })
        .from(testPlanCases)
        .where(eq(testPlanCases.planId, filters.planId));
      conditions.push(inArray(testCases.id, linkedCaseIds));
    }
    if (filters.scenario) conditions.push(eq(testCases.scenario, filters.scenario));
    if (filters.source) conditions.push(eq(testCases.source, filters.source));
    if (filters.type) conditions.push(eq(testCases.type, filters.type));
    if (filters.method) conditions.push(eq(testCases.method, filters.method.toUpperCase()));
    if (filters.tag) {
      conditions.push(sql`${testCases.tags} @> ${JSON.stringify([filters.tag])}::jsonb`);
    }
    if (filters.q) {
      const pattern = `%${filters.q.replace(/[%_]/g, (char) => `\\${char}`)}%`;
      const search = or(
        ilike(testCases.name, pattern),
        ilike(testCases.description, pattern),
        ilike(testCases.path, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testCases).where(where);
    const items = await this.db.db
      .select()
      .from(testCases)
      .where(where)
      .orderBy(desc(testCases.createdAt), desc(testCases.id))
      .limit(pageSize)
      .offset(offset);
    return {
      items: await this.decorateCases(items),
      total: Number(totalRow?.value ?? 0),
      page,
      pageSize,
    };
  }

  async getCase(projectId: string, caseId: string): Promise<CaseRow> {
    const [row] = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.id, caseId), eq(testCases.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test case not found');
    }
    return row;
  }

  async getCaseDetail(projectId: string, caseId: string) {
    const row = await this.getCase(projectId, caseId);
    const [decorated] = await this.decorateCases([row]);
    await this.ensureBaselineVersion(row);
    const versions = await this.db.db
      .select({
        id: testCaseVersions.id,
        version: testCaseVersions.version,
        changeSummary: testCaseVersions.changeSummary,
        createdBy: testCaseVersions.createdBy,
        createdAt: testCaseVersions.createdAt,
      })
      .from(testCaseVersions)
      .where(eq(testCaseVersions.caseId, caseId))
      .orderBy(desc(testCaseVersions.version));
    const recentResults = await this.db.db
      .select({
        id: testResults.id,
        runId: testResults.runId,
        status: testResults.status,
        durationMs: testResults.durationMs,
        iteration: testResults.iteration,
        error: testResults.error,
        healed: testResults.healed,
        assertionResults: testResults.assertionResults,
        executedAt: testResults.executedAt,
        runName: testRuns.name,
        runTrigger: testRuns.trigger,
      })
      .from(testResults)
      .leftJoin(testRuns, eq(testResults.runId, testRuns.id))
      .where(and(eq(testResults.caseId, caseId), eq(testResults.projectId, projectId)))
      .orderBy(desc(testResults.executedAt))
      .limit(10);
    return { ...decorated, versions, recentResults };
  }

  async updateCase(projectId: string, caseId: string, input: CaseUpdateInput, userId?: string) {
    const existing = await this.getCase(projectId, caseId);
    await this.ensureBaselineVersion(existing);
    let desiredPlanIds: string[] | undefined;
    if (input.planIds !== undefined) {
      desiredPlanIds = await this.validatePlanIds(projectId, input.planIds ?? []);
    } else if (input.planId !== undefined) {
      desiredPlanIds = input.planId ? await this.validatePlanIds(projectId, [input.planId]) : [];
    }
    const currentPlanIds = (await this.getPlanIdsForCases([caseId])).get(caseId) ?? [];
    const planChanged =
      desiredPlanIds !== undefined &&
      (desiredPlanIds.length !== currentPlanIds.length ||
        desiredPlanIds.some((id) => !currentPlanIds.includes(id)));
    const strength = input.assertions
      ? assertionStrength(input.assertions as unknown as ApiAssertion[])
      : undefined;
    const fixtureIds =
      input.fixtureIds !== undefined
        ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
            allowUnapproved: true,
          })
        : undefined;
    const next = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.method !== undefined ? { method: input.method.toUpperCase() } : {}),
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.request !== undefined ? { request: input.request } : {}),
      ...(input.assertions !== undefined ? { assertions: input.assertions as unknown[] } : {}),
      ...(input.variables !== undefined
        ? { variables: normalizeCaseVariables(input.variables) as unknown[] }
        : {}),
      ...(input.dataRequirements !== undefined
        ? { dataRequirements: normalizeDataRequirements(input.dataRequirements) as unknown[] }
        : {}),
      ...(fixtureIds !== undefined ? { fixtureIds } : {}),
      ...(input.scenario !== undefined ? { scenario: input.scenario } : {}),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.scripts !== undefined ? { scripts: input.scripts } : {}),
      ...(input.extractions !== undefined ? { extractions: input.extractions } : {}),
      ...(strength !== undefined ? { assertionStrength: strength } : {}),
    };
    const candidate = { ...existing, ...next } as CaseRow;
    const diff = diffSnapshots(
      buildCaseSnapshot(existing as unknown as Record<string, unknown>),
      buildCaseSnapshot(candidate as unknown as Record<string, unknown>),
    );
    const finalPlanIds = desiredPlanIds ?? currentPlanIds;
    if (diff.length === 0) {
      if (planChanged && desiredPlanIds) {
        await this.db.db.transaction(async (tx) => {
          await tx.delete(testPlanCases).where(eq(testPlanCases.caseId, caseId));
          if (desiredPlanIds.length > 0) {
            await tx
              .insert(testPlanCases)
              .values(desiredPlanIds.map((planId) => ({ planId, caseId })))
              .onConflictDoNothing();
          }
        });
      }
      return {
        ...existing,
        planIds: finalPlanIds,
        planId: finalPlanIds[0] ?? null,
      };
    }
    const newVersion = existing.version + 1;
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(testCases)
        .set({ ...next, version: newVersion, updatedAt: new Date() })
        .where(eq(testCases.id, caseId))
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId,
        projectId,
        version: newVersion,
        snapshot: buildCaseSnapshot(updated as unknown as Record<string, unknown>),
        changeSummary: input.changeSummary?.trim() || summarizeChanges(diff),
        createdBy: userId ?? null,
      });
      if (planChanged && desiredPlanIds) {
        await tx.delete(testPlanCases).where(eq(testPlanCases.caseId, caseId));
        if (desiredPlanIds.length > 0) {
          await tx
            .insert(testPlanCases)
            .values(desiredPlanIds.map((planId) => ({ planId, caseId })))
            .onConflictDoNothing();
        }
      }
      return {
        ...updated,
        planIds: finalPlanIds,
        planId: finalPlanIds[0] ?? null,
      };
    });
  }

  async setCaseStatus(
    projectId: string,
    caseId: string,
    status: 'approved' | 'rejected' | 'draft' | 'archived',
  ) {
    await this.getCase(projectId, caseId);
    const [updated] = await this.db.db
      .update(testCases)
      .set({ status, updatedAt: new Date() })
      .where(eq(testCases.id, caseId))
      .returning();
    return updated;
  }

  async bulkApprove(projectId: string, caseIds?: string[]) {
    const conditions = [eq(testCases.projectId, projectId), eq(testCases.status, 'draft')];
    if (caseIds && caseIds.length > 0) {
      conditions.push(inArray(testCases.id, caseIds));
    }
    const updated = await this.db.db
      .update(testCases)
      .set({ status: 'approved', updatedAt: new Date() })
      .where(and(...conditions))
      .returning({ id: testCases.id });
    return { approved: updated.length, ids: updated.map((item) => item.id) };
  }

  async deleteCase(projectId: string, caseId: string) {
    await this.getCase(projectId, caseId);
    await this.db.db.delete(testCases).where(eq(testCases.id, caseId));
  }

  // ---------- Manual test case creation ----------

  async createManualCase(
    projectId: string,
    userId: string,
    input: {
      name: string;
      description?: string;
      method: string;
      path: string;
      scenario?: string;
      request?: Record<string, unknown>;
      assertions?: Array<Record<string, unknown>>;
      variables?: Array<Record<string, unknown>>;
      dataRequirements?: unknown[];
      fixtureIds?: string[];
      tags?: string[];
      scripts?: { pre?: string; post?: string };
      extractions?: Array<Record<string, unknown>>;
      planId?: string;
      planIds?: string[];
    },
  ) {
    const desiredPlanIds = await this.validatePlanIds(
      projectId,
      input.planIds ?? (input.planId ? [input.planId] : []),
    );
    const fixtureIds = input.fixtureIds
      ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
          allowUnapproved: true,
        })
      : [];
    const dataRequirements = normalizeDataRequirements(input.dataRequirements);
    const assertions = input.assertions ?? [{ type: 'status', expected: 200 }];
    const strength = assertionStrength(assertions as unknown as ApiAssertion[]);
    const contentLocale = await this.getProjectContentLocale(projectId);
    const trimmedPath = input.path.trim();
    const path = trimmedPath.startsWith('/') ? trimmedPath : `/${trimmedPath}`;
    const latestModel = await this.systemModel.getLatest(projectId);
    const id = uuidv7();
    return this.db.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(testCases)
        .values({
          id,
          projectId,
          modelId: latestModel?.id ?? null,
          type: 'api',
          name: input.name.trim(),
          description: input.description ?? '',
          method: input.method.trim().toUpperCase(),
          path,
          scenario: input.scenario?.trim() || 'positive',
          request: input.request ?? { pathParams: {}, query: {}, headers: {}, auth: true },
          assertions,
          variables: normalizeCaseVariables(input.variables) as unknown[],
          dataRequirements: dataRequirements as unknown[],
          fixtureIds,
          source: 'human',
          confidence: 1,
          assertionStrength: strength,
          validationReport: { valid: true, warnings: [], errors: [], source: 'manual' },
          status: 'draft',
          taskId: null,
          createdBy: userId,
          version: 1,
          tags: input.tags ?? [],
          scripts: input.scripts ?? {},
          extractions: input.extractions ?? [],
        })
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId: created.id,
        projectId,
        version: created.version,
        snapshot: buildCaseSnapshot(created as unknown as Record<string, unknown>),
        changeSummary:
          contentLocale === 'en-US' ? 'Manually created API test case' : '手动创建接口用例',
        createdBy: userId,
      });
      if (desiredPlanIds.length > 0) {
        await tx
          .insert(testPlanCases)
          .values(desiredPlanIds.map((planId) => ({ planId, caseId: created.id })))
          .onConflictDoNothing();
      }
      return {
        ...created,
        planIds: desiredPlanIds,
        planId: desiredPlanIds[0] ?? null,
      };
    });
  }

  // ---------- Create case (e.g. accepted change-sync new_case proposal) ----------

  async createCase(
    projectId: string,
    userId: string | null,
    input: {
      name: string;
      description?: string;
      method: string;
      path: string;
      scenario: string;
      request: Record<string, unknown>;
      assertions: Array<Record<string, unknown>>;
      variables?: unknown[];
      dataRequirements?: unknown[];
      fixtureIds?: string[];
      tags?: string[];
      scripts?: { pre?: string; post?: string };
      extractions?: Array<Record<string, unknown>>;
      confidence?: number;
      source?: string;
      validationReport?: Record<string, unknown>;
    },
  ) {
    const strength = assertionStrength(input.assertions as unknown as ApiAssertion[]);
    const fixtureIds = input.fixtureIds
      ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
          allowUnapproved: true,
        })
      : [];
    const dataRequirements = normalizeDataRequirements(input.dataRequirements);
    const id = uuidv7();
    const contentLocale = await this.getProjectContentLocale(projectId);
    return this.db.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(testCases)
        .values({
          id,
          projectId,
          modelId: null,
          type: 'api',
          name: input.name,
          description: input.description ?? '',
          method: input.method.toUpperCase(),
          path: input.path,
          scenario: input.scenario,
          request: input.request,
          assertions: input.assertions,
          variables: normalizeCaseVariables(input.variables) as unknown[],
          dataRequirements: dataRequirements as unknown[],
          fixtureIds,
          source: input.source ?? 'ai',
          confidence: Math.max(0, Math.min(1, input.confidence ?? 0.75)),
          assertionStrength: strength,
          validationReport: input.validationReport ?? {
            valid: true,
            warnings: [],
            errors: [],
            source: 'change-sync',
          },
          status: 'draft',
          taskId: null,
          createdBy: userId,
          version: 1,
          tags: input.tags ?? [],
          scripts: input.scripts ?? {},
          extractions: input.extractions ?? [],
        })
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId: created.id,
        projectId,
        version: created.version,
        snapshot: buildCaseSnapshot(created as unknown as Record<string, unknown>),
        changeSummary:
          contentLocale === 'en-US' ? 'New case added by change sync' : '变更同步新增用例',
        createdBy: userId,
      });
      return { ...created, planIds: [], planId: null };
    });
  }

  // ---------- Case versions (immutable history) ----------

  private async ensureBaselineVersion(row: CaseRow): Promise<void> {
    const [existing] = await this.db.db
      .select({ id: testCaseVersions.id })
      .from(testCaseVersions)
      .where(and(eq(testCaseVersions.caseId, row.id), eq(testCaseVersions.version, row.version)))
      .limit(1);
    if (existing) return;
    await this.db.db
      .insert(testCaseVersions)
      .values({
        id: uuidv7(),
        caseId: row.id,
        projectId: row.projectId,
        version: row.version,
        snapshot: buildCaseSnapshot(row as unknown as Record<string, unknown>),
        changeSummary: '基线快照',
        createdBy: row.createdBy ?? null,
      })
      .onConflictDoNothing();
  }

  async listCaseVersions(projectId: string, caseId: string) {
    const row = await this.getCase(projectId, caseId);
    await this.ensureBaselineVersion(row);
    return this.db.db
      .select()
      .from(testCaseVersions)
      .where(eq(testCaseVersions.caseId, caseId))
      .orderBy(desc(testCaseVersions.version));
  }

  async getCaseVersion(projectId: string, caseId: string, version: number) {
    const row = await this.getCase(projectId, caseId);
    await this.ensureBaselineVersion(row);
    const [found] = await this.db.db
      .select()
      .from(testCaseVersions)
      .where(and(eq(testCaseVersions.caseId, caseId), eq(testCaseVersions.version, version)))
      .limit(1);
    if (!found) {
      throw notFound(`Case version ${version} not found`);
    }
    return found;
  }

  async diffCaseVersions(projectId: string, caseId: string, from: number, to: number) {
    const [fromVersion, toVersion] = await Promise.all([
      this.getCaseVersion(projectId, caseId, from),
      this.getCaseVersion(projectId, caseId, to),
    ]);
    const changes: SnapshotDiffEntry[] = diffSnapshots(
      fromVersion.snapshot as Record<string, unknown>,
      toVersion.snapshot as Record<string, unknown>,
    );
    return {
      caseId,
      from,
      to,
      changes,
      summary: summarizeChanges(changes),
    };
  }

  async rollbackCase(projectId: string, caseId: string, targetVersion: number, userId: string) {
    const existing = await this.getCase(projectId, caseId);
    await this.ensureBaselineVersion(existing);
    const target = await this.getCaseVersion(projectId, caseId, targetVersion);
    const snapshot = target.snapshot as Record<string, unknown>;
    const str = (key: string, fallback: string) =>
      typeof snapshot[key] === 'string' ? (snapshot[key] as string) : fallback;
    const num = (key: string, fallback: number) =>
      typeof snapshot[key] === 'number' ? (snapshot[key] as number) : fallback;
    const isUiCase = existing.type === 'ui_web' || existing.type === 'ui_desktop';
    const restoredPlatform = str('platform', existing.platform);
    const updates = {
      name: str('name', existing.name),
      description: str('description', existing.description),
      method: str('method', existing.method).toUpperCase(),
      path: str('path', existing.path),
      scenario: str('scenario', existing.scenario),
      request: (snapshot.request as Record<string, unknown> | null) ?? existing.request,
      assertions: (snapshot.assertions as unknown[] | null) ?? existing.assertions,
      variables: (snapshot.variables as unknown[] | null) ?? existing.variables,
      tags: (snapshot.tags as string[] | null) ?? existing.tags,
      scripts: (snapshot.scripts as { pre?: string; post?: string } | null) ?? existing.scripts,
      extractions:
        (snapshot.extractions as Array<Record<string, unknown>> | null) ?? existing.extractions,
      steps: (snapshot.steps as unknown[] | null) ?? existing.steps,
      platform: restoredPlatform,
      type: isUiCase
        ? restoredPlatform === 'electron' || restoredPlatform === 'windows'
          ? 'ui_desktop'
          : 'ui_web'
        : existing.type,
      confidence: num('confidence', existing.confidence),
      assertionStrength: num('assertionStrength', existing.assertionStrength),
    };
    const newVersion = existing.version + 1;
    const contentLocale = await this.getProjectContentLocale(projectId);
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(testCases)
        .set({ ...updates, version: newVersion, updatedAt: new Date() })
        .where(eq(testCases.id, caseId))
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId,
        projectId,
        version: newVersion,
        snapshot: buildCaseSnapshot(updated as unknown as Record<string, unknown>),
        changeSummary:
          contentLocale === 'en-US'
            ? `Rolled back to v${targetVersion}`
            : `回滚到 v${targetVersion}`,
        createdBy: userId,
      });
      return updated;
    });
  }

  // ---------- Asset export ----------

  async exportAssets(
    projectId: string,
    options: {
      format: 'json' | 'yaml';
      status?: string;
      tag?: string;
      type?: string;
      includeVersions?: boolean;
    },
  ) {
    const [project] = await this.db.db
      .select({ id: projects.id, name: projects.name, description: projects.description })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) {
      throw notFound('Project not found');
    }
    const conditions = [eq(testCases.projectId, projectId)];
    if (options.status) conditions.push(eq(testCases.status, options.status));
    if (options.type) conditions.push(eq(testCases.type, options.type));
    if (options.tag) {
      conditions.push(sql`${testCases.tags} @> ${JSON.stringify([options.tag])}::jsonb`);
    }
    const [cases, plans, suites, dataSets] = await Promise.all([
      this.db.db
        .select()
        .from(testCases)
        .where(and(...conditions))
        .orderBy(desc(testCases.createdAt)),
      this.db.db.select().from(testPlans).where(eq(testPlans.projectId, projectId)),
      this.db.db.select().from(testSuites).where(eq(testSuites.projectId, projectId)),
      this.db.db.select().from(testDataSets).where(eq(testDataSets.projectId, projectId)),
    ]);

    const planLinks = await this.db.db
      .select({ planId: testPlanCases.planId, caseId: testPlanCases.caseId })
      .from(testPlanCases)
      .innerJoin(testPlans, eq(testPlans.id, testPlanCases.planId))
      .where(eq(testPlans.projectId, projectId));
    const planIdsByCase = new Map<string, string[]>();
    const caseIdsByPlan = new Map<string, string[]>();
    for (const link of planLinks) {
      const casePlans = planIdsByCase.get(link.caseId) ?? [];
      casePlans.push(link.planId);
      planIdsByCase.set(link.caseId, casePlans);
      const planCases = caseIdsByPlan.get(link.planId) ?? [];
      planCases.push(link.caseId);
      caseIdsByPlan.set(link.planId, planCases);
    }

    let versionsByCase: Map<string, unknown[]> | undefined;
    if (options.includeVersions) {
      versionsByCase = new Map();
      for (const row of cases) {
        await this.ensureBaselineVersion(row);
      }
      const versions = await this.db.db
        .select()
        .from(testCaseVersions)
        .where(eq(testCaseVersions.projectId, projectId))
        .orderBy(testCaseVersions.version);
      for (const version of versions) {
        const list = versionsByCase.get(version.caseId) ?? [];
        list.push({
          version: version.version,
          snapshot: version.snapshot,
          changeSummary: version.changeSummary,
          createdAt: version.createdAt,
        });
        versionsByCase.set(version.caseId, list);
      }
    }

    const payload = {
      format: 'testmind-assets',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      project,
      testPlans: plans.map((plan) => ({
        ...plan,
        caseIds: caseIdsByPlan.get(plan.id) ?? [],
      })),
      testSuites: suites,
      testDataSets: dataSets,
      testCases: cases.map((row) => ({
        ...row,
        planIds: planIdsByCase.get(row.id) ?? [],
        ...(versionsByCase ? { versions: versionsByCase.get(row.id) ?? [] } : {}),
      })),
    };
    const safeName = project.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '-') || 'project';
    const filename = `testmind-assets-${safeName}-${Date.now()}.${options.format}`;
    const content =
      options.format === 'yaml' ? stringifyYaml(payload) : JSON.stringify(payload, null, 2);
    return {
      filename,
      contentType:
        options.format === 'yaml'
          ? 'application/yaml; charset=utf-8'
          : 'application/json; charset=utf-8',
      content,
    };
  }

  private async runManagedEnvironmentTask(task: TaskRow, modelDetail: SystemModelDetail | null) {
    const locale = await this.resolveTaskLocale(task);
    const prompt = normalizePrompt(task.input.prompt);
    await this.patchTask(task.id, { stage: 'loading_project_context', progress: 15 });

    const [project] = await this.db.db
      .select({
        name: projects.name,
        description: projects.description,
        repoUrl: projects.repoUrl,
        repoBranch: projects.repoBranch,
      })
      .from(projects)
      .where(eq(projects.id, task.projectId))
      .limit(1);
    if (!project) {
      throw new Error('项目不存在');
    }
    const existingEnvs = await this.db.db
      .select({
        name: environments.name,
        kind: environments.kind,
        isolation: environments.isolation,
      })
      .from(environments)
      .where(eq(environments.projectId, task.projectId));
    const approvedDoubles = await this.db.db
      .select({
        id: dependencyDoubles.id,
        name: dependencyDoubles.name,
        slug: dependencyDoubles.slug,
        template: dependencyDoubles.template,
        hosts: dependencyDoubles.hosts,
      })
      .from(dependencyDoubles)
      .where(
        and(
          eq(dependencyDoubles.projectId, task.projectId),
          eq(dependencyDoubles.status, 'approved'),
        ),
      );
    const sourceFiles = selectManagedEnvironmentSourceFiles(modelDetail?.sourceContext ?? []);
    const modelInput = modelDetail
      ? {
          title: modelDetail.title,
          version: modelDetail.apiVersion || String(modelDetail.version),
          summary: modelDetail.summary,
          endpoints: modelDetail.endpoints.slice(0, 60).map((endpoint) => ({
            method: endpoint.method,
            path: endpoint.path,
            summary: endpoint.summary,
            tags: endpoint.tags,
          })),
          flows: modelDetail.flows.slice(0, 20).map((flow) => ({
            name: flow.name,
            description: flow.description,
          })),
        }
      : null;
    const promptInput = {
      project: {
        name: project.name,
        ...(project.description ? { description: project.description } : {}),
        ...(project.repoUrl ? { repoUrl: project.repoUrl } : {}),
        ...(project.repoBranch ? { repoBranch: project.repoBranch } : {}),
      },
      model: modelInput,
      sourceFiles,
      existingEnvironments: existingEnvs.map((env) => ({
        name: env.name,
        kind: env.kind,
        isolation: env.isolation,
      })),
      approvedDoubles: approvedDoubles.map((item) => ({
        id: item.id,
        name: item.name,
        slug: item.slug,
        template: item.template,
        hosts: Array.isArray(item.hosts) ? item.hosts : [],
      })),
      ...(prompt ? { prompt } : {}),
      locale,
    };

    const ai = await this.createTaskGateway(task);
    await this.patchTask(task.id, { stage: 'generating_managed_environment', progress: 35 });
    let draft: ManagedEnvironmentDraft;
    let promptVersion: string;
    if (ai.isFixture || !ai.gateway) {
      draft = generateFixtureManagedEnvironment(promptInput);
      promptVersion = 'fixture-v1';
    } else {
      const messages = buildManagedEnvironmentMessages(promptInput);
      const response = await ai.gateway.completeJson<unknown>({
        messages,
        purpose: 'managed_environment',
        temperature: 0.2,
      });
      draft =
        response.data && typeof response.data === 'object' && !Array.isArray(response.data)
          ? (response.data as ManagedEnvironmentDraft)
          : {};
      promptVersion = PROMPT_VERSIONS.managedEnvironment;
    }
    if (await this.isCancelled(task.id)) return;

    await this.patchTask(task.id, { stage: 'validating_managed_environment', progress: 70 });
    const { blueprint, issues } = normalizeBlueprint(draft.blueprint);
    if (issues.length > 0) {
      throw new Error(`托管环境配置校验失败：${issues.slice(0, 5).join('；')}`);
    }
    if (!blueprint.sut?.image) {
      throw new Error('未生成有效的被测系统镜像（sut.image），请补充提示词后重试');
    }
    if (!blueprint.sut.port) {
      throw new Error('未生成有效的服务端口（sut.port），请补充提示词后重试');
    }
    const isolation: 'ephemeral' | 'hermetic' =
      draft.isolation === 'hermetic' ? 'hermetic' : 'ephemeral';
    const fallbackName =
      locale === 'en-US' ? `${project.name} managed environment` : `${project.name} 托管环境`;
    const baseName =
      typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim() : fallbackName;
    const name = uniqueEnvironmentName(baseName, new Set(existingEnvs.map((env) => env.name)));
    const approvedIds = new Set(approvedDoubles.map((item) => item.id));
    const doubleIds = Array.isArray(draft.doubleIds)
      ? [
          ...new Set(
            draft.doubleIds.filter(
              (item): item is string => typeof item === 'string' && approvedIds.has(item),
            ),
          ),
        ]
      : [];
    const variables = normalizeEnvironmentVariables(draft.variables);
    const rawPolicy =
      draft.dataPolicy && typeof draft.dataPolicy === 'object' && !Array.isArray(draft.dataPolicy)
        ? (draft.dataPolicy as Record<string, unknown>)
        : {};
    const dataPolicy: {
      provisioningMode: 'allow' | 'read_only';
      allowSeedScripts: boolean;
      cleanupDelaySeconds?: number;
    } = {
      provisioningMode: rawPolicy.provisioningMode === 'read_only' ? 'read_only' : 'allow',
      allowSeedScripts: rawPolicy.allowSeedScripts === true,
    };
    if (
      typeof rawPolicy.cleanupDelaySeconds === 'number' &&
      Number.isFinite(rawPolicy.cleanupDelaySeconds)
    ) {
      dataPolicy.cleanupDelaySeconds = Math.max(
        0,
        Math.min(86400, Math.round(rawPolicy.cleanupDelaySeconds)),
      );
    }

    await this.patchTask(task.id, { stage: 'saving_managed_environment', progress: 85 });
    if (await this.isCancelled(task.id)) return;
    const environmentId = uuidv7();
    const [created] = await this.db.db
      .insert(environments)
      .values({
        id: environmentId,
        projectId: task.projectId,
        name,
        baseUrl: '',
        variables,
        dataPolicy,
        kind: 'managed',
        isolation,
        doubles: doubleIds,
        blueprint: blueprint as unknown as Record<string, unknown>,
      })
      .returning();
    if (await this.isCancelled(task.id)) return;
    const summary = typeof draft.summary === 'string' ? draft.summary.trim().slice(0, 1000) : '';
    await this.finishTask(task.id, {
      status: 'succeeded',
      stage: 'completed',
      progress: 100,
      provider: ai.provider,
      model: ai.model,
      promptVersion,
      result: {
        environmentId: created.id,
        environmentName: created.name,
        isolation: created.isolation,
        infra: blueprint.infra ?? [],
        summary,
        provider: ai.provider,
        model: ai.model,
        promptVersion,
      },
      finishedAt: new Date(),
    });
  }
}

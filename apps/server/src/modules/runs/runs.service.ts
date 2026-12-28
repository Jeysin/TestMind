import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type BlockedReason,
  createIterationBuiltins,
  createRunBuiltins,
  type DataTrace,
  normalizeDataPolicy,
  normalizeIsolationFields,
} from '@testmind/core';
import {
  type ExecutionResult,
  executeApiCase,
  type RunnerAssertion,
  type RunnerCase,
  type RunnerExtraction,
  type RunnerVariable,
  renderBuiltinsOnly,
  snapshotForArtifact,
} from '@testmind/runner-api';
import {
  BLOCKED_REASON_CODES,
  ERROR_CODES,
  QUEUE_NAMES,
  type QueueName,
  uuidv7,
} from '@testmind/shared';
import { and, asc, count, desc, eq, getTableColumns, inArray, isNull, ne, or } from 'drizzle-orm';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  dataFixtures,
  defectLinks,
  defects,
  environments,
  fixtureRuns,
  secrets,
  testCases,
  testDataSets,
  testPlanCases,
  testPlans,
  testResults,
  testRuns,
  testSuites,
} from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { QueueService } from '../../infra/queue/queue.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';
import { logger } from '../../logger';
import { buildCaseSnapshot } from '../generation/case-versions';
import { DoublesService } from '../isolation/doubles.service';
import { ManagedEnvironmentService } from '../isolation/managed-environment.service';
import { SystemModelService } from '../system-model/system-model.service';
import { DataFixturesService } from '../test-data/data-fixtures.service';
import { DataLifecycleService } from '../test-data/data-lifecycle.service';
import { DataReadinessService } from '../test-data/data-readiness.service';
import { DataResolverService } from '../test-data/data-resolver.service';
import { type DataFixtureRow, FixtureExecutorService } from '../test-data/fixture-executor.service';
import { UiDesktopExecutorService } from '../ui/ui-desktop-executor.service';
import { type UiExecutionOutcome, UiWebExecutorService } from '../ui/ui-web-executor.service';
import {
  computePlanCoverage,
  evaluatePlanCriteria,
  type PlanEvaluation,
  type PlanPassCriteria,
} from './plan-criteria';
import { compactResultSnapshot } from './result-snapshot';
import {
  type AssertionLike,
  buildBlockedReasonSummary,
  buildFailureReasons,
  computePassRate,
  type EndpointRef,
  endpointKey,
} from './run-stats';

type SuiteRow = typeof testSuites.$inferSelect;
type DataSetRow = typeof testDataSets.$inferSelect;
type RunRow = typeof testRuns.$inferSelect;
type CaseRow = typeof testCases.$inferSelect;

export interface SuiteInput {
  name?: string;
  description?: string;
  type?: 'smoke' | 'regression' | 'custom';
  caseIds?: string[];
  fixtureIds?: string[];
  defaultDataSetId?: string | null;
}

export interface DataSetInput {
  name?: string;
  description?: string;
  rows?: Array<Record<string, unknown>>;
}

export interface CreateRunInput {
  suiteId?: string;
  planId?: string;
  planSnapshot?: Record<string, unknown>;
  caseIds?: string[];
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
  name?: string;
  timeoutMs?: number;
  retries?: number;
  trigger?: string;
}

export interface RunFilters {
  status?: string;
  suiteId?: string;
  planId?: string;
  type?: string;
}

export interface CreatePlanRunInput {
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
  name?: string;
  timeoutMs?: number;
  retries?: number;
}

function toRunnerCase(row: CaseRow): RunnerCase {
  return {
    id: row.id,
    name: row.name,
    method: row.method,
    path: row.path,
    scenario: row.scenario,
    request: (row.request ?? {}) as RunnerCase['request'],
    assertions: (row.assertions ?? []) as RunnerAssertion[],
    variables: (row.variables ?? []) as RunnerVariable[],
    scripts: (row.scripts ?? {}) as { pre?: string; post?: string },
    extractions: (row.extractions ?? []) as unknown as RunnerExtraction[],
  };
}

@Injectable()
export class RunsService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly queue: QueueService,
    private readonly systemModel: SystemModelService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly uiWeb: UiWebExecutorService,
    private readonly uiDesktop: UiDesktopExecutorService,
    private readonly dataFixtures: DataFixturesService,
    private readonly dataReadiness: DataReadinessService,
    private readonly resolver: DataResolverService,
    private readonly fixtureExecutor: FixtureExecutorService,
    private readonly lifecycle: DataLifecycleService,
    private readonly doubles: DoublesService,
    private readonly managedEnv: ManagedEnvironmentService,
  ) {}

  // ---------- Suites ----------

  async listSuites(projectId: string) {
    return this.db.db
      .select()
      .from(testSuites)
      .where(eq(testSuites.projectId, projectId))
      .orderBy(desc(testSuites.updatedAt));
  }

  async getSuite(projectId: string, suiteId: string): Promise<SuiteRow> {
    const [row] = await this.db.db
      .select()
      .from(testSuites)
      .where(and(eq(testSuites.id, suiteId), eq(testSuites.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test suite not found');
    }
    return row;
  }

  private async validateCaseIds(projectId: string, caseIds: string[]): Promise<string[]> {
    const unique = [...new Set(caseIds)];
    if (unique.length === 0) return [];
    const rows = await this.db.db
      .select({ id: testCases.id })
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, unique)));
    const found = new Set(rows.map((row) => row.id));
    const missing = unique.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw validationError({ missing }, `Unknown test case ids: ${missing.join(', ')}`);
    }
    return unique;
  }

  async createSuite(projectId: string, userId: string, input: SuiteInput): Promise<SuiteRow> {
    const caseIds = input.caseIds ? await this.validateCaseIds(projectId, input.caseIds) : [];
    const fixtureIds = input.fixtureIds
      ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
          allowUnapproved: true,
        })
      : [];
    if (input.defaultDataSetId) await this.getDataSet(projectId, input.defaultDataSetId);
    const [created] = await this.db.db
      .insert(testSuites)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name?.trim() || '未命名套件',
        description: input.description ?? '',
        type: input.type ?? 'custom',
        caseIds,
        fixtureIds,
        defaultDataSetId: input.defaultDataSetId ?? null,
        createdBy: userId,
      })
      .returning();
    return created;
  }

  async updateSuite(projectId: string, suiteId: string, input: SuiteInput): Promise<SuiteRow> {
    await this.getSuite(projectId, suiteId);
    const caseIds =
      input.caseIds !== undefined
        ? await this.validateCaseIds(projectId, input.caseIds)
        : undefined;
    const fixtureIds =
      input.fixtureIds !== undefined
        ? await this.dataFixtures.validateFixtureRefs(projectId, input.fixtureIds, {
            allowUnapproved: true,
          })
        : undefined;
    if (input.defaultDataSetId) await this.getDataSet(projectId, input.defaultDataSetId);
    const [updated] = await this.db.db
      .update(testSuites)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || '未命名套件' } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(caseIds !== undefined ? { caseIds } : {}),
        ...(fixtureIds !== undefined ? { fixtureIds } : {}),
        ...(input.defaultDataSetId !== undefined
          ? { defaultDataSetId: input.defaultDataSetId }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(testSuites.id, suiteId))
      .returning();
    return updated;
  }

  async deleteSuite(projectId: string, suiteId: string): Promise<void> {
    await this.getSuite(projectId, suiteId);
    await this.db.db.delete(testSuites).where(eq(testSuites.id, suiteId));
  }

  async runSuite(
    projectId: string,
    userId: string,
    suiteId: string,
    options: {
      environmentId?: string;
      dataSetId?: string;
      fixtureIds?: string[];
      name?: string;
    } = {},
  ) {
    await this.getSuite(projectId, suiteId);
    return this.createRun(projectId, userId, { ...options, suiteId });
  }

  // ---------- Test plan runs ----------

  private async getPlan(projectId: string, planId: string) {
    const [plan] = await this.db.db
      .select()
      .from(testPlans)
      .where(and(eq(testPlans.id, planId), eq(testPlans.projectId, projectId)))
      .limit(1);
    if (!plan) {
      throw notFound('Test plan not found');
    }
    return plan;
  }

  async createPlanRun(
    projectId: string,
    userId: string,
    planId: string,
    options: CreatePlanRunInput = {},
  ): Promise<RunRow> {
    const plan = await this.getPlan(projectId, planId);
    const linkedCases = await this.db.db
      .select({ id: testCases.id })
      .from(testPlanCases)
      .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
      .where(
        and(
          eq(testPlanCases.planId, planId),
          eq(testCases.projectId, projectId),
          eq(testCases.status, 'approved'),
        ),
      )
      .orderBy(asc(testCases.createdAt), asc(testCases.id));
    const caseIds = linkedCases.map((row) => row.id);
    if (caseIds.length === 0) {
      throw validationError(
        undefined,
        '该测试计划下暂无可执行的已确认用例，请先确认用例或通过 AI 生成后采纳',
      );
    }
    const fixtureIds =
      options.fixtureIds !== undefined ? options.fixtureIds : (plan.fixtureIds ?? []);
    const dataSetId = options.dataSetId ?? plan.defaultDataSetId ?? undefined;
    return this.createRun(projectId, userId, {
      caseIds,
      planId: plan.id,
      planSnapshot: {
        id: plan.id,
        name: plan.name,
        riskLevel: plan.riskLevel,
        scope: plan.scope,
        passCriteria: plan.passCriteria,
      },
      fixtureIds,
      ...(options.environmentId ? { environmentId: options.environmentId } : {}),
      ...(dataSetId ? { dataSetId } : {}),
      ...(options.name ? { name: options.name } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.retries !== undefined ? { retries: options.retries } : {}),
      trigger: 'plan',
    });
  }

  async listPlanRuns(
    projectId: string,
    planId: string,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    await this.getPlan(projectId, planId);
    return this.listRuns(projectId, { planId }, page, pageSize, offset);
  }

  // ---------- Data sets ----------

  async listDataSets(projectId: string) {
    return this.db.db
      .select()
      .from(testDataSets)
      .where(eq(testDataSets.projectId, projectId))
      .orderBy(desc(testDataSets.updatedAt));
  }

  async getDataSet(projectId: string, dataSetId: string): Promise<DataSetRow> {
    const [row] = await this.db.db
      .select()
      .from(testDataSets)
      .where(and(eq(testDataSets.id, dataSetId), eq(testDataSets.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test data set not found');
    }
    return row;
  }

  async createDataSet(projectId: string, input: DataSetInput): Promise<DataSetRow> {
    const [created] = await this.db.db
      .insert(testDataSets)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name?.trim() || '未命名数据集',
        description: input.description ?? '',
        rows: input.rows ?? [],
      })
      .returning();
    return created;
  }

  async updateDataSet(projectId: string, dataSetId: string, input: DataSetInput) {
    await this.getDataSet(projectId, dataSetId);
    const [updated] = await this.db.db
      .update(testDataSets)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || '未命名数据集' } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.rows !== undefined ? { rows: input.rows } : {}),
        updatedAt: new Date(),
      })
      .where(eq(testDataSets.id, dataSetId))
      .returning();
    return updated;
  }

  async deleteDataSet(projectId: string, dataSetId: string): Promise<void> {
    await this.getDataSet(projectId, dataSetId);
    await this.db.db.delete(testDataSets).where(eq(testDataSets.id, dataSetId));
  }

  // ---------- Runs ----------

  async createRun(projectId: string, userId: string, input: CreateRunInput): Promise<RunRow> {
    let suite: SuiteRow | null = null;
    let requestedIds = input.caseIds ?? [];
    if (input.suiteId) {
      suite = await this.getSuite(projectId, input.suiteId);
      if (requestedIds.length === 0) requestedIds = suite.caseIds;
    }
    requestedIds = [...new Set(requestedIds)];
    if (requestedIds.length === 0) {
      throw validationError(undefined, 'No test cases selected for this run');
    }
    const caseRows = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, requestedIds)));
    const runnable = new Map(
      caseRows.filter((row) => row.status !== 'archived').map((row) => [row.id, row]),
    );
    const orderedIds = requestedIds.filter((id) => runnable.has(id));
    if (orderedIds.length === 0) {
      throw validationError(
        undefined,
        'No runnable test cases selected (cases may be archived or deleted)',
      );
    }
    const hasUiWeb = orderedIds.some((id) => runnable.get(id)?.type === 'ui_web');
    const hasUiDesktop = orderedIds.some((id) => runnable.get(id)?.type === 'ui_desktop');
    const hasUiCase = hasUiWeb || hasUiDesktop;
    const allUiCases = orderedIds.every((id) => {
      const type = runnable.get(id)?.type;
      return type === 'ui_web' || type === 'ui_desktop';
    });
    const requiresBaseUrl = orderedIds.some((id) => runnable.get(id)?.type !== 'ui_desktop');

    let environment: typeof environments.$inferSelect | undefined;
    if (input.environmentId) {
      [environment] = await this.db.db
        .select()
        .from(environments)
        .where(and(eq(environments.id, input.environmentId), eq(environments.projectId, projectId)))
        .limit(1);
      if (!environment) {
        throw notFound('Environment not found');
      }
    } else {
      [environment] = await this.db.db
        .select()
        .from(environments)
        .where(eq(environments.projectId, projectId))
        .orderBy(asc(environments.createdAt))
        .limit(1);
      if (!environment) {
        throw validationError(
          undefined,
          'No environment configured. Create an environment with a baseUrl first.',
        );
      }
    }
    const createIsolation = normalizeIsolationFields(
      environment as Parameters<typeof normalizeIsolationFields>[0],
    );
    const managedWithPort =
      createIsolation.kind === 'managed' && Boolean(createIsolation.blueprint.sut?.port);
    if (!environment.baseUrl && requiresBaseUrl && !managedWithPort) {
      throw validationError(
        undefined,
        `Environment "${environment.name}" has no baseUrl configured`,
      );
    }

    const requestedFixtureIds =
      input.fixtureIds !== undefined ? input.fixtureIds : (suite?.fixtureIds ?? []);
    const fixtureIds = await this.dataFixtures.validateFixtureRefs(projectId, requestedFixtureIds);
    const policy = normalizeDataPolicy(environment.dataPolicy);
    if (
      policy.provisioningMode === 'read_only' &&
      (fixtureIds.length > 0 ||
        orderedIds.some((id) => (runnable.get(id)?.fixtureIds?.length ?? 0) > 0))
    ) {
      throw new AppError(
        ERROR_CODES.DATA_READINESS_BLOCKED_ENV_READ_ONLY,
        '当前环境为只读模式，禁止使用前置造数夹具运行',
        400,
      );
    }

    let dataSet: DataSetRow | null = null;
    const requestedDataSetId =
      input.dataSetId ?? (suite?.defaultDataSetId ? suite.defaultDataSetId : undefined);
    if (requestedDataSetId) {
      dataSet = await this.getDataSet(projectId, requestedDataSetId);
    }
    const iterations = dataSet && dataSet.rows.length > 0 ? dataSet.rows.length : 1;
    const timeoutMs = input.timeoutMs ?? this.config.runnerTimeoutMs;
    const retries = input.retries ?? 0;

    let readinessSummary = {
      total: orderedIds.length,
      ready: 0,
      needsBinding: 0,
      blocked: 0,
    };
    let resourceKeys: string[] = [];
    try {
      const preflight = await this.dataReadiness.preflight(projectId, {
        caseIds: orderedIds,
        environmentId: environment.id,
        ...(dataSet ? { dataSetId: dataSet.id } : {}),
        fixtureIds,
      });
      readinessSummary = preflight.summary;
      resourceKeys = [
        ...new Set(
          preflight.cases.flatMap((item) =>
            item.requirements
              .map((requirement) => requirement.provider)
              .filter(
                (provider): provider is { type: string; key?: string } =>
                  Boolean(provider) && provider?.type === 'data_resource' && Boolean(provider?.key),
              )
              .map((provider) => provider.key as string),
          ),
        ),
      ];
    } catch {
      // Preflight is advisory for the run snapshot; never block run creation because of it.
    }
    const dataPlan = {
      version: 1,
      environmentId: environment.id,
      dataSetId: dataSet?.id ?? null,
      fixtureIds,
      readinessSummary,
      resourceKeys,
      allowedPolicy: policy.provisioningMode,
    };

    const runId = uuidv7();
    const runType = input.planId ? 'plan' : suite ? 'suite' : allUiCases ? 'ui' : 'adhoc';
    const planSnapshot = input.planSnapshot ?? {};
    const planName =
      typeof planSnapshot.name === 'string' && planSnapshot.name.trim()
        ? planSnapshot.name.trim()
        : '';
    const [run] = await this.db.db
      .insert(testRuns)
      .values({
        id: runId,
        projectId,
        suiteId: suite?.id ?? null,
        planId: input.planId ?? null,
        planSnapshot,
        environmentId: environment.id,
        dataSetId: dataSet?.id ?? null,
        fixtureIds,
        dataPlan,
        caseIds: orderedIds,
        name:
          input.name?.trim() ||
          (planName ? `${planName} 计划执行` : `${suite?.name ?? '自定义用例'} 运行`),
        type: runType,
        trigger: input.trigger ?? 'manual',
        status: 'queued',
        stats: {
          total: orderedIds.length * iterations,
          completed: 0,
          passed: 0,
          failed: 0,
          errors: 0,
          blocked: 0,
          passRate: 0,
          progress: 0,
          durationMs: 0,
          iterations,
          cases: orderedIds.length,
          options: { timeoutMs, retries },
        },
        createdBy: userId,
      })
      .returning();

    const queueName = hasUiDesktop
      ? QUEUE_NAMES.uiDesktop
      : hasUiCase
        ? QUEUE_NAMES.uiWeb
        : QUEUE_NAMES.api;
    await this.scheduleRun(runId, queueName);
    return run;
  }

  async scheduleRun(runId: string, queueName: QueueName = QUEUE_NAMES.api): Promise<void> {
    if (this.config.runnerInProcess) {
      setImmediate(() => {
        void this.executeRun(runId).catch((error) => {
          logger.error({ err: error, runId }, 'in-process api run crashed');
        });
      });
      return;
    }
    const isUiWeb = queueName === QUEUE_NAMES.uiWeb;
    const isUiDesktop = queueName === QUEUE_NAMES.uiDesktop;
    const jobName = isUiDesktop
      ? 'execute-desktop-ui-run'
      : isUiWeb
        ? 'execute-ui-run'
        : 'execute-api-run';
    const jobPrefix = isUiDesktop ? 'desktop-ui' : isUiWeb ? 'ui' : 'api';
    try {
      await this.queue.add(
        queueName,
        jobName,
        { runId },
        {
          jobId: `${jobPrefix}-run-${runId}`,
          attempts: 1,
          removeOnComplete: 500,
          removeOnFail: 1000,
        },
      );
    } catch (error) {
      logger.warn({ err: error, runId }, 'failed to enqueue run; executing in-process');
      setImmediate(() => {
        void this.executeRun(runId).catch((err) => {
          logger.error({ err, runId }, 'fallback run crashed');
        });
      });
    }
  }

  private async loadSecrets(
    projectId: string,
    environmentId: string,
  ): Promise<Record<string, string>> {
    const rows = await this.db.db
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.projectId, projectId),
          or(isNull(secrets.environmentId), eq(secrets.environmentId, environmentId)),
        ),
      );
    const result: Record<string, string> = {};
    const apply = (row: (typeof rows)[number]) => {
      try {
        result[row.key] = this.cipher.decrypt(row.valueEncrypted);
      } catch (error) {
        logger.warn({ err: error, key: row.key }, 'failed to decrypt secret for run');
      }
    };
    for (const row of rows.filter((item) => item.environmentId === null)) apply(row);
    for (const row of rows.filter((item) => item.environmentId === environmentId)) apply(row);
    return result;
  }

  private async isRunCancelled(runId: string): Promise<boolean> {
    const [row] = await this.db.db
      .select({ status: testRuns.status })
      .from(testRuns)
      .where(eq(testRuns.id, runId))
      .limit(1);
    return !row || row.status === 'cancelled';
  }

  private async updateCaseStats(
    row: CaseRow,
    result: ExecutionResult,
    healed = false,
  ): Promise<void> {
    if (result.status === 'blocked') {
      const now = new Date();
      const blockedCount = (row.blockedCount ?? 0) + 1;
      await this.db.db
        .update(testCases)
        .set({
          blockedCount,
          lastRunStatus: 'blocked',
          updatedAt: now,
        })
        .where(eq(testCases.id, row.id));
      row.blockedCount = blockedCount;
      row.lastRunStatus = 'blocked';
      return;
    }
    const runCount = row.runCount + 1;
    const passCount = row.passCount + (result.status === 'passed' ? 1 : 0);
    const avgDurationMs = (row.avgDurationMs * row.runCount + result.durationMs) / runCount;
    const stabilityScore = passCount / runCount;
    const now = new Date();
    const lastVerifiedAt = result.status === 'passed' ? now : row.lastVerifiedAt;
    let healCount = row.healCount;
    let consecutiveHealCount = row.consecutiveHealCount;
    let uiHealthStatus = row.uiHealthStatus;
    let lastHealedAt = row.lastHealedAt;
    const uiStats: Partial<{
      healCount: number;
      consecutiveHealCount: number;
      uiHealthStatus: string;
      lastHealedAt: Date | null;
    }> = {};
    if (row.type === 'ui_web' || row.type === 'ui_desktop') {
      const healedPassed = healed && result.status === 'passed';
      if (healedPassed) {
        healCount += 1;
        consecutiveHealCount += 1;
        lastHealedAt = now;
      } else if (result.status === 'passed') {
        consecutiveHealCount = 0;
      }
      uiHealthStatus =
        consecutiveHealCount >= this.config.uiMaintenanceHealThreshold
          ? 'needs_maintenance'
          : consecutiveHealCount >= this.config.uiFlakyHealThreshold
            ? 'flaky'
            : 'healthy';
      uiStats.healCount = healCount;
      uiStats.consecutiveHealCount = consecutiveHealCount;
      uiStats.uiHealthStatus = uiHealthStatus;
      uiStats.lastHealedAt = lastHealedAt;
    }
    await this.db.db
      .update(testCases)
      .set({
        runCount,
        passCount,
        avgDurationMs,
        stabilityScore,
        lastRunStatus: result.status,
        lastVerifiedAt,
        ...uiStats,
        updatedAt: now,
      })
      .where(eq(testCases.id, row.id));
    row.runCount = runCount;
    row.passCount = passCount;
    row.avgDurationMs = avgDurationMs;
    row.stabilityScore = stabilityScore;
    row.lastRunStatus = result.status;
    row.lastVerifiedAt = lastVerifiedAt;
    if (row.type === 'ui_web' || row.type === 'ui_desktop') {
      row.healCount = healCount;
      row.consecutiveHealCount = consecutiveHealCount;
      row.uiHealthStatus = uiHealthStatus;
      row.lastHealedAt = lastHealedAt;
    }
  }

  async executeRun(runId: string): Promise<void> {
    const [run] = await this.db.db
      .update(testRuns)
      .set({ status: 'running', startedAt: new Date() })
      .where(and(eq(testRuns.id, runId), eq(testRuns.status, 'queued')))
      .returning();
    if (!run) {
      return;
    }

    let latestStats: Record<string, unknown> = (run.stats ?? {}) as Record<string, unknown>;
    const runFixtureRows: DataFixtureRow[] = [];
    const attemptedRunFixtures: DataFixtureRow[] = [];
    const runFixtureOutputs: Record<string, Record<string, string>> = {};
    const runFixtureOutputsFlat: Record<string, string> = {};
    const runFixtureRunIds: Record<string, string> = {};
    const runBuiltins = createRunBuiltins(runId);
    const fixtureWarnings: Array<{
      fixtureId?: string;
      fixtureName?: string;
      phase: string;
      scope: string;
      error: string;
    }> = [];
    let managedSessionId: string | null = null;
    // Managed environments live on private container networks, so the run must be allowed to
    // reach the session-managed SUT even when SSRF_ALLOW_PRIVATE_NETWORK is disabled.
    // Cloud metadata endpoints stay blocked in the runner regardless of this flag.
    let allowPrivateNetworkForRun = this.config.ssrfAllowPrivateNetwork;
    try {
      const [environmentRow] = await this.db.db
        .select()
        .from(environments)
        .where(eq(environments.id, run.environmentId ?? ''))
        .limit(1);
      if (!environmentRow) {
        throw new Error('Environment not found for this run');
      }
      let environment = environmentRow;
      let envFailure: BlockedReason | null = null;
      const isolationFields = normalizeIsolationFields(environmentRow);
      if (isolationFields.kind === 'managed') {
        try {
          const session = await this.managedEnv.startSession({
            projectId: run.projectId,
            environment: environmentRow,
            runId,
            trigger: 'run',
          });
          const endpoints = (session.endpoints ?? {}) as { baseUrl?: string };
          if (session.status === 'running' && endpoints.baseUrl) {
            managedSessionId = session.id;
            allowPrivateNetworkForRun = true;
            environment = { ...environmentRow, baseUrl: endpoints.baseUrl };
          } else {
            envFailure = {
              code: BLOCKED_REASON_CODES.ENV_NOT_READY,
              message: `托管环境启动失败：${session.error || '未知错误'}`,
              suggestion: '检查环境蓝图（镜像、启动命令、健康检查）与容器运行时后重试',
            };
          }
        } catch (error) {
          envFailure = {
            code: BLOCKED_REASON_CODES.ENV_NOT_READY,
            message: `托管环境启动失败：${error instanceof Error ? error.message : String(error)}`,
            suggestion: '检查环境蓝图（镜像、启动命令、健康检查）与容器运行时后重试',
          };
        }
      }
      const secretValues = await this.loadSecrets(run.projectId, environment.id);
      const caseRows = await this.db.db
        .select()
        .from(testCases)
        .where(eq(testCases.projectId, run.projectId));
      const caseById = new Map(caseRows.map((row) => [row.id, { ...row }]));
      const orderedCases = run.caseIds
        .map((id) => caseById.get(id))
        .filter((row): row is CaseRow => Boolean(row));
      if (orderedCases.length === 0) {
        throw new Error('No test cases found for this run');
      }

      let dataSet: DataSetRow | null = null;
      if (run.dataSetId) {
        const [found] = await this.db.db
          .select()
          .from(testDataSets)
          .where(eq(testDataSets.id, run.dataSetId))
          .limit(1);
        dataSet = found ?? null;
      }
      const iterationRows: Array<Record<string, unknown> | undefined> =
        dataSet && dataSet.rows.length > 0 ? dataSet.rows : [undefined];

      const modelDetail = await this.systemModel.getLatest(run.projectId);
      const endpointRefs: EndpointRef[] = (modelDetail?.endpoints ?? []).map((endpoint) => ({
        method: endpoint.method,
        path: endpoint.path,
      }));
      const highRiskEndpointKeys = new Set(
        (modelDetail?.endpoints ?? [])
          .filter((endpoint) => endpoint.riskLevel === 'high')
          .map((endpoint) => endpointKey(endpoint.method, endpoint.path)),
      );
      const planSnapshot = (run.planSnapshot ?? {}) as {
        name?: string;
        scope?: { endpoints?: string[]; excluded?: string[] };
        passCriteria?: PlanPassCriteria;
      };

      const options = ((latestStats.options as
        | { timeoutMs?: number; retries?: number }
        | undefined) ?? {}) as {
        timeoutMs?: number;
        retries?: number;
      };
      const timeoutMs = options.timeoutMs ?? this.config.runnerTimeoutMs;
      const retries = options.retries ?? 0;
      const total = orderedCases.length * iterationRows.length;
      const policy = normalizeDataPolicy(environment.dataPolicy);
      const rawCleanupDelay = Number(
        (environment.dataPolicy as Record<string, unknown> | null)?.cleanupDelaySeconds,
      );
      const cleanupDelaySeconds =
        Number.isFinite(rawCleanupDelay) && rawCleanupDelay >= 0 ? rawCleanupDelay : 30;

      let completed = 0;
      let passed = 0;
      let failed = 0;
      let errors = 0;
      let blocked = 0;
      let totalDuration = 0;
      let cancelled = false;
      let highRiskFailures = 0;
      const executedEndpoints: EndpointRef[] = [];
      const failureEntries: Array<{ assertionResults?: AssertionLike[]; error?: string | null }> =
        [];
      const blockedCaseMap = new Map<string, { caseId: string; name: string; reason: string }>();
      const blockedReasonEntries: Array<{ code?: string; message?: string }> = [];
      const resourceCache = new Map<
        string,
        Promise<{
          value: string;
          maskedValue: string;
          durationMs: number;
          sensitive: boolean;
        }>
      >();
      const allFixtures = await this.db.db
        .select()
        .from(dataFixtures)
        .where(eq(dataFixtures.projectId, run.projectId));
      const fixtureById = new Map(allFixtures.map((row) => [row.id, row]));
      const runFixtureIds = [...new Set(run.fixtureIds ?? [])];
      for (const fixtureId of runFixtureIds) {
        const found = fixtureById.get(fixtureId);
        if (found) runFixtureRows.push(found);
      }
      const missingRunFixtureIds = runFixtureIds.filter((id) => !fixtureById.has(id));
      let runFixtureFailureReason: BlockedReason | null = envFailure;
      if (!runFixtureFailureReason && missingRunFixtureIds.length > 0) {
        runFixtureFailureReason = {
          code: BLOCKED_REASON_CODES.SETUP_FAILED,
          message: `运行级前置夹具不存在或已删除：${missingRunFixtureIds.join(', ')}`,
          suggestion: '检查运行绑定的前置造数夹具配置',
        };
      }
      if (
        !runFixtureFailureReason &&
        policy.provisioningMode === 'read_only' &&
        runFixtureRows.length > 0
      ) {
        runFixtureFailureReason = {
          code: BLOCKED_REASON_CODES.READ_ONLY_ENVIRONMENT,
          message: '当前环境为只读模式，禁止执行前置造数夹具',
          suggestion: '切换环境或移除运行级前置夹具',
        };
      }
      if (!runFixtureFailureReason) {
        for (const fixture of runFixtureRows) {
          if (fixture.status !== 'approved') {
            runFixtureFailureReason = {
              code:
                fixture.status === 'archived'
                  ? BLOCKED_REASON_CODES.FIXTURE_ARCHIVED
                  : BLOCKED_REASON_CODES.FIXTURE_NOT_APPROVED,
              message: `运行级前置夹具「${fixture.name}」${fixture.status === 'archived' ? '已归档' : '尚未批准'}`,
              fixtureId: fixture.id,
              suggestion: '请批准或更换前置夹具后重试',
            };
            break;
          }
          attemptedRunFixtures.push(fixture);
          const outcome = await this.fixtureExecutor.execute({
            fixture,
            phase: 'setup',
            scope: 'run',
            context: {
              projectId: run.projectId,
              environment,
              secrets: secretValues,
              variables: { ...(environment.variables ?? {}), ...runFixtureOutputsFlat },
              builtins: runBuiltins,
              timeoutMs,
              retries,
              allowPrivateNetwork: allowPrivateNetworkForRun,
              actorId: run.createdBy,
              shouldCancel: () => this.isRunCancelled(runId),
            },
            runId,
          });
          if (outcome.status !== 'passed') {
            runFixtureFailureReason = {
              code: BLOCKED_REASON_CODES.SETUP_FAILED,
              message: `运行级前置夹具「${fixture.name}」执行失败：${outcome.error ?? '未知错误'}`,
              fixtureId: fixture.id,
              suggestion: '查看前置造数执行证据并修复夹具步骤',
            };
            break;
          }
          runFixtureOutputs[fixture.id] = outcome.extracted;
          Object.assign(runFixtureOutputsFlat, outcome.extracted);
          if (outcome.fixtureRunId) runFixtureRunIds[fixture.id] = outcome.fixtureRunId;
        }
      }

      const makeBlockedResult = (reason: BlockedReason): ExecutionResult => ({
        status: 'blocked',
        durationMs: 0,
        request: {},
        response: null,
        assertions: [],
        error: reason.message,
        blockedReason: {
          code: String(reason.code),
          message: reason.message,
          ...(reason.variable ? { variable: reason.variable } : {}),
        },
        extractedVariables: {},
      });

      for (let iteration = 0; iteration < iterationRows.length; iteration += 1) {
        const iterationBuiltins = createIterationBuiltins(runId, iteration);
        const rawRow = iterationRows[iteration];
        const datasetRow =
          rawRow === undefined
            ? undefined
            : (renderBuiltinsOnly(rawRow, iterationBuiltins) as Record<string, unknown>);
        const sharedVariables: Record<string, string> = {};
        for (const testCase of orderedCases) {
          if (await this.isRunCancelled(runId)) {
            cancelled = true;
            break;
          }
          const resultId = uuidv7();
          let caseBlockedReason: BlockedReason | null = runFixtureFailureReason;
          let dataTrace: DataTrace = { requirements: [], unresolved: [] };
          let result: ExecutionResult | null = null;
          let uiOutcome: UiExecutionOutcome | null = null;
          const attemptedCaseFixtures: Array<{
            fixture: DataFixtureRow;
            output: Record<string, string>;
          }> = [];
          const caseFixtureOutputs: Record<string, Record<string, string>> = {};
          const caseFixtureOutputsFlat: Record<string, string> = {};
          const caseFixtureRunIds: Record<string, string> = {};
          const fixtureScopes: Record<string, string> = {};
          for (const fixture of runFixtureRows) {
            fixtureScopes[fixture.id] = 'run';
          }
          const fixtureOutputsAll: Record<string, Record<string, string>> = {
            ...runFixtureOutputs,
          };
          const fixtureRunIdsAll: Record<string, string> = { ...runFixtureRunIds };

          if (!caseBlockedReason && (testCase.fixtureIds ?? []).length > 0) {
            const baseVariables = {
              ...(environment.variables ?? {}),
              ...runFixtureOutputsFlat,
              ...sharedVariables,
            };
            for (const fixtureId of testCase.fixtureIds ?? []) {
              const fixture = fixtureById.get(fixtureId);
              if (!fixture) {
                caseBlockedReason = {
                  code: BLOCKED_REASON_CODES.SETUP_FAILED,
                  message: `用例级前置夹具不存在或已删除：${fixtureId}`,
                  fixtureId,
                  suggestion: '检查并更新用例绑定的前置夹具',
                };
                break;
              }
              if (fixture.status !== 'approved') {
                caseBlockedReason = {
                  code:
                    fixture.status === 'archived'
                      ? BLOCKED_REASON_CODES.FIXTURE_ARCHIVED
                      : BLOCKED_REASON_CODES.FIXTURE_NOT_APPROVED,
                  message: `用例级前置夹具「${fixture.name}」${fixture.status === 'archived' ? '已归档' : '尚未批准'}`,
                  fixtureId: fixture.id,
                  suggestion: '请批准或更换前置夹具后重试',
                };
                break;
              }
              const outcome = await this.fixtureExecutor.execute({
                fixture,
                phase: 'setup',
                scope: 'case',
                context: {
                  projectId: run.projectId,
                  environment,
                  secrets: secretValues,
                  variables: { ...baseVariables, ...caseFixtureOutputsFlat },
                  datasetRow,
                  builtins: iterationBuiltins,
                  timeoutMs,
                  retries,
                  allowPrivateNetwork: allowPrivateNetworkForRun,
                  actorId: run.createdBy,
                  shouldCancel: () => this.isRunCancelled(runId),
                },
                runId,
                resultId,
              });
              attemptedCaseFixtures.push({ fixture, output: outcome.extracted });
              caseFixtureOutputs[fixture.id] = outcome.extracted;
              fixtureOutputsAll[fixture.id] = outcome.extracted;
              Object.assign(caseFixtureOutputsFlat, outcome.extracted);
              if (outcome.fixtureRunId) {
                caseFixtureRunIds[fixture.id] = outcome.fixtureRunId;
                fixtureRunIdsAll[fixture.id] = outcome.fixtureRunId;
              }
              fixtureScopes[fixture.id] = 'case';
              if (outcome.status !== 'passed') {
                caseBlockedReason = {
                  code: BLOCKED_REASON_CODES.SETUP_FAILED,
                  message: `用例级前置夹具「${fixture.name}」执行失败：${outcome.error ?? '未知错误'}`,
                  fixtureId: fixture.id,
                  suggestion: '查看前置造数执行证据并修复夹具步骤',
                };
                break;
              }
            }
          }

          if (!caseBlockedReason) {
            const isUiCase = testCase.type === 'ui_web' || testCase.type === 'ui_desktop';
            const uiRequestMeta = (testCase.request ?? {}) as Record<string, unknown>;
            const uiCaseVariables =
              isUiCase &&
              uiRequestMeta.variables &&
              typeof uiRequestMeta.variables === 'object' &&
              !Array.isArray(uiRequestMeta.variables)
                ? Object.entries(uiRequestMeta.variables as Record<string, unknown>).map(
                    ([name, value]) => ({
                      name,
                      example: String(value ?? ''),
                    }),
                  )
                : null;
            const uiBindings =
              isUiCase &&
              uiRequestMeta.variableBindings &&
              typeof uiRequestMeta.variableBindings === 'object' &&
              !Array.isArray(uiRequestMeta.variableBindings)
                ? (uiRequestMeta.variableBindings as Record<string, unknown>)
                : {};
            const resolverVariables = uiCaseVariables
              ? uiCaseVariables.map((item) => ({
                  ...item,
                  ...(uiBindings[item.name] ? { binding: uiBindings[item.name] } : {}),
                }))
              : testCase.variables;
            const resolved = await this.resolver.resolveCaseData({
              projectId: run.projectId,
              environment,
              caseRow: {
                ...testCase,
                variables: resolverVariables,
                dataRequirements: testCase.dataRequirements,
                fixtureIds: testCase.fixtureIds ?? [],
              },
              extraVariables: {
                ...sharedVariables,
                ...runFixtureOutputsFlat,
                ...caseFixtureOutputsFlat,
              },
              fixtureOutputs: fixtureOutputsAll,
              fixtureScopes,
              fixtureRunIds: fixtureRunIdsAll,
              datasetRow,
              builtins: iterationBuiltins,
              secrets: secretValues,
              allowPrivateNetwork: allowPrivateNetworkForRun,
              resourceCache,
              doubleExtractor: async (binding) => {
                if (managedSessionId) {
                  await this.managedEnv.flushSpool(managedSessionId).catch(() => undefined);
                }
                return this.doubles.extractValue({
                  projectId: run.projectId,
                  binding,
                  runId,
                  ...(run.startedAt ? { runStartedAt: run.startedAt } : {}),
                });
              },
            });
            dataTrace = resolved.trace;
            if (resolved.blockedReason) {
              caseBlockedReason = resolved.blockedReason;
            } else if (testCase.type === 'ui_web' || testCase.type === 'ui_desktop') {
              const uiExtraVariables = {
                ...sharedVariables,
                ...runFixtureOutputsFlat,
                ...caseFixtureOutputsFlat,
              };
              uiOutcome =
                testCase.type === 'ui_desktop'
                  ? await this.uiDesktop.executeCase({
                      projectId: run.projectId,
                      runId,
                      resultId,
                      caseRow: testCase,
                      environment,
                      userId: run.createdBy,
                      extraVariables: uiExtraVariables,
                      explicitVariables: resolved.explicitVariables,
                      builtins: iterationBuiltins,
                    })
                  : await this.uiWeb.executeCase({
                      projectId: run.projectId,
                      runId,
                      resultId,
                      caseRow: testCase,
                      environment,
                      userId: run.createdBy,
                      extraVariables: uiExtraVariables,
                      explicitVariables: resolved.explicitVariables,
                      builtins: iterationBuiltins,
                    });
              if (uiOutcome.status === 'blocked') {
                caseBlockedReason = {
                  code: uiOutcome.blockedReason?.code ?? BLOCKED_REASON_CODES.UNRESOLVED_VARIABLE,
                  message:
                    uiOutcome.blockedReason?.message ?? uiOutcome.error ?? 'UI 用例测试数据未解析',
                  ...(uiOutcome.blockedReason?.variable
                    ? { variable: uiOutcome.blockedReason.variable }
                    : {}),
                };
              } else {
                result = {
                  status: uiOutcome.status,
                  durationMs: uiOutcome.durationMs,
                  request: uiOutcome.request,
                  response: uiOutcome.response as unknown as ExecutionResult['response'],
                  assertions: uiOutcome.assertions as unknown as ExecutionResult['assertions'],
                  ...(uiOutcome.error ? { error: uiOutcome.error } : {}),
                  extractedVariables: {},
                };
              }
            } else {
              const rendered = await executeApiCase({
                case: toRunnerCase(testCase),
                environment: {
                  baseUrl: environment.baseUrl,
                  variables: environment.variables ?? {},
                },
                secrets: secretValues,
                datasetRow,
                extraVariables: {
                  ...sharedVariables,
                  ...runFixtureOutputsFlat,
                  ...caseFixtureOutputsFlat,
                },
                explicitVariables: resolved.explicitVariables,
                builtins: iterationBuiltins,
                timeoutMs,
                retries,
                allowPrivateNetwork: allowPrivateNetworkForRun,
              });
              if (rendered.status === 'blocked') {
                caseBlockedReason = {
                  code: rendered.blockedReason?.code ?? BLOCKED_REASON_CODES.UNRESOLVED_VARIABLE,
                  message: rendered.blockedReason?.message ?? rendered.error ?? '测试数据未解析',
                  ...(rendered.blockedReason?.variable
                    ? { variable: rendered.blockedReason.variable }
                    : {}),
                  suggestion: '检查模板引用的变量是否已声明并绑定数据来源',
                };
                if (
                  rendered.blockedReason?.variable &&
                  !dataTrace.unresolved.includes(rendered.blockedReason.variable)
                ) {
                  dataTrace.unresolved.push(rendered.blockedReason.variable);
                }
              } else {
                result = rendered;
              }
            }
          }

          if (caseBlockedReason) {
            result = makeBlockedResult(caseBlockedReason);
            blockedCaseMap.set(testCase.id, {
              caseId: testCase.id,
              name: testCase.name,
              reason: caseBlockedReason.message,
            });
            blockedReasonEntries.push({
              code: String(caseBlockedReason.code),
              message: caseBlockedReason.message,
            });
          }
          if (!result) {
            result = {
              status: 'error',
              durationMs: 0,
              request: {},
              response: null,
              assertions: [],
              error: '执行器未返回结果',
              extractedVariables: {},
            };
          }
          // The run or its project may have been deleted/cancelled while the case was executing;
          // stop before uploading artifacts or writing result rows for a removed project.
          if (await this.isRunCancelled(runId)) {
            cancelled = true;
            break;
          }

          completed += 1;
          totalDuration += result.durationMs;
          if (result.status === 'passed') passed += 1;
          else if (result.status === 'failed') failed += 1;
          else if (result.status === 'blocked') blocked += 1;
          else errors += 1;
          if (result.status !== 'blocked') {
            executedEndpoints.push({ method: testCase.method, path: testCase.path });
          }
          if (result.status === 'failed' || result.status === 'error') {
            failureEntries.push({
              assertionResults: result.assertions as AssertionLike[],
              error: result.error ?? null,
            });
            if (highRiskEndpointKeys.has(endpointKey(testCase.method, testCase.path))) {
              highRiskFailures += 1;
            }
          }
          Object.assign(sharedVariables, result.extractedVariables ?? {});
          const storedBlockedReason =
            result.status === 'blocked'
              ? (caseBlockedReason ?? {
                  code: result.blockedReason?.code ?? BLOCKED_REASON_CODES.UNRESOLVED_VARIABLE,
                  message: result.error ?? '测试数据未就绪',
                  ...(result.blockedReason?.variable
                    ? { variable: result.blockedReason.variable }
                    : {}),
                })
              : null;

          const artifacts: Record<string, unknown> = { ...(uiOutcome?.artifacts ?? {}) };
          try {
            const key = `projects/${run.projectId}/runs/${runId}/results/${resultId}.json`;
            await this.storage.put(
              key,
              JSON.stringify(snapshotForArtifact(result)),
              'application/json',
            );
            artifacts.snapshotKey = key;
          } catch (error) {
            logger.warn({ err: error, runId, resultId }, 'failed to upload run artifact');
            artifacts.snapshotError = error instanceof Error ? error.message : String(error);
          }

          const artifactKey =
            typeof artifacts.snapshotKey === 'string' ? artifacts.snapshotKey : undefined;
          await this.db.db.insert(testResults).values({
            id: resultId,
            runId,
            projectId: run.projectId,
            caseId: testCase.id,
            caseVersion: testCase.version,
            caseSnapshot: buildCaseSnapshot(testCase as unknown as Record<string, unknown>),
            iteration,
            status: result.status,
            durationMs: result.durationMs,
            requestSnapshot: compactResultSnapshot(result.request, artifactKey),
            responseSnapshot: compactResultSnapshot(result.response ?? {}, artifactKey),
            assertionResults: result.assertions as unknown[],
            error: result.error ?? null,
            blockedReason: storedBlockedReason
              ? (storedBlockedReason as unknown as Record<string, unknown>)
              : null,
            dataTrace: dataTrace as unknown as Record<string, unknown>,
            artifacts,
            healed: uiOutcome?.healed ?? false,
            healRecords: (uiOutcome?.healRecords ?? []) as unknown[],
          });

          await this.updateCaseStats(testCase, result, uiOutcome?.healed ?? false);

          // case-level teardown (best effort; failures schedule cleanup jobs and warnings)
          for (const attempted of [...attemptedCaseFixtures].reverse()) {
            const teardownOutcome = await this.fixtureExecutor.execute({
              fixture: attempted.fixture,
              phase: 'teardown',
              scope: 'case',
              context: {
                projectId: run.projectId,
                environment,
                secrets: secretValues,
                variables: {
                  ...(environment.variables ?? {}),
                  ...runFixtureOutputsFlat,
                  ...sharedVariables,
                  ...caseFixtureOutputsFlat,
                  ...attempted.output,
                },
                datasetRow,
                builtins: iterationBuiltins,
                timeoutMs,
                retries,
                allowPrivateNetwork: allowPrivateNetworkForRun,
                actorId: run.createdBy,
              },
              runId,
              resultId,
            });
            if (teardownOutcome.status !== 'passed') {
              fixtureWarnings.push({
                fixtureId: attempted.fixture.id,
                fixtureName: attempted.fixture.name,
                phase: 'teardown',
                scope: 'case',
                error: teardownOutcome.error ?? '清理失败',
              });
              try {
                await this.lifecycle.scheduleCleanup({
                  projectId: run.projectId,
                  environmentId: environment.id,
                  runId,
                  fixtureId: attempted.fixture.id,
                  resultId,
                  scope: 'case',
                  variables: {
                    ...runFixtureOutputsFlat,
                    ...sharedVariables,
                    ...caseFixtureOutputsFlat,
                    ...attempted.output,
                  },
                  builtins: iterationBuiltins,
                  delaySeconds: cleanupDelaySeconds,
                });
              } catch (error) {
                logger.warn(
                  { err: error, runId, fixtureId: attempted.fixture.id },
                  'failed to schedule cleanup',
                );
              }
            }
          }

          latestStats = {
            ...latestStats,
            total,
            completed,
            passed,
            failed,
            errors,
            blocked,
            blockedReasons: buildBlockedReasonSummary(blockedReasonEntries),
            passRate: computePassRate(passed, completed, blocked),
            progress: total > 0 ? Math.round((completed / total) * 100) : 100,
            durationMs: totalDuration,
            iterations: iterationRows.length,
            cases: orderedCases.length,
            options: { timeoutMs, retries },
          };
          await this.db.db
            .update(testRuns)
            .set({ stats: latestStats })
            .where(eq(testRuns.id, runId));
        }
        if (cancelled) break;
      }

      // run-level teardown (always attempted, even after failures/cancel)
      for (const fixture of [...attemptedRunFixtures].reverse()) {
        try {
          const teardownOutcome = await this.fixtureExecutor.execute({
            fixture,
            phase: 'teardown',
            scope: 'run',
            context: {
              projectId: run.projectId,
              environment,
              secrets: secretValues,
              variables: {
                ...(environment.variables ?? {}),
                ...runFixtureOutputsFlat,
              },
              builtins: runBuiltins,
              timeoutMs,
              retries,
              allowPrivateNetwork: allowPrivateNetworkForRun,
              actorId: run.createdBy,
            },
            runId,
          });
          if (teardownOutcome.status !== 'passed') {
            fixtureWarnings.push({
              fixtureId: fixture.id,
              fixtureName: fixture.name,
              phase: 'teardown',
              scope: 'run',
              error: teardownOutcome.error ?? '清理失败',
            });
            await this.lifecycle
              .scheduleCleanup({
                projectId: run.projectId,
                environmentId: environment.id,
                runId,
                fixtureId: fixture.id,
                scope: 'run',
                variables: runFixtureOutputsFlat,
                builtins: runBuiltins,
                delaySeconds: cleanupDelaySeconds,
              })
              .catch((error) => {
                logger.warn(
                  { err: error, runId, fixtureId: fixture.id },
                  'failed to schedule cleanup',
                );
              });
          }
        } catch (error) {
          logger.warn({ err: error, runId, fixtureId: fixture.id }, 'run-level teardown failed');
          fixtureWarnings.push({
            fixtureId: fixture.id,
            fixtureName: fixture.name,
            phase: 'teardown',
            scope: 'run',
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const coverage = computePlanCoverage(executedEndpoints, planSnapshot.scope, endpointRefs);
      const failureReasons = buildFailureReasons(failureEntries);
      const blockedCases = [...blockedCaseMap.values()];
      let finalStatus: 'succeeded' | 'failed' | 'cancelled' | 'blocked';
      let runError: string | null = null;
      if (cancelled) {
        finalStatus = 'cancelled';
        runError = 'Cancelled by user';
      } else if (completed === 0) {
        finalStatus = 'failed';
        runError = 'No cases were executed';
      } else if (failed > 0 || errors > 0) {
        finalStatus = 'failed';
      } else if (passed === 0 && blocked > 0) {
        finalStatus = 'blocked';
      } else {
        finalStatus = 'succeeded';
      }
      const finalPassRate = computePassRate(passed, completed, blocked);
      const planEvaluation: PlanEvaluation | null = planSnapshot.passCriteria
        ? evaluatePlanCriteria({
            criteria: planSnapshot.passCriteria,
            completed,
            passRate: finalPassRate,
            coverage,
            highRiskFailures,
            cancelled,
            blocked,
            blockedCases,
          })
        : null;
      const finalStats = {
        ...latestStats,
        total,
        completed,
        passed,
        failed,
        errors,
        blocked,
        blockedReasons: buildBlockedReasonSummary(blockedReasonEntries),
        blockedCases,
        passRate: finalPassRate,
        progress: cancelled ? (total > 0 ? Math.round((completed / total) * 100) : 0) : 100,
        durationMs: totalDuration,
        iterations: iterationRows.length,
        cases: orderedCases.length,
        endpointCoverage: coverage,
        failureReasons,
        ...(fixtureWarnings.length > 0 ? { fixtureWarnings } : {}),
        ...(planEvaluation ? { planEvaluation } : {}),
        finishedAt: new Date().toISOString(),
      };
      latestStats = finalStats;

      if (cancelled) {
        await this.db.db
          .update(testRuns)
          .set({ status: 'cancelled', stats: finalStats, error: runError, finishedAt: new Date() })
          .where(eq(testRuns.id, runId));
      } else {
        const updated = await this.db.db
          .update(testRuns)
          .set({ status: finalStatus, stats: finalStats, error: runError, finishedAt: new Date() })
          .where(and(eq(testRuns.id, runId), ne(testRuns.status, 'cancelled')))
          .returning({ id: testRuns.id });
        if (updated.length === 0) {
          await this.db.db
            .update(testRuns)
            .set({ stats: finalStats, finishedAt: new Date() })
            .where(eq(testRuns.id, runId));
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn({ err: error, runId }, 'api run failed');
      // Best-effort run-level teardown on unexpected errors.
      if (attemptedRunFixtures.length > 0 && run.environmentId) {
        const [envRow] = await this.db.db
          .select()
          .from(environments)
          .where(eq(environments.id, run.environmentId))
          .limit(1);
        if (envRow) {
          const secretsForCleanup = await this.loadSecrets(run.projectId, envRow.id).catch(
            () => ({}),
          );
          for (const fixture of [...attemptedRunFixtures].reverse()) {
            await this.fixtureExecutor
              .execute({
                fixture,
                phase: 'teardown',
                scope: 'run',
                context: {
                  projectId: run.projectId,
                  environment: envRow,
                  secrets: secretsForCleanup,
                  variables: { ...(envRow.variables ?? {}), ...runFixtureOutputsFlat },
                  builtins: runBuiltins,
                  timeoutMs: Number(
                    (latestStats.options as { timeoutMs?: number } | undefined)?.timeoutMs ??
                      this.config.runnerTimeoutMs,
                  ),
                  retries: 0,
                  allowPrivateNetwork: allowPrivateNetworkForRun,
                },
                runId,
              })
              .catch((teardownError) => {
                logger.warn({ err: teardownError, runId }, 'best-effort teardown failed');
              });
          }
        }
      }
      const snapshot = (run.planSnapshot ?? {}) as { passCriteria?: PlanPassCriteria };
      const planEvaluation = snapshot.passCriteria
        ? evaluatePlanCriteria({
            criteria: snapshot.passCriteria,
            completed: Number(latestStats.completed ?? 0),
            passRate: Number(latestStats.passRate ?? 0),
            coverage: { covered: 0, total: 0, ratio: 0 },
            highRiskFailures: 0,
            blocked: Number(latestStats.blocked ?? 0),
            blockedCases: Array.isArray(latestStats.blockedCases)
              ? (latestStats.blockedCases as Array<{
                  caseId: string;
                  name: string;
                  reason: string;
                }>)
              : [],
          })
        : undefined;
      await this.db.db
        .update(testRuns)
        .set({
          status: 'failed',
          error: message,
          stats: {
            ...latestStats,
            ...(planEvaluation ? { planEvaluation } : {}),
            progress: 100,
            finishedAt: new Date().toISOString(),
          },
          finishedAt: new Date(),
        })
        .where(and(eq(testRuns.id, runId), ne(testRuns.status, 'cancelled')));
    } finally {
      if (managedSessionId) {
        await this.managedEnv
          .stopSession(run.projectId, managedSessionId, { skipFetch: true })
          .catch((error) => {
            logger.warn(
              { err: error, runId, managedSessionId },
              'failed to stop managed environment session',
            );
          });
      }
    }
  }

  async listRuns(
    projectId: string,
    filters: RunFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(testRuns.projectId, projectId)];
    if (filters.status) conditions.push(eq(testRuns.status, filters.status));
    if (filters.suiteId) conditions.push(eq(testRuns.suiteId, filters.suiteId));
    if (filters.planId) conditions.push(eq(testRuns.planId, filters.planId));
    if (filters.type) conditions.push(eq(testRuns.type, filters.type));
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testRuns).where(where);
    const items = await this.db.db
      .select({
        ...getTableColumns(testRuns),
        suiteName: testSuites.name,
        planName: testPlans.name,
        environmentName: environments.name,
        dataSetName: testDataSets.name,
      })
      .from(testRuns)
      .leftJoin(testSuites, eq(testRuns.suiteId, testSuites.id))
      .leftJoin(testPlans, eq(testRuns.planId, testPlans.id))
      .leftJoin(environments, eq(testRuns.environmentId, environments.id))
      .leftJoin(testDataSets, eq(testRuns.dataSetId, testDataSets.id))
      .where(where)
      .orderBy(desc(testRuns.createdAt))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async getRun(projectId: string, runId: string): Promise<RunRow> {
    const [row] = await this.db.db
      .select()
      .from(testRuns)
      .where(and(eq(testRuns.id, runId), eq(testRuns.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test run not found');
    }
    return row;
  }

  async getRunDetail(projectId: string, runId: string) {
    const [row] = await this.db.db
      .select({
        ...getTableColumns(testRuns),
        suiteName: testSuites.name,
        planName: testPlans.name,
        environmentName: environments.name,
        environmentBaseUrl: environments.baseUrl,
        dataSetName: testDataSets.name,
      })
      .from(testRuns)
      .leftJoin(testSuites, eq(testRuns.suiteId, testSuites.id))
      .leftJoin(testPlans, eq(testRuns.planId, testPlans.id))
      .leftJoin(environments, eq(testRuns.environmentId, environments.id))
      .leftJoin(testDataSets, eq(testRuns.dataSetId, testDataSets.id))
      .where(and(eq(testRuns.id, runId), eq(testRuns.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test run not found');
    }
    return row;
  }

  async cancelRun(projectId: string, runId: string) {
    const run = await this.getRun(projectId, runId);
    if (['succeeded', 'failed', 'cancelled', 'blocked'].includes(run.status)) {
      return run;
    }
    const [updated] = await this.db.db
      .update(testRuns)
      .set({
        status: 'cancelled',
        error: 'Cancelled by user',
        finishedAt: run.status === 'queued' ? new Date() : run.finishedAt,
      })
      .where(eq(testRuns.id, runId))
      .returning();
    return updated;
  }

  async retryRun(projectId: string, userId: string, runId: string) {
    const run = await this.getRun(projectId, runId);
    if (['queued', 'running'].includes(run.status)) {
      throw conflict('Run is still in progress');
    }
    const latestPlan = run.planId
      ? await this.getPlan(projectId, run.planId).catch(() => null)
      : null;
    const planSnapshot = latestPlan
      ? {
          id: latestPlan.id,
          name: latestPlan.name,
          riskLevel: latestPlan.riskLevel,
          scope: latestPlan.scope,
          passCriteria: latestPlan.passCriteria,
        }
      : run.planSnapshot;
    const options = (
      (run.stats ?? {}) as {
        options?: { timeoutMs?: number; retries?: number };
      }
    ).options;
    return this.createRun(projectId, userId, {
      ...(run.suiteId ? { suiteId: run.suiteId } : {}),
      ...(run.planId ? { planId: run.planId } : {}),
      ...(run.planId && Object.keys(planSnapshot ?? {}).length > 0 ? { planSnapshot } : {}),
      caseIds: run.caseIds,
      fixtureIds: run.fixtureIds ?? [],
      ...(run.environmentId ? { environmentId: run.environmentId } : {}),
      ...(run.dataSetId ? { dataSetId: run.dataSetId } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.retries !== undefined ? { retries: options.retries } : {}),
      name: `${run.name} (重试)`,
      trigger: 'retry',
    });
  }

  async retryBlockedRun(projectId: string, userId: string, runId: string) {
    const run = await this.getRun(projectId, runId);
    if (['queued', 'running'].includes(run.status)) {
      throw conflict('Run is still in progress');
    }
    const blockedRows = await this.db.db
      .selectDistinct({ caseId: testResults.caseId })
      .from(testResults)
      .where(and(eq(testResults.runId, runId), eq(testResults.status, 'blocked')));
    const caseIds = blockedRows.map((row) => row.caseId).filter((id): id is string => Boolean(id));
    if (caseIds.length === 0) {
      throw new AppError(ERROR_CODES.NO_BLOCKED_RESULTS, '该运行没有阻塞用例可重跑', 400);
    }
    const latestPlan = run.planId
      ? await this.getPlan(projectId, run.planId).catch(() => null)
      : null;
    const planSnapshot = latestPlan
      ? {
          id: latestPlan.id,
          name: latestPlan.name,
          riskLevel: latestPlan.riskLevel,
          scope: latestPlan.scope,
          passCriteria: latestPlan.passCriteria,
        }
      : run.planSnapshot;
    const options = (
      (run.stats ?? {}) as {
        options?: { timeoutMs?: number; retries?: number };
      }
    ).options;
    return this.createRun(projectId, userId, {
      ...(run.suiteId ? { suiteId: run.suiteId } : {}),
      ...(run.planId ? { planId: run.planId } : {}),
      ...(run.planId && Object.keys(planSnapshot ?? {}).length > 0 ? { planSnapshot } : {}),
      caseIds,
      fixtureIds: run.fixtureIds ?? [],
      ...(run.environmentId ? { environmentId: run.environmentId } : {}),
      ...(run.dataSetId ? { dataSetId: run.dataSetId } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.retries !== undefined ? { retries: options.retries } : {}),
      name: `${run.name} (重跑阻塞)`,
      trigger: 'retry_blocked',
    });
  }

  async createShare(projectId: string, runId: string) {
    const run = await this.getRun(projectId, runId);
    if (run.shareToken) {
      return { shareToken: run.shareToken, path: `/api/public/runs/${run.shareToken}` };
    }
    const token = randomBytes(24).toString('base64url');
    await this.db.db.update(testRuns).set({ shareToken: token }).where(eq(testRuns.id, runId));
    return { shareToken: token, path: `/api/public/runs/${token}` };
  }

  async revokeShare(projectId: string, runId: string) {
    await this.getRun(projectId, runId);
    const [updated] = await this.db.db
      .update(testRuns)
      .set({ shareToken: null })
      .where(eq(testRuns.id, runId))
      .returning();
    return { shareToken: updated.shareToken };
  }

  private async loadResultRows(runId: string) {
    return this.db.db
      .select({
        id: testResults.id,
        caseId: testResults.caseId,
        caseVersion: testResults.caseVersion,
        caseSnapshot: testResults.caseSnapshot,
        iteration: testResults.iteration,
        status: testResults.status,
        durationMs: testResults.durationMs,
        requestSnapshot: testResults.requestSnapshot,
        responseSnapshot: testResults.responseSnapshot,
        assertionResults: testResults.assertionResults,
        error: testResults.error,
        blockedReason: testResults.blockedReason,
        dataTrace: testResults.dataTrace,
        artifacts: testResults.artifacts,
        healed: testResults.healed,
        healRecords: testResults.healRecords,
        executedAt: testResults.executedAt,
        caseName: testCases.name,
        caseMethod: testCases.method,
        casePath: testCases.path,
        caseScenario: testCases.scenario,
        caseTags: testCases.tags,
        caseType: testCases.type,
      })
      .from(testResults)
      .leftJoin(testCases, eq(testResults.caseId, testCases.id))
      .where(eq(testResults.runId, runId))
      .orderBy(asc(testResults.executedAt), asc(testResults.id));
  }

  async listResults(projectId: string, runId: string) {
    await this.getRun(projectId, runId);
    return this.loadResultRows(runId);
  }

  async listFixtureRuns(projectId: string, runId: string, resultId?: string) {
    await this.getRun(projectId, runId);
    const conditions = [eq(fixtureRuns.projectId, projectId), eq(fixtureRuns.runId, runId)];
    if (resultId) conditions.push(eq(fixtureRuns.resultId, resultId));
    return this.db.db
      .select()
      .from(fixtureRuns)
      .where(and(...conditions))
      .orderBy(asc(fixtureRuns.executedAt))
      .limit(500);
  }

  async getReport(projectId: string, runId: string) {
    const run = await this.getRunDetail(projectId, runId);
    const resultRows = await this.loadResultRows(runId);
    const fixtureRunRows = await this.db.db
      .select()
      .from(fixtureRuns)
      .where(and(eq(fixtureRuns.projectId, projectId), eq(fixtureRuns.runId, runId)))
      .orderBy(asc(fixtureRuns.executedAt))
      .limit(1000);
    const fixtureRunsByResult = new Map<string, Array<Record<string, unknown>>>();
    for (const fixtureRun of fixtureRunRows) {
      if (!fixtureRun.resultId) continue;
      const list = fixtureRunsByResult.get(fixtureRun.resultId) ?? [];
      list.push(fixtureRun as unknown as Record<string, unknown>);
      fixtureRunsByResult.set(fixtureRun.resultId, list);
    }
    const stats = (run.stats ?? {}) as Record<string, unknown>;
    const results = resultRows.map((row) => {
      const assertions = (row.assertionResults ?? []) as AssertionLike[];
      const snapshot = (row.caseSnapshot ?? {}) as Record<string, unknown>;
      const snapshotText = (key: string, fallback: string) =>
        typeof snapshot[key] === 'string' && (snapshot[key] as string).length > 0
          ? (snapshot[key] as string)
          : fallback;
      const snapshotTags = Array.isArray(snapshot.tags)
        ? snapshot.tags.filter((item): item is string => typeof item === 'string')
        : null;
      return {
        id: row.id,
        caseId: row.caseId,
        caseName: snapshotText('name', row.caseName ?? '(已删除用例)'),
        type: row.caseType ?? 'api',
        method: snapshotText('method', row.caseMethod ?? ''),
        path: snapshotText('path', row.casePath ?? ''),
        scenario: snapshotText('scenario', row.caseScenario ?? ''),
        tags: snapshotTags ?? row.caseTags ?? [],
        caseVersion: row.caseVersion,
        caseSnapshot: snapshot,
        iteration: row.iteration,
        status: row.status,
        durationMs: row.durationMs,
        error: row.error,
        blockedReason: row.blockedReason ?? null,
        dataTrace: row.dataTrace ?? {},
        fixtureRuns: fixtureRunsByResult.get(row.id) ?? [],
        assertions,
        failedAssertions: assertions.filter((item) => item.passed === false),
        healed: row.healed,
        healRecords: row.healRecords,
        steps: Array.isArray((row.responseSnapshot as { steps?: unknown })?.steps)
          ? ((row.responseSnapshot as { steps?: unknown[] }).steps ?? [])
          : [],
        snapshot: (row.responseSnapshot as { snapshot?: unknown })?.snapshot ?? null,
        reviewSuggestions: Array.isArray(
          (row.responseSnapshot as { reviewSuggestions?: unknown })?.reviewSuggestions,
        )
          ? ((row.responseSnapshot as { reviewSuggestions?: unknown[] }).reviewSuggestions ?? [])
          : [],
        request: row.requestSnapshot,
        response: row.responseSnapshot,
        artifacts: row.artifacts,
        executedAt: row.executedAt,
      };
    });
    const linkedDefectIds = await this.db.db
      .select({ defectId: defectLinks.defectId })
      .from(defectLinks)
      .where(
        and(
          eq(defectLinks.projectId, projectId),
          eq(defectLinks.targetType, 'run'),
          eq(defectLinks.targetId, runId),
        ),
      );
    const defectConditions = [eq(defects.runId, runId), eq(defects.regressionRunId, runId)];
    if (linkedDefectIds.length > 0) {
      defectConditions.push(
        inArray(
          defects.id,
          linkedDefectIds.map((item) => item.defectId),
        ),
      );
    }
    const defectRows = await this.db.db
      .select({
        id: defects.id,
        code: defects.code,
        title: defects.title,
        status: defects.status,
        severity: defects.severity,
        priority: defects.priority,
        assigneeId: defects.assigneeId,
        caseId: defects.caseId,
        caseVersion: defects.caseVersion,
        createdAt: defects.createdAt,
        closedAt: defects.closedAt,
      })
      .from(defects)
      .where(and(eq(defects.projectId, projectId), or(...defectConditions)))
      .orderBy(desc(defects.createdAt));
    const defectByStatus: Record<string, number> = {};
    const defectBySeverity: Record<string, number> = {};
    for (const row of defectRows) {
      defectByStatus[row.status] = (defectByStatus[row.status] ?? 0) + 1;
      defectBySeverity[row.severity] = (defectBySeverity[row.severity] ?? 0) + 1;
    }
    const defectSummary = {
      total: defectRows.length,
      open: defectRows.filter((row) => row.status !== 'closed' && row.status !== 'rejected').length,
      closed: defectRows.filter((row) => row.status === 'closed').length,
      byStatus: defectByStatus,
      bySeverity: defectBySeverity,
      items: defectRows,
    };

    return {
      generatedAt: new Date().toISOString(),
      run: {
        id: run.id,
        projectId: run.projectId,
        name: run.name,
        type: run.type,
        trigger: run.trigger,
        status: run.status,
        suiteId: run.suiteId,
        suiteName: run.suiteName,
        planId: run.planId,
        planName:
          run.planName ??
          (typeof (run.planSnapshot as { name?: unknown } | null)?.name === 'string'
            ? ((run.planSnapshot as { name: string }).name ?? null)
            : null),
        planSnapshot: run.planSnapshot,
        environmentId: run.environmentId,
        environmentName: run.environmentName,
        environmentBaseUrl: run.environmentBaseUrl,
        dataSetId: run.dataSetId,
        dataSetName: run.dataSetName,
        fixtureIds: run.fixtureIds ?? [],
        dataPlan: run.dataPlan ?? {},
        caseIds: run.caseIds,
        stats: run.stats,
        shareToken: run.shareToken,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        error: run.error,
      },
      summary: {
        status: run.status,
        passRate: Number(stats.passRate ?? 0),
        total: Number(stats.total ?? results.length),
        completed: Number(stats.completed ?? results.length),
        passed: Number(stats.passed ?? 0),
        failed: Number(stats.failed ?? 0),
        errors: Number(stats.errors ?? 0),
        blocked: Number(
          stats.blocked ?? results.filter((item) => item.status === 'blocked').length,
        ),
        blockedReasons:
          stats.blockedReasons ??
          buildBlockedReasonSummary(
            results
              .filter((item) => item.status === 'blocked')
              .map((item) => {
                const reason = (item.blockedReason ?? {}) as Record<string, unknown>;
                return {
                  code: typeof reason.code === 'string' ? reason.code : 'unknown',
                  message: typeof reason.message === 'string' ? reason.message : undefined,
                };
              }),
          ),
        blockedCases:
          stats.blockedCases ??
          results
            .filter((item) => item.status === 'blocked')
            .map((item) => {
              const reason = (item.blockedReason ?? {}) as Record<string, unknown>;
              return {
                caseId: item.caseId ?? '',
                name: item.caseName,
                reason:
                  typeof reason.message === 'string'
                    ? reason.message
                    : (item.error ?? '测试数据未就绪'),
              };
            }),
        fixtureWarnings: stats.fixtureWarnings ?? [],
        durationMs: Number(
          stats.durationMs ?? results.reduce((sum, item) => sum + item.durationMs, 0),
        ),
        iterations: Number(stats.iterations ?? 1),
        cases: Number(stats.cases ?? new Set(results.map((item) => item.caseId)).size),
        endpointCoverage: stats.endpointCoverage ?? {
          covered: 0,
          total: 0,
          ratio: 0,
          uncovered: [],
        },
        failureReasons:
          stats.failureReasons ??
          buildFailureReasons(
            results.map((item) => ({
              assertionResults: item.assertions,
              error: item.error,
            })),
          ),
        planEvaluation: stats.planEvaluation ?? null,
        defects: {
          total: defectSummary.total,
          open: defectSummary.open,
          closed: defectSummary.closed,
        },
      },
      defects: defectSummary,
      fixtureRuns: fixtureRunRows,
      results,
    };
  }

  async getSharedReport(shareToken: string) {
    const [run] = await this.db.db
      .select({ id: testRuns.id, projectId: testRuns.projectId })
      .from(testRuns)
      .where(eq(testRuns.shareToken, shareToken))
      .limit(1);
    if (!run) {
      throw notFound('Shared report not found');
    }
    return this.getReport(run.projectId, run.id);
  }

  async getRunArtifact(projectId: string, runId: string, resultId: string) {
    const [row] = await this.db.db
      .select({ artifacts: testResults.artifacts })
      .from(testResults)
      .where(
        and(
          eq(testResults.id, resultId),
          eq(testResults.runId, runId),
          eq(testResults.projectId, projectId),
        ),
      )
      .limit(1);
    if (!row) {
      throw notFound('Test result not found');
    }
    const key = (row.artifacts as { snapshotKey?: string } | null)?.snapshotKey;
    if (!key) {
      throw notFound('Artifact not found for this result');
    }
    const buffer = await this.storage.get(key);
    const text = buffer.toString('utf8');
    try {
      return { key, content: JSON.parse(text) as unknown };
    } catch {
      return { key, content: text };
    }
  }
}

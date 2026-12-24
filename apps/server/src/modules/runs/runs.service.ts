import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type ExecutionResult,
  executeApiCase,
  type RunnerAssertion,
  type RunnerCase,
  type RunnerExtraction,
  type RunnerVariable,
  snapshotForArtifact,
} from '@testmind/runner-api';
import { QUEUE_NAMES, type QueueName, uuidv7 } from '@testmind/shared';
import { and, asc, count, desc, eq, getTableColumns, inArray, isNull, ne, or } from 'drizzle-orm';
import { conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  defectLinks,
  defects,
  environments,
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
import { SystemModelService } from '../system-model/system-model.service';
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
    const [created] = await this.db.db
      .insert(testSuites)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name?.trim() || '未命名套件',
        description: input.description ?? '',
        type: input.type ?? 'custom',
        caseIds,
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
    const [updated] = await this.db.db
      .update(testSuites)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || '未命名套件' } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(caseIds !== undefined ? { caseIds } : {}),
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
    options: { environmentId?: string; dataSetId?: string; name?: string } = {},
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
      ...(options.environmentId ? { environmentId: options.environmentId } : {}),
      ...(options.dataSetId ? { dataSetId: options.dataSetId } : {}),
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
    if (!environment.baseUrl && requiresBaseUrl) {
      throw validationError(
        undefined,
        `Environment "${environment.name}" has no baseUrl configured`,
      );
    }

    let dataSet: DataSetRow | null = null;
    if (input.dataSetId) {
      dataSet = await this.getDataSet(projectId, input.dataSetId);
    }
    const iterations = dataSet && dataSet.rows.length > 0 ? dataSet.rows.length : 1;
    const timeoutMs = input.timeoutMs ?? this.config.runnerTimeoutMs;
    const retries = input.retries ?? 0;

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
    return row?.status === 'cancelled';
  }

  private async updateCaseStats(
    row: CaseRow,
    result: ExecutionResult,
    healed = false,
  ): Promise<void> {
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
    try {
      const [environment] = await this.db.db
        .select()
        .from(environments)
        .where(eq(environments.id, run.environmentId ?? ''))
        .limit(1);
      if (!environment) {
        throw new Error('Environment not found for this run');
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

      let completed = 0;
      let passed = 0;
      let failed = 0;
      let errors = 0;
      let totalDuration = 0;
      let cancelled = false;
      let highRiskFailures = 0;
      const executedEndpoints: EndpointRef[] = [];
      const failureEntries: Array<{ assertionResults?: AssertionLike[]; error?: string | null }> =
        [];

      for (let iteration = 0; iteration < iterationRows.length; iteration += 1) {
        const sharedVariables: Record<string, string> = {};
        for (const testCase of orderedCases) {
          if (await this.isRunCancelled(runId)) {
            cancelled = true;
            break;
          }
          const resultId = uuidv7();
          let result: ExecutionResult;
          let uiOutcome: UiExecutionOutcome | null = null;
          if (testCase.type === 'ui_web' || testCase.type === 'ui_desktop') {
            uiOutcome =
              testCase.type === 'ui_desktop'
                ? await this.uiDesktop.executeCase({
                    projectId: run.projectId,
                    runId,
                    resultId,
                    caseRow: testCase,
                    environment,
                    userId: run.createdBy,
                  })
                : await this.uiWeb.executeCase({
                    projectId: run.projectId,
                    runId,
                    resultId,
                    caseRow: testCase,
                    environment,
                    userId: run.createdBy,
                  });
            result = {
              status: uiOutcome.status,
              durationMs: uiOutcome.durationMs,
              request: uiOutcome.request,
              response: uiOutcome.response as unknown as ExecutionResult['response'],
              assertions: uiOutcome.assertions as unknown as ExecutionResult['assertions'],
              ...(uiOutcome.error ? { error: uiOutcome.error } : {}),
              extractedVariables: {},
            };
          } else {
            result = await executeApiCase({
              case: toRunnerCase(testCase),
              environment: {
                baseUrl: environment.baseUrl,
                variables: environment.variables ?? {},
              },
              secrets: secretValues,
              datasetRow: iterationRows[iteration],
              extraVariables: sharedVariables,
              timeoutMs,
              retries,
              allowPrivateNetwork: this.config.ssrfAllowPrivateNetwork,
            });
          }
          completed += 1;
          totalDuration += result.durationMs;
          if (result.status === 'passed') passed += 1;
          else if (result.status === 'failed') failed += 1;
          else errors += 1;
          executedEndpoints.push({ method: testCase.method, path: testCase.path });
          failureEntries.push({
            assertionResults: result.assertions as AssertionLike[],
            error: result.error ?? null,
          });
          if (
            result.status !== 'passed' &&
            highRiskEndpointKeys.has(endpointKey(testCase.method, testCase.path))
          ) {
            highRiskFailures += 1;
          }
          Object.assign(sharedVariables, result.extractedVariables);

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
            artifacts,
            healed: uiOutcome?.healed ?? false,
            healRecords: (uiOutcome?.healRecords ?? []) as unknown[],
          });

          await this.updateCaseStats(testCase, result, uiOutcome?.healed ?? false);

          latestStats = {
            ...latestStats,
            total,
            completed,
            passed,
            failed,
            errors,
            passRate: computePassRate(passed, completed),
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

      const coverage = computePlanCoverage(executedEndpoints, planSnapshot.scope, endpointRefs);
      const failureReasons = buildFailureReasons(failureEntries);
      let finalStatus: 'succeeded' | 'failed' | 'cancelled';
      let runError: string | null = null;
      if (cancelled) {
        finalStatus = 'cancelled';
        runError = 'Cancelled by user';
      } else if (completed === 0) {
        finalStatus = 'failed';
        runError = 'No cases were executed';
      } else if (failed > 0 || errors > 0) {
        finalStatus = 'failed';
      } else {
        finalStatus = 'succeeded';
      }
      const finalPassRate = computePassRate(passed, completed);
      const planEvaluation: PlanEvaluation | null = planSnapshot.passCriteria
        ? evaluatePlanCriteria({
            criteria: planSnapshot.passCriteria,
            completed,
            passRate: finalPassRate,
            coverage,
            highRiskFailures,
            cancelled,
          })
        : null;
      const finalStats = {
        ...latestStats,
        total,
        completed,
        passed,
        failed,
        errors,
        passRate: finalPassRate,
        progress: cancelled ? (total > 0 ? Math.round((completed / total) * 100) : 0) : 100,
        durationMs: totalDuration,
        iterations: iterationRows.length,
        cases: orderedCases.length,
        endpointCoverage: coverage,
        failureReasons,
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
      const snapshot = (run.planSnapshot ?? {}) as { passCriteria?: PlanPassCriteria };
      const planEvaluation = snapshot.passCriteria
        ? evaluatePlanCriteria({
            criteria: snapshot.passCriteria,
            completed: Number(latestStats.completed ?? 0),
            passRate: Number(latestStats.passRate ?? 0),
            coverage: { covered: 0, total: 0, ratio: 0 },
            highRiskFailures: 0,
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
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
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
    return this.createRun(projectId, userId, {
      ...(run.suiteId ? { suiteId: run.suiteId } : {}),
      ...(run.planId ? { planId: run.planId } : {}),
      ...(run.planId && Object.keys(planSnapshot ?? {}).length > 0 ? { planSnapshot } : {}),
      caseIds: run.caseIds,
      ...(run.environmentId ? { environmentId: run.environmentId } : {}),
      ...(run.dataSetId ? { dataSetId: run.dataSetId } : {}),
      name: `${run.name} (重试)`,
      trigger: 'retry',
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

  async getReport(projectId: string, runId: string) {
    const run = await this.getRunDetail(projectId, runId);
    const resultRows = await this.loadResultRows(runId);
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

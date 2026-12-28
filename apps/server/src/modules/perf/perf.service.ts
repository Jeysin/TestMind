import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  buildPerfInterpretationMessages,
  buildPerfScenarioMessages,
  PROMPT_VERSIONS,
} from '@testmind/ai';
import {
  buildK6Script,
  compareWithBaseline,
  emptyMetrics,
  executeK6,
  normalizeLoadProfile,
  PERF_TEMPLATES,
  type PerfBaselineComparison,
  type PerfMetrics,
  type PerfTarget,
  type PerfThresholds,
  validatePerfLimits,
  validateThresholds,
} from '@testmind/runner-perf';
import { normalizeLocale, QUEUE_NAMES, type SupportedLocale, uuidv7 } from '@testmind/shared';
import { and, count, desc, eq, getTableColumns, isNull, ne, or } from 'drizzle-orm';
import { conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  environments,
  perfBaselines,
  perfRuns,
  perfScenarios,
  projects,
  secrets,
} from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { QueueService } from '../../infra/queue/queue.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';
import { logger } from '../../logger';
import { AiService } from '../ai/ai.service';
import { type SystemModelDetail, SystemModelService } from '../system-model/system-model.service';
import {
  buildFixturePerfScenario,
  endpointKey,
  normalizeTemplate,
  type PerfEndpointLike,
  resolvePerfTargets,
} from './perf-fixture';
import {
  buildFallbackInterpretation,
  normalizeAiInterpretation,
  type PerfInterpretation,
  type PerfInterpretationInput,
} from './perf-interpret';

type ScenarioRow = typeof perfScenarios.$inferSelect;
type RunRow = typeof perfRuns.$inferSelect;
type BaselineRow = typeof perfBaselines.$inferSelect;

const MAX_RAW_ARTIFACT_BYTES = 50 * 1024 * 1024;

export interface GenerateScenarioInput {
  name?: string;
  description?: string;
  template?: string;
  targetEndpoints?: string[];
  prompt?: string;
  locale?: SupportedLocale;
}

export interface ScenarioInput {
  name?: string;
  description?: string;
  template?: string;
  targetEndpoints?: string[];
  stages?: Array<{ duration: string; target: number }>;
  thresholds?: PerfThresholds;
  script?: string;
  regenerateScript?: boolean;
}

export interface RunFilters {
  scenarioId?: string;
  status?: string;
}

export interface BaselineFilters {
  scenarioId?: string;
  environmentId?: string;
  status?: string;
}

function cleanThresholds(input: PerfThresholds | undefined): PerfThresholds {
  const result: PerfThresholds = {};
  if (input?.p95Ms !== undefined) result.p95Ms = Number(input.p95Ms);
  if (input?.p99Ms !== undefined) result.p99Ms = Number(input.p99Ms);
  if (input?.errorRate !== undefined) result.errorRate = Number(input.errorRate);
  if (input?.rpsMin !== undefined) result.rpsMin = Number(input.rpsMin);
  return result;
}

function parseRefsToTargets(refs: string[]): PerfTarget[] {
  const parsed = refs.map((ref): PerfTarget | null => {
    const parts = ref.trim().split(/\s+/);
    if (parts.length < 2) return null;
    const method = parts[0].toUpperCase();
    const path = parts.slice(1).join(' ');
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)) {
      return null;
    }
    return { name: `${method} ${path}`, method, path };
  });
  return parsed.filter((item): item is PerfTarget => item !== null);
}

@Injectable()
export class PerfService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly queue: QueueService,
    private readonly systemModel: SystemModelService,
    private readonly ai: AiService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private limits() {
    return { maxVus: this.config.perfMaxVus, maxDurationSec: this.config.perfMaxDurationSec };
  }

  private assertScenarioValid(loadProfile: unknown, thresholds: PerfThresholds) {
    const limitError = validatePerfLimits(loadProfile as never, this.limits());
    if (limitError) throw validationError(undefined, limitError);
    const thresholdError = validateThresholds(thresholds);
    if (thresholdError) throw validationError(undefined, thresholdError);
  }

  private resolveTargets(latest: SystemModelDetail | null, refs: string[]) {
    const endpoints = (latest?.endpoints ?? []) as PerfEndpointLike[];
    const resolved = resolvePerfTargets(endpoints, refs);
    if (resolved.targets.length > 0) return resolved;
    const fallback = parseRefsToTargets(refs);
    return { targets: fallback, refs: fallback.map((item) => endpointKey(item)) };
  }

  getTemplates() {
    return Object.entries(PERF_TEMPLATES).map(([key, template]) => ({
      key,
      label: template.label,
      description: template.description,
      stages: template.stages,
      loadProfile: normalizeLoadProfile(key),
    }));
  }

  // ---------- Scenarios ----------

  private async resolveContentLocale(projectId: string): Promise<SupportedLocale> {
    const [project] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return normalizeLocale(project?.contentLocale) ?? loadConfig().defaultLocale;
  }

  async generateScenario(projectId: string, userId: string, input: GenerateScenarioInput) {
    const locale = normalizeLocale(input.locale) ?? (await this.resolveContentLocale(projectId));
    const latest = await this.systemModel.getLatest(projectId);
    if (!latest) {
      throw validationError(undefined, '请先导入 OpenAPI 或扫描代码生成系统画像，再生成性能场景');
    }
    const endpoints = latest.endpoints as PerfEndpointLike[];
    const fixture = buildFixturePerfScenario({
      endpoints,
      schemas: latest.schemas,
      template: input.template,
      targetEndpoints: input.targetEndpoints,
      limits: this.limits(),
      locale,
    });
    let chosen = {
      name: fixture.name,
      description: fixture.description,
      template: fixture.template,
      targetEndpoints: fixture.targetEndpoints,
      loadProfile: fixture.loadProfile,
      thresholds: fixture.thresholds,
      script: fixture.script,
      rationale: fixture.rationale,
      confidence: fixture.confidence,
      source: 'fixture',
    };
    try {
      const ai = await this.ai.createGateway(projectId);
      if (!ai.isFixture && ai.gateway) {
        const messages = buildPerfScenarioMessages({
          context: {
            title: latest.title,
            version: latest.version,
            endpointRefs: endpoints.map((endpoint) => endpointKey(endpoint)),
            endpoints: endpoints.map((endpoint) => ({
              ref: endpointKey(endpoint),
              method: endpoint.method,
              path: endpoint.path,
              summary: endpoint.summary,
              tags: endpoint.tags,
              requiresAuth: endpoint.requiresAuth,
              requestSchema: endpoint.requestSchema,
              responseSchema: endpoint.responseSchema,
            })),
            flows: latest.flows.map((flow) => ({
              name: flow.name,
              endpointRefs: flow.endpointRefs,
            })),
            schemas: latest.schemas,
          },
          template: input.template ?? fixture.template,
          targetEndpoints: input.targetEndpoints,
          prompt: input.prompt,
          limits: this.limits(),
          locale,
        });
        const result = await ai.gateway.completeJson<{
          name?: string;
          description?: string;
          targetEndpoints?: string[];
          template?: string;
          stages?: Array<{ duration: string; target: number }>;
          thresholds?: PerfThresholds;
          rationale?: string;
          confidence?: number;
        }>({ messages, purpose: 'perf_scenario', temperature: 0.2 });
        const data = result.data;
        if (data && Array.isArray(data.stages) && data.stages.length > 0) {
          const template = normalizeTemplate(data.template ?? input.template ?? fixture.template);
          const loadProfile = normalizeLoadProfile(
            template,
            data.stages.map((stage) => ({
              duration: String(stage.duration),
              target: Number(stage.target) || 0,
            })),
          );
          const thresholds: PerfThresholds = cleanThresholds({
            p95Ms: data.thresholds?.p95Ms ?? fixture.thresholds.p95Ms,
            p99Ms: data.thresholds?.p99Ms ?? fixture.thresholds.p99Ms,
            errorRate: data.thresholds?.errorRate ?? fixture.thresholds.errorRate,
            rpsMin: data.thresholds?.rpsMin,
          });
          this.assertScenarioValid(loadProfile, thresholds);
          const resolved = resolvePerfTargets(
            endpoints,
            Array.isArray(data.targetEndpoints) ? data.targetEndpoints : fixture.targetEndpoints,
          );
          if (resolved.targets.length === 0) {
            throw new Error('AI 返回的目标接口为空');
          }
          const script = buildK6Script({
            targets: resolved.targets,
            schemas: latest.schemas,
            loadProfile,
            thresholds,
          });
          const confidence = Number(data.confidence ?? 0.75);
          chosen = {
            name: (data.name?.trim() || fixture.name).slice(0, 200),
            description: (data.description?.trim() || fixture.description).slice(0, 1000),
            template,
            targetEndpoints: resolved.refs,
            loadProfile,
            thresholds,
            script,
            rationale: data.rationale?.trim() || fixture.rationale,
            confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0.75,
            source: 'ai',
          };
        }
      }
    } catch (error) {
      logger.warn({ err: error, projectId }, 'AI perf scenario generation failed; using fixture');
    }
    const [created] = await this.db.db
      .insert(perfScenarios)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name?.trim() || chosen.name,
        description: input.description?.trim() || chosen.description,
        template: chosen.template,
        targetEndpoints: chosen.targetEndpoints,
        loadProfile: chosen.loadProfile as unknown as Record<string, unknown>,
        thresholds: chosen.thresholds as unknown as Record<string, unknown>,
        script: chosen.script,
        scriptLanguage: 'js',
        version: 1,
        status: 'draft',
        source: chosen.source,
        modelId: null,
        confidence: chosen.confidence,
        rationale: chosen.rationale,
        createdBy: userId,
      })
      .returning();
    return created;
  }

  async createScenario(projectId: string, userId: string, input: ScenarioInput) {
    if (!input.name?.trim()) throw validationError(undefined, '请输入场景名称');
    const latest = await this.systemModel.getLatest(projectId);
    const template = normalizeTemplate(input.template);
    const refs = input.targetEndpoints ?? [];
    const resolved = this.resolveTargets(latest, refs);
    if (resolved.targets.length === 0) {
      throw validationError(undefined, '请选择至少一个目标接口（targetEndpoints）');
    }
    const loadProfile = normalizeLoadProfile(template, input.stages);
    const thresholds = cleanThresholds(
      input.thresholds ?? { p95Ms: 500, p99Ms: 1000, errorRate: 0.01 },
    );
    this.assertScenarioValid(loadProfile, thresholds);
    const script =
      input.script?.trim() ||
      buildK6Script({
        targets: resolved.targets,
        schemas: latest?.schemas ?? {},
        loadProfile,
        thresholds,
      });
    const [created] = await this.db.db
      .insert(perfScenarios)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name.trim(),
        description: input.description ?? '',
        template,
        targetEndpoints: resolved.refs,
        loadProfile: loadProfile as unknown as Record<string, unknown>,
        thresholds: thresholds as unknown as Record<string, unknown>,
        script,
        scriptLanguage: 'js',
        version: 1,
        status: 'draft',
        source: 'manual',
        confidence: 1,
        rationale: '手动创建',
        createdBy: userId,
      })
      .returning();
    return created;
  }

  async listScenarios(projectId: string) {
    return this.db.db
      .select()
      .from(perfScenarios)
      .where(eq(perfScenarios.projectId, projectId))
      .orderBy(desc(perfScenarios.updatedAt));
  }

  private async getScenarioRow(projectId: string, scenarioId: string): Promise<ScenarioRow> {
    const [row] = await this.db.db
      .select()
      .from(perfScenarios)
      .where(and(eq(perfScenarios.id, scenarioId), eq(perfScenarios.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Performance scenario not found');
    return row;
  }

  async getScenario(projectId: string, scenarioId: string) {
    return this.getScenarioRow(projectId, scenarioId);
  }

  async updateScenario(projectId: string, scenarioId: string, input: ScenarioInput) {
    const existing = await this.getScenarioRow(projectId, scenarioId);
    const latest = await this.systemModel.getLatest(projectId);
    const template =
      input.template !== undefined ? normalizeTemplate(input.template) : existing.template;
    const refs = input.targetEndpoints ?? existing.targetEndpoints ?? [];
    const existingStages = (
      existing.loadProfile as { stages?: Array<{ duration: string; target: number }> }
    )?.stages;
    const loadProfile = normalizeLoadProfile(template, input.stages ?? existingStages);
    const thresholds = cleanThresholds({
      ...(existing.thresholds as PerfThresholds),
      ...(input.thresholds ?? {}),
    });
    this.assertScenarioValid(loadProfile, thresholds);
    const contentChanged =
      input.template !== undefined ||
      input.targetEndpoints !== undefined ||
      input.stages !== undefined ||
      input.thresholds !== undefined ||
      input.script !== undefined ||
      input.regenerateScript === true;
    let script = existing.script;
    if (input.regenerateScript === true || input.script === undefined) {
      if (contentChanged || !existing.script) {
        const resolved = this.resolveTargets(latest, refs);
        if (resolved.targets.length === 0) {
          throw validationError(undefined, '场景缺少可用的目标接口，无法生成脚本');
        }
        script = buildK6Script({
          targets: resolved.targets,
          schemas: latest?.schemas ?? {},
          loadProfile,
          thresholds,
        });
      }
    } else if (input.script.trim()) {
      script = input.script;
    } else {
      throw validationError(undefined, '脚本内容不能为空');
    }
    const [updated] = await this.db.db
      .update(perfScenarios)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() || existing.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        template,
        targetEndpoints: refs,
        loadProfile: loadProfile as unknown as Record<string, unknown>,
        thresholds: thresholds as unknown as Record<string, unknown>,
        script,
        ...(contentChanged ? { version: existing.version + 1, status: 'draft' } : {}),
        updatedAt: new Date(),
      })
      .where(eq(perfScenarios.id, scenarioId))
      .returning();
    return updated;
  }

  async setScenarioStatus(projectId: string, scenarioId: string, status: 'approved' | 'archived') {
    const existing = await this.getScenarioRow(projectId, scenarioId);
    if (existing.status === status) return existing;
    const [updated] = await this.db.db
      .update(perfScenarios)
      .set({ status, updatedAt: new Date() })
      .where(eq(perfScenarios.id, scenarioId))
      .returning();
    return updated;
  }

  async deleteScenario(projectId: string, scenarioId: string) {
    await this.getScenarioRow(projectId, scenarioId);
    await this.db.db.delete(perfScenarios).where(eq(perfScenarios.id, scenarioId));
  }

  // ---------- Runs ----------

  async createRun(
    projectId: string,
    userId: string,
    scenarioId: string,
    input: { environmentId?: string; trigger?: string; name?: string } = {},
  ) {
    const scenario = await this.getScenarioRow(projectId, scenarioId);
    if (scenario.status !== 'approved') {
      throw conflict('性能场景需先确认（approve）后才能运行');
    }
    this.assertScenarioValid(
      scenario.loadProfile as unknown,
      scenario.thresholds as unknown as PerfThresholds,
    );
    let environment: typeof environments.$inferSelect | undefined;
    if (input.environmentId) {
      [environment] = await this.db.db
        .select()
        .from(environments)
        .where(and(eq(environments.id, input.environmentId), eq(environments.projectId, projectId)))
        .limit(1);
      if (!environment) throw notFound('Environment not found');
    } else {
      [environment] = await this.db.db
        .select()
        .from(environments)
        .where(eq(environments.projectId, projectId))
        .orderBy(environments.createdAt)
        .limit(1);
      if (!environment) {
        throw validationError(undefined, '请先创建环境并配置 baseUrl 后再运行性能场景');
      }
    }
    if (!environment.baseUrl) {
      throw validationError(undefined, `环境 "${environment.name}" 未配置 baseUrl`);
    }
    const runId = uuidv7();
    const [run] = await this.db.db
      .insert(perfRuns)
      .values({
        id: runId,
        projectId,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        scenarioVersion: scenario.version,
        environmentId: environment.id,
        name: input.name?.trim() || `${scenario.name} 运行`,
        status: 'queued',
        trigger: input.trigger ?? 'manual',
        scriptSnapshot: scenario.script,
        loadProfile: scenario.loadProfile,
        thresholds: scenario.thresholds,
        createdBy: userId,
      })
      .returning();
    await this.scheduleRun(runId);
    return run;
  }

  async scheduleRun(runId: string): Promise<void> {
    if (this.config.perfInProcess) {
      setImmediate(() => {
        void this.executeRun(runId).catch((error) => {
          logger.error({ err: error, runId }, 'in-process perf run crashed');
        });
      });
      return;
    }
    try {
      await this.queue.add(
        QUEUE_NAMES.perf,
        'execute-perf-run',
        { runId },
        {
          jobId: `perf-run-${runId}`,
          attempts: 1,
          removeOnComplete: 200,
          removeOnFail: 500,
        },
      );
    } catch (error) {
      logger.warn({ err: error, runId }, 'failed to enqueue perf run; executing in-process');
      setImmediate(() => {
        void this.executeRun(runId).catch((err) => {
          logger.error({ err, runId }, 'fallback perf run crashed');
        });
      });
    }
  }

  private async loadK6Env(
    projectId: string,
    environment: typeof environments.$inferSelect,
  ): Promise<Record<string, string>> {
    const rows = await this.db.db
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.projectId, projectId),
          or(isNull(secrets.environmentId), eq(secrets.environmentId, environment.id)),
        ),
      );
    const envVars: Record<string, string> = {
      BASE_URL: environment.baseUrl,
    };
    const variables = (environment.variables ?? {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(variables)) {
      if (value !== undefined && value !== null) envVars[key] = String(value);
    }
    const applySecret = (row: (typeof rows)[number]) => {
      try {
        envVars[row.key] = this.cipher.decrypt(row.valueEncrypted);
      } catch (error) {
        logger.warn({ err: error, key: row.key }, 'failed to decrypt secret for perf run');
      }
    };
    for (const row of rows.filter((item) => item.environmentId === null)) applySecret(row);
    for (const row of rows.filter((item) => item.environmentId === environment.id))
      applySecret(row);
    if (!envVars.AUTH_TOKEN) {
      envVars.AUTH_TOKEN = envVars.authToken ?? '';
    }
    return envVars;
  }

  private async resolveBaselineComparison(
    run: RunRow,
    metrics: PerfMetrics,
  ): Promise<PerfBaselineComparison> {
    if (!run.scenarioId) {
      return compareWithBaseline(metrics, null, { tolerance: this.config.perfBaselineTolerance });
    }
    const envCondition = run.environmentId
      ? eq(perfBaselines.environmentId, run.environmentId)
      : isNull(perfBaselines.environmentId);
    const [baseline] = await this.db.db
      .select()
      .from(perfBaselines)
      .where(
        and(
          eq(perfBaselines.projectId, run.projectId),
          eq(perfBaselines.scenarioId, run.scenarioId),
          eq(perfBaselines.status, 'active'),
          envCondition,
        ),
      )
      .orderBy(desc(perfBaselines.activatedAt), desc(perfBaselines.createdAt))
      .limit(1);
    const baselineMetrics = baseline ? (baseline.metrics as unknown as PerfMetrics) : null;
    return compareWithBaseline(metrics, baselineMetrics, {
      tolerance: this.config.perfBaselineTolerance,
      ...(baseline
        ? {
            baselineId: baseline.id,
            baselineRunId: baseline.runId,
            baselineScenarioVersion: baseline.scenarioVersion,
          }
        : {}),
      scenarioVersion: run.scenarioVersion,
    });
  }

  private async generateInterpretation(
    run: RunRow,
    metrics: PerfMetrics,
    thresholdResults: RunRow['thresholdResults'],
    baselineComparison: PerfBaselineComparison,
    timeSeries: RunRow['timeSeries'],
  ): Promise<PerfInterpretation> {
    const input: PerfInterpretationInput = {
      scenarioName: run.scenarioName,
      metrics,
      thresholds: run.thresholds as unknown as PerfThresholds,
      thresholdResults: thresholdResults as unknown as PerfInterpretationInput['thresholdResults'],
      baselineComparison,
      loadProfile: run.loadProfile,
    };
    const series = (timeSeries ?? []) as Array<{
      vus?: number;
      rps?: number;
      p95Ms?: number;
      errorRate?: number;
    }>;
    const timeSeriesSummary = {
      points: series.length,
      peakVus: Math.max(0, ...series.map((item) => Number(item.vus ?? 0))),
      peakRps: Math.max(0, ...series.map((item) => Number(item.rps ?? 0))),
      peakP95Ms: Math.max(0, ...series.map((item) => Number(item.p95Ms ?? 0))),
      maxErrorRate: Math.max(0, ...series.map((item) => Number(item.errorRate ?? 0))),
    };
    const locale = await this.resolveContentLocale(run.projectId);
    input.locale = locale;
    try {
      const ai = await this.ai.createGateway(run.projectId, run.id);
      if (!ai.isFixture && ai.gateway) {
        const messages = buildPerfInterpretationMessages({
          scenarioName: run.scenarioName,
          metrics: metrics as unknown as Record<string, unknown>,
          thresholds: run.thresholds,
          thresholdResults: thresholdResults as Array<Record<string, unknown>>,
          baselineComparison: baselineComparison as unknown as Record<string, unknown>,
          loadProfile: run.loadProfile,
          timeSeriesSummary,
          locale,
        });
        const result = await ai.gateway.completeJson<Record<string, unknown>>({
          messages,
          purpose: 'perf_interpretation',
          temperature: 0.1,
        });
        return normalizeAiInterpretation(result.data, input, {
          provider: ai.provider,
          model: ai.model,
          promptVersion: PROMPT_VERSIONS.perfInterpretation,
        });
      }
    } catch (error) {
      logger.warn({ err: error, runId: run.id }, 'AI perf interpretation failed; using heuristic');
    }
    return buildFallbackInterpretation(input);
  }

  async executeRun(runId: string): Promise<void> {
    const [run] = await this.db.db
      .update(perfRuns)
      .set({ status: 'running', startedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(perfRuns.id, runId), eq(perfRuns.status, 'queued')))
      .returning();
    if (!run) return;

    let tempDir: string | null = null;
    let pollTimer: NodeJS.Timeout | undefined;
    const controller = new AbortController();
    try {
      const [environment] = run.environmentId
        ? await this.db.db
            .select()
            .from(environments)
            .where(eq(environments.id, run.environmentId))
            .limit(1)
        : [];
      if (!environment?.baseUrl) {
        throw new Error('Environment not found or baseUrl is empty for this performance run');
      }
      const envVars = await this.loadK6Env(run.projectId, environment);
      tempDir = mkdtempSync(join(tmpdir(), 'testmind-perf-'));
      pollTimer = setInterval(() => {
        void this.db.db
          .select({ status: perfRuns.status })
          .from(perfRuns)
          .where(eq(perfRuns.id, runId))
          .limit(1)
          .then((rows) => {
            if (!rows[0] || rows[0].status === 'cancelled') controller.abort();
          })
          .catch(() => undefined);
      }, 500);
      const totalDurationSec = Number(
        (run.loadProfile as { totalDurationSec?: number })?.totalDurationSec ?? 60,
      );
      const timeoutMs = Math.max(60_000, totalDurationSec * 1000 + 60_000);
      const result = await executeK6({
        script: run.scriptSnapshot,
        env: envVars,
        k6Bin: this.config.k6Bin,
        workDir: tempDir,
        timeoutMs,
        signal: controller.signal,
        thresholds: run.thresholds as unknown as PerfThresholds,
      });
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = undefined;

      if (result.cancelled) {
        await this.db.db
          .update(perfRuns)
          .set({
            status: 'cancelled',
            error: 'Cancelled by user',
            metrics: emptyMetrics(result.durationMs) as unknown as Record<string, unknown>,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(perfRuns.id, runId));
        return;
      }
      if (result.timedOut) {
        throw new Error(`k6 执行超时（超过 ${timeoutMs}ms）`);
      }

      const artifacts: Record<string, unknown> = {};
      try {
        if (result.summaryPath) {
          const summaryText = readFileSync(result.summaryPath, 'utf8');
          const key = `projects/${run.projectId}/perf/runs/${runId}/summary.json`;
          await this.storage.put(key, summaryText, 'application/json');
          artifacts.summaryKey = key;
        }
        if (result.metricsPath) {
          const size = statSync(result.metricsPath).size;
          if (size <= MAX_RAW_ARTIFACT_BYTES) {
            const metricsText = readFileSync(result.metricsPath, 'utf8');
            const key = `projects/${run.projectId}/perf/runs/${runId}/metrics.json`;
            await this.storage.put(key, metricsText, 'application/json');
            artifacts.metricsKey = key;
          } else {
            artifacts.metricsSkipped = `raw metrics too large (${size} bytes)`;
          }
        }
        const scriptKey = `projects/${run.projectId}/perf/runs/${runId}/scenario.js`;
        await this.storage.put(scriptKey, run.scriptSnapshot, 'application/javascript');
        artifacts.scriptKey = scriptKey;
      } catch (error) {
        logger.warn({ err: error, runId }, 'failed to upload perf artifacts');
        artifacts.error = error instanceof Error ? error.message : String(error);
      }

      if (result.exitCode !== 0 && result.exitCode !== 99) {
        await this.db.db
          .update(perfRuns)
          .set({
            status: 'error',
            error:
              result.stderr.slice(-1000).trim() || `k6 exited with code ${String(result.exitCode)}`,
            metrics: result.metrics as unknown as Record<string, unknown>,
            timeSeries: result.timeSeries,
            thresholdResults: result.thresholdResults,
            artifacts,
            passedThresholds: false,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(perfRuns.id, runId));
        return;
      }

      const baselineComparison = await this.resolveBaselineComparison(run, result.metrics);
      const interpretation = await this.generateInterpretation(
        run,
        result.metrics,
        result.thresholdResults,
        baselineComparison,
        result.timeSeries,
      );
      const finalStatus = result.passedThresholds ? 'succeeded' : 'failed';
      await this.db.db
        .update(perfRuns)
        .set({
          status: finalStatus,
          passedThresholds: result.passedThresholds,
          metrics: result.metrics as unknown as Record<string, unknown>,
          timeSeries: result.timeSeries,
          thresholdResults: result.thresholdResults,
          baselineComparison: baselineComparison as unknown as Record<string, unknown>,
          aiInterpretation: interpretation as unknown as Record<string, unknown>,
          artifacts,
          error: result.passedThresholds ? null : '阈值未达标',
          finishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(perfRuns.id, runId));
    } catch (error) {
      if (pollTimer) clearInterval(pollTimer);
      const message = error instanceof Error ? error.message : String(error);
      logger.warn({ err: error, runId }, 'perf run failed');
      await this.db.db
        .update(perfRuns)
        .set({
          status: 'error',
          error: message,
          finishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(perfRuns.id, runId), ne(perfRuns.status, 'cancelled')));
    } finally {
      if (tempDir?.includes('testmind-perf-')) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  private async getRunRow(projectId: string, runId: string): Promise<RunRow> {
    const [row] = await this.db.db
      .select()
      .from(perfRuns)
      .where(and(eq(perfRuns.id, runId), eq(perfRuns.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Performance run not found');
    return row;
  }

  async listRuns(
    projectId: string,
    filters: RunFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(perfRuns.projectId, projectId)];
    if (filters.scenarioId) conditions.push(eq(perfRuns.scenarioId, filters.scenarioId));
    if (filters.status) conditions.push(eq(perfRuns.status, filters.status));
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(perfRuns).where(where);
    const items = await this.db.db
      .select({
        ...getTableColumns(perfRuns),
        environmentName: environments.name,
      })
      .from(perfRuns)
      .leftJoin(environments, eq(perfRuns.environmentId, environments.id))
      .where(where)
      .orderBy(desc(perfRuns.createdAt), desc(perfRuns.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async getRunDetail(projectId: string, runId: string) {
    const [row] = await this.db.db
      .select({
        ...getTableColumns(perfRuns),
        environmentName: environments.name,
        environmentBaseUrl: environments.baseUrl,
      })
      .from(perfRuns)
      .leftJoin(environments, eq(perfRuns.environmentId, environments.id))
      .where(and(eq(perfRuns.id, runId), eq(perfRuns.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Performance run not found');
    const metrics = (row.metrics ?? {}) as unknown as PerfMetrics;
    const hasMetrics = metrics && (metrics.totalRequests > 0 || metrics.durationMs > 0);
    const baselineComparison = hasMetrics
      ? await this.resolveBaselineComparison(row, metrics)
      : (row.baselineComparison as unknown as PerfBaselineComparison);
    return {
      ...row,
      baselineComparison,
    };
  }

  async getRunReport(projectId: string, runId: string) {
    const detail = await this.getRunDetail(projectId, runId);
    return {
      generatedAt: new Date().toISOString(),
      run: detail,
      metrics: detail.metrics,
      thresholds: detail.thresholds,
      thresholdResults: detail.thresholdResults,
      timeSeries: detail.timeSeries,
      baselineComparison: detail.baselineComparison,
      aiInterpretation: detail.aiInterpretation,
      artifacts: detail.artifacts,
      loadProfile: detail.loadProfile,
    };
  }

  async getRunArtifact(projectId: string, runId: string, artifact: string) {
    const run = await this.getRunRow(projectId, runId);
    if (artifact === 'script') {
      return { key: 'scenario.js', content: run.scriptSnapshot };
    }
    const artifacts = (run.artifacts ?? {}) as Record<string, unknown>;
    const key =
      artifact === 'summary'
        ? (artifacts.summaryKey as string | undefined)
        : artifact === 'metrics'
          ? (artifacts.metricsKey as string | undefined)
          : undefined;
    if (!key) throw notFound('Performance artifact not found');
    const buffer = await this.storage.get(key);
    const text = buffer.toString('utf8');
    try {
      return { key, content: JSON.parse(text) as unknown };
    } catch {
      return { key, content: text };
    }
  }

  async cancelRun(projectId: string, runId: string) {
    const run = await this.getRunRow(projectId, runId);
    if (['succeeded', 'failed', 'cancelled', 'error'].includes(run.status)) {
      return run;
    }
    const [updated] = await this.db.db
      .update(perfRuns)
      .set({
        status: 'cancelled',
        error: 'Cancelled by user',
        finishedAt: run.status === 'queued' ? new Date() : run.finishedAt,
        updatedAt: new Date(),
      })
      .where(eq(perfRuns.id, runId))
      .returning();
    return updated;
  }

  async retryRun(projectId: string, userId: string, runId: string) {
    const run = await this.getRunRow(projectId, runId);
    if (['queued', 'running'].includes(run.status)) {
      throw conflict('Performance run is still in progress');
    }
    if (!run.scenarioId) {
      throw validationError(undefined, '场景已删除，无法重试');
    }
    return this.createRun(projectId, userId, run.scenarioId, {
      ...(run.environmentId ? { environmentId: run.environmentId } : {}),
      trigger: 'retry',
      name: `${run.name}（重试）`,
    });
  }

  async regenerateInterpretation(projectId: string, runId: string) {
    const run = await this.getRunRow(projectId, runId);
    if (!['succeeded', 'failed'].includes(run.status)) {
      throw validationError(undefined, '只有已完成的运行才能生成 AI 解读');
    }
    const metrics = run.metrics as unknown as PerfMetrics;
    if (!metrics || (metrics.totalRequests <= 0 && metrics.durationMs <= 0)) {
      throw validationError(undefined, '运行结果为空，无法生成解读');
    }
    const baselineComparison = await this.resolveBaselineComparison(run, metrics);
    const interpretation = await this.generateInterpretation(
      run,
      metrics,
      run.thresholdResults,
      baselineComparison,
      run.timeSeries,
    );
    await this.db.db
      .update(perfRuns)
      .set({
        baselineComparison: baselineComparison as unknown as Record<string, unknown>,
        aiInterpretation: interpretation as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(perfRuns.id, runId));
    return this.getRunDetail(projectId, runId);
  }

  // ---------- Baselines ----------

  async createBaselineFromRun(
    projectId: string,
    userId: string,
    runId: string,
    input: { name?: string } = {},
  ) {
    const run = await this.getRunRow(projectId, runId);
    if (!['succeeded', 'failed'].includes(run.status)) {
      throw validationError(undefined, '只有已完成的运行才能设为基线');
    }
    if (!run.passedThresholds) {
      throw validationError(undefined, '只有阈值达标的成功运行才能设为基线');
    }
    if (!run.scenarioId) {
      throw validationError(undefined, '运行缺少关联场景，无法设为基线');
    }
    const metrics = run.metrics as unknown as PerfMetrics;
    if (!metrics || metrics.totalRequests <= 0) {
      throw validationError(undefined, '运行没有有效指标，无法设为基线');
    }
    const [created] = await this.db.db
      .insert(perfBaselines)
      .values({
        id: uuidv7(),
        projectId,
        scenarioId: run.scenarioId,
        scenarioVersion: run.scenarioVersion,
        environmentId: run.environmentId,
        runId: run.id,
        name: input.name?.trim() || `${run.scenarioName} 基线（v${run.scenarioVersion}）`,
        status: 'pending',
        metrics: metrics as unknown as Record<string, unknown>,
        thresholds: run.thresholds,
        createdBy: userId,
      })
      .returning();
    return created;
  }

  async listBaselines(projectId: string, filters: BaselineFilters) {
    const conditions = [eq(perfBaselines.projectId, projectId)];
    if (filters.scenarioId) conditions.push(eq(perfBaselines.scenarioId, filters.scenarioId));
    if (filters.environmentId) {
      conditions.push(eq(perfBaselines.environmentId, filters.environmentId));
    }
    if (filters.status) conditions.push(eq(perfBaselines.status, filters.status));
    return this.db.db
      .select({
        ...getTableColumns(perfBaselines),
        scenarioName: perfScenarios.name,
        environmentName: environments.name,
      })
      .from(perfBaselines)
      .leftJoin(perfScenarios, eq(perfBaselines.scenarioId, perfScenarios.id))
      .leftJoin(environments, eq(perfBaselines.environmentId, environments.id))
      .where(and(...conditions))
      .orderBy(desc(perfBaselines.createdAt), desc(perfBaselines.id));
  }

  private async getBaselineRow(projectId: string, baselineId: string): Promise<BaselineRow> {
    const [row] = await this.db.db
      .select()
      .from(perfBaselines)
      .where(and(eq(perfBaselines.id, baselineId), eq(perfBaselines.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Performance baseline not found');
    return row;
  }

  async activateBaseline(projectId: string, baselineId: string, userId: string) {
    const baseline = await this.getBaselineRow(projectId, baselineId);
    if (baseline.status === 'active') return baseline;
    const envCondition = baseline.environmentId
      ? eq(perfBaselines.environmentId, baseline.environmentId)
      : isNull(perfBaselines.environmentId);
    return this.db.db.transaction(async (tx) => {
      await tx
        .update(perfBaselines)
        .set({ status: 'archived', updatedAt: new Date() })
        .where(
          and(
            eq(perfBaselines.projectId, projectId),
            eq(perfBaselines.scenarioId, baseline.scenarioId),
            eq(perfBaselines.status, 'active'),
            envCondition,
            ne(perfBaselines.id, baselineId),
          ),
        );
      const [updated] = await tx
        .update(perfBaselines)
        .set({
          status: 'active',
          activatedBy: userId,
          activatedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(perfBaselines.id, baselineId))
        .returning();
      return updated;
    });
  }

  async archiveBaseline(projectId: string, baselineId: string) {
    await this.getBaselineRow(projectId, baselineId);
    const [updated] = await this.db.db
      .update(perfBaselines)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(perfBaselines.id, baselineId))
      .returning();
    return updated;
  }
}

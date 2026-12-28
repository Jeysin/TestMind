import { Injectable } from '@nestjs/common';
import { type FixtureConfig, type FixtureStep, normalizeFixtureConfig } from '@testmind/core';
import { executeApiCase, type RunnerCase } from '@testmind/runner-api';
import { uuidv7 } from '@testmind/shared';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dataFixtures, type environments, fixtureRuns } from '../../db/schema';
import { DataSeedScriptsService } from './data-seed-scripts.service';
import { maskResolvedValue, sanitizeErrorMessage } from './data-utils';

type EnvironmentRow = typeof environments.$inferSelect;
export type DataFixtureRow = typeof dataFixtures.$inferSelect;

export interface FixtureExecutionContext {
  projectId: string;
  environment: EnvironmentRow;
  secrets: Record<string, string>;
  variables?: Record<string, string>;
  datasetRow?: Record<string, unknown>;
  builtins: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  allowPrivateNetwork?: boolean;
  actorId?: string | null;
  shouldCancel?: () => Promise<boolean>;
}

export interface FixtureStepEvidence {
  index: number;
  name?: string;
  kind: 'http' | 'db_seed';
  method: string;
  path?: string;
  seedScriptId?: string;
  status: 'passed' | 'failed' | 'error';
  durationMs: number;
  request?: Record<string, unknown>;
  response?: Record<string, unknown> | null;
  assertions?: unknown[];
  extractedVariables?: Record<string, string>;
  affectedRows?: number;
  error?: string;
  blockedReason?: Record<string, unknown>;
}

export interface FixtureRunOutcome {
  fixtureId: string | null;
  fixtureName: string;
  phase: 'setup' | 'teardown';
  scope: 'run' | 'case' | 'test';
  status: 'passed' | 'failed' | 'error';
  steps: FixtureStepEvidence[];
  extracted: Record<string, string>;
  durationMs: number;
  error?: string;
  fixtureRunId: string | null;
  fixtureSnapshot: Record<string, unknown>;
}

export interface ExecuteFixtureInput {
  fixture: Pick<DataFixtureRow, 'id' | 'name' | 'version' | 'config'>;
  phase: 'setup' | 'teardown';
  scope: 'run' | 'case' | 'test';
  context: FixtureExecutionContext;
  runId?: string | null;
  resultId?: string | null;
  persist?: boolean;
}

@Injectable()
export class FixtureExecutorService {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DbService,
    private readonly seedScripts: DataSeedScriptsService,
  ) {}

  parseConfig(fixture: Pick<DataFixtureRow, 'config'>): FixtureConfig {
    return normalizeFixtureConfig(fixture.config).config;
  }

  async execute(input: ExecuteFixtureInput): Promise<FixtureRunOutcome> {
    const { fixture, phase, scope, context } = input;
    const fixtureConfig = this.parseConfig(fixture);
    const steps = phase === 'setup' ? fixtureConfig.setupSteps : fixtureConfig.teardownSteps;
    const startedAt = Date.now();
    const evidence: FixtureStepEvidence[] = [];
    const extracted: Record<string, string> = {};
    const currentVariables: Record<string, string> = {};
    for (const variable of fixtureConfig.variables ?? []) {
      if (variable.example !== undefined)
        currentVariables[variable.name] = String(variable.example);
    }
    Object.assign(currentVariables, context.variables ?? {});
    for (const [key, value] of Object.entries(context.datasetRow ?? {})) {
      if (value !== undefined && value !== null) {
        currentVariables[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
      }
    }
    let status: FixtureRunOutcome['status'] = 'passed';
    let errorMessage = '';

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const stepStartedAt = Date.now();
      if (context.shouldCancel && (await context.shouldCancel().catch(() => false))) {
        status = 'error';
        errorMessage = 'Cancelled by user';
        evidence.push({
          index,
          ...(step.name ? { name: step.name } : {}),
          kind: step.kind === 'db_seed' ? 'db_seed' : 'http',
          method: step.method,
          ...(step.path ? { path: step.path } : {}),
          status: 'error',
          durationMs: Date.now() - stepStartedAt,
          error: 'Cancelled by user',
        });
        break;
      }
      if (step.kind === 'db_seed') {
        const stepEvidence = await this.executeSeedStep(
          step,
          index,
          context,
          currentVariables,
          phase,
        );
        evidence.push(stepEvidence);
        if (stepEvidence.status !== 'passed') {
          status = 'failed';
          errorMessage = stepEvidence.error ?? '数据准备步骤失败';
          break;
        }
        continue;
      }
      const runnerCase: RunnerCase = {
        id: fixture.id,
        name: step.name ?? `${fixture.name} step ${index + 1}`,
        method: step.method,
        path: step.path,
        request: step.request as RunnerCase['request'],
        assertions: step.assertions as unknown as RunnerCase['assertions'],
        variables: fixtureConfig.variables,
        scripts: step.scripts,
        extractions: step.extractions as unknown as RunnerCase['extractions'],
      };
      const result = await executeApiCase({
        case: runnerCase,
        environment: {
          baseUrl: context.environment.baseUrl,
          variables: context.environment.variables ?? {},
        },
        secrets: context.secrets,
        datasetRow: context.datasetRow,
        extraVariables: currentVariables,
        builtins: context.builtins,
        timeoutMs: step.timeoutMs ?? context.timeoutMs ?? this.config.runnerTimeoutMs,
        retries: context.retries ?? 0,
        allowPrivateNetwork: context.allowPrivateNetwork ?? this.config.ssrfAllowPrivateNetwork,
      });
      const maskedExtracted: Record<string, string> = {};
      for (const [key, value] of Object.entries(result.extractedVariables ?? {})) {
        maskedExtracted[key] = maskResolvedValue(value);
        currentVariables[key] = value;
        extracted[key] = value;
      }
      const stepEvidence: FixtureStepEvidence = {
        index,
        ...(step.name ? { name: step.name } : {}),
        kind: 'http',
        method: step.method,
        path: step.path,
        status:
          result.status === 'passed' ? 'passed' : result.status === 'failed' ? 'failed' : 'error',
        durationMs: Date.now() - stepStartedAt,
        request: result.request,
        ...(result.response
          ? { response: result.response as unknown as Record<string, unknown> }
          : { response: null }),
        assertions: result.assertions as unknown[],
        ...(Object.keys(maskedExtracted).length > 0 ? { extractedVariables: maskedExtracted } : {}),
        ...(result.error ? { error: result.error } : {}),
        ...(result.blockedReason
          ? { blockedReason: result.blockedReason as unknown as Record<string, unknown> }
          : {}),
      };
      evidence.push(stepEvidence);
      if (result.status !== 'passed') {
        status = result.status === 'failed' ? 'failed' : 'error';
        errorMessage =
          result.error ??
          result.assertions.find((item) => !item.passed)?.message ??
          `夹具步骤失败（${step.method} ${step.path}）`;
        break;
      }
    }

    const durationMs = Date.now() - startedAt;
    const fixtureSnapshot = {
      id: fixture.id,
      name: fixture.name,
      version: fixture.version,
      config: fixtureConfig,
    };
    let fixtureRunId: string | null = null;
    if (input.persist !== false) {
      fixtureRunId = uuidv7();
      await this.db.db.insert(fixtureRuns).values({
        id: fixtureRunId,
        projectId: context.projectId,
        environmentId: context.environment.id,
        runId: input.runId ?? null,
        resultId: input.resultId ?? null,
        fixtureId: fixture.id,
        fixtureSnapshot,
        scope,
        phase,
        status,
        steps: evidence as unknown[],
        durationMs,
        error: errorMessage || null,
      });
    }
    return {
      fixtureId: fixture.id,
      fixtureName: fixture.name,
      phase,
      scope,
      status,
      steps: evidence,
      extracted,
      durationMs,
      ...(errorMessage ? { error: errorMessage } : {}),
      fixtureRunId,
      fixtureSnapshot,
    };
  }

  private async executeSeedStep(
    step: FixtureStep,
    index: number,
    context: FixtureExecutionContext,
    variables: Record<string, string>,
    phase: 'setup' | 'teardown',
  ): Promise<FixtureStepEvidence> {
    const startedAt = Date.now();
    const seedScriptId = step.seedScriptId ?? '';
    try {
      const result = await this.seedScripts.execute(
        context.projectId,
        seedScriptId,
        context.environment.id,
        {
          phase,
          actorId: context.actorId ?? null,
          variables: {
            ...(context.environment.variables ?? {}),
            ...variables,
            ...context.builtins,
          },
        },
      );
      return {
        index,
        ...(step.name ? { name: step.name } : {}),
        kind: 'db_seed',
        method: 'SEED',
        seedScriptId,
        status: result.status,
        durationMs: Date.now() - startedAt,
        affectedRows: result.affectedRows,
        ...(result.error ? { error: result.error } : {}),
      };
    } catch (error) {
      return {
        index,
        ...(step.name ? { name: step.name } : {}),
        kind: 'db_seed',
        method: 'SEED',
        seedScriptId,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        error: sanitizeErrorMessage(error),
      };
    }
  }
}

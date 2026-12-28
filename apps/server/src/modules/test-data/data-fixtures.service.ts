import { Injectable } from '@nestjs/common';
import {
  computeFixtureProvides,
  createRunBuiltins,
  normalizeDataPolicy,
  normalizeFixtureConfig,
} from '@testmind/core';
import { ERROR_CODES, uuidv7 } from '@testmind/shared';
import { and, eq, isNull, or } from 'drizzle-orm';
import { AppError, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  dataFixtures,
  dataFixtureVersions,
  environments,
  fixtureRuns,
  secrets,
  testCases,
  testPlans,
  testSuites,
} from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { AuditService } from '../audit/audit.service';
import { DataSeedScriptsService } from './data-seed-scripts.service';
import { type DataFixtureRow, FixtureExecutorService } from './fixture-executor.service';

export interface FixtureInput {
  name?: string;
  description?: string;
  config?: unknown;
  source?: 'human' | 'ai';
  confidence?: number;
  rationale?: string;
}

export interface FixtureUsage {
  cases: Array<{ id: string; name: string }>;
  suites: Array<{ id: string; name: string }>;
  plans: Array<{ id: string; name: string }>;
}

@Injectable()
export class DataFixturesService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly executor: FixtureExecutorService,
    private readonly seedScripts: DataSeedScriptsService,
    private readonly audit: AuditService,
  ) {}

  async list(projectId: string, filters: { status?: string; source?: string; q?: string } = {}) {
    const rows = await this.db.db
      .select()
      .from(dataFixtures)
      .where(eq(dataFixtures.projectId, projectId))
      .orderBy(dataFixtures.createdAt);
    const usages = await this.buildUsageMap(projectId);
    return rows
      .filter((row) => (filters.status ? row.status === filters.status : true))
      .filter((row) => (filters.source ? row.source === filters.source : true))
      .filter((row) =>
        filters.q ? row.name.toLowerCase().includes(filters.q.toLowerCase()) : true,
      )
      .map((row) => ({
        ...row,
        referenceCount:
          (usages.get(row.id)?.cases.length ?? 0) +
          (usages.get(row.id)?.suites.length ?? 0) +
          (usages.get(row.id)?.plans.length ?? 0),
      }));
  }

  async getRow(projectId: string, fixtureId: string): Promise<DataFixtureRow> {
    const [row] = await this.db.db
      .select()
      .from(dataFixtures)
      .where(and(eq(dataFixtures.id, fixtureId), eq(dataFixtures.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Data fixture not found');
    return row;
  }

  private async buildUsageMap(projectId: string): Promise<Map<string, FixtureUsage>> {
    const map = new Map<string, FixtureUsage>();
    const usage = (fixtureId: string): FixtureUsage => {
      let entry = map.get(fixtureId);
      if (!entry) {
        entry = { cases: [], suites: [], plans: [] };
        map.set(fixtureId, entry);
      }
      return entry;
    };
    const cases = await this.db.db
      .select({ id: testCases.id, name: testCases.name, fixtureIds: testCases.fixtureIds })
      .from(testCases)
      .where(eq(testCases.projectId, projectId));
    for (const row of cases) {
      for (const id of row.fixtureIds ?? []) {
        usage(id).cases.push({ id: row.id, name: row.name });
      }
    }
    const suites = await this.db.db
      .select({ id: testSuites.id, name: testSuites.name, fixtureIds: testSuites.fixtureIds })
      .from(testSuites)
      .where(eq(testSuites.projectId, projectId));
    for (const row of suites) {
      for (const id of row.fixtureIds ?? []) usage(id).suites.push({ id: row.id, name: row.name });
    }
    const plans = await this.db.db
      .select({ id: testPlans.id, name: testPlans.name, fixtureIds: testPlans.fixtureIds })
      .from(testPlans)
      .where(eq(testPlans.projectId, projectId));
    for (const row of plans) {
      for (const id of row.fixtureIds ?? []) usage(id).plans.push({ id: row.id, name: row.name });
    }
    return map;
  }

  async getUsage(projectId: string, fixtureId: string): Promise<FixtureUsage> {
    const map = await this.buildUsageMap(projectId);
    return map.get(fixtureId) ?? { cases: [], suites: [], plans: [] };
  }

  async getDetail(projectId: string, fixtureId: string) {
    const row = await this.getRow(projectId, fixtureId);
    const usage = await this.getUsage(projectId, fixtureId);
    const versions = await this.db.db
      .select({
        id: dataFixtureVersions.id,
        version: dataFixtureVersions.version,
        changeSummary: dataFixtureVersions.changeSummary,
        createdBy: dataFixtureVersions.createdBy,
        createdAt: dataFixtureVersions.createdAt,
      })
      .from(dataFixtureVersions)
      .where(eq(dataFixtureVersions.fixtureId, fixtureId))
      .orderBy(dataFixtureVersions.version);
    return { ...row, usage, versions };
  }

  private async validateConfig(projectId: string, rawConfig: unknown) {
    const { config, issues } = normalizeFixtureConfig(rawConfig);
    if (issues.length > 0) {
      throw validationError({ issues }, `数据夹具校验失败：${issues.join('；')}`);
    }
    for (const step of [...config.setupSteps, ...config.teardownSteps]) {
      if (step.kind === 'db_seed' && step.seedScriptId) {
        await this.seedScripts.getRow(projectId, step.seedScriptId);
      }
    }
    return { config, provides: computeFixtureProvides(config) };
  }

  private snapshot(row: {
    name: string;
    description: string;
    config: unknown;
    provides: string[];
    source: string;
    version: number;
    rationale?: string;
  }) {
    return {
      name: row.name,
      description: row.description,
      config: row.config,
      provides: row.provides,
      source: row.source,
      version: row.version,
      rationale: row.rationale ?? '',
    };
  }

  async create(
    projectId: string,
    actor: { id: string | null; email?: string },
    input: FixtureInput,
  ) {
    const name = input.name?.trim();
    if (!name) throw validationError(undefined, '数据夹具名称不能为空');
    const { config, provides } = await this.validateConfig(projectId, input.config);
    const id = uuidv7();
    const [created] = await this.db.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(dataFixtures)
        .values({
          id,
          projectId,
          name: name.slice(0, 200),
          description: input.description ?? '',
          type: 'api',
          source: input.source === 'ai' ? 'ai' : 'human',
          status: 'draft',
          version: 1,
          config: config as unknown as Record<string, unknown>,
          provides,
          confidence: input.confidence ?? 1,
          rationale: input.rationale ?? '',
          validationReport: { valid: true, warnings: [], errors: [] },
          createdBy: actor.id ?? null,
        })
        .returning();
      await tx.insert(dataFixtureVersions).values({
        id: uuidv7(),
        fixtureId: id,
        projectId,
        version: 1,
        snapshot: this.snapshot({
          name: row.name,
          description: row.description,
          config: row.config,
          provides: row.provides,
          source: row.source,
          version: row.version,
          rationale: row.rationale,
        }),
        changeSummary: input.source === 'ai' ? 'AI 生成草图' : '创建数据夹具',
        createdBy: actor.id ?? null,
      });
      return [row];
    });
    await this.audit.record({
      projectId,
      actorId: actor.id ?? null,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.create',
      resourceType: 'data_fixture',
      resourceId: created.id,
      detail: { name: created.name, source: created.source },
    });
    return created;
  }

  async update(
    projectId: string,
    fixtureId: string,
    actor: { id: string; email?: string },
    input: FixtureInput,
  ) {
    const existing = await this.getRow(projectId, fixtureId);
    const name = input.name?.trim() || existing.name;
    const { config, provides } = await this.validateConfig(
      projectId,
      input.config !== undefined ? input.config : existing.config,
    );
    const changed =
      name !== existing.name ||
      (input.description ?? existing.description) !== existing.description ||
      JSON.stringify(config) !== JSON.stringify(existing.config);
    const nextVersion = changed ? existing.version + 1 : existing.version;
    const nextStatus = changed && existing.status === 'approved' ? 'draft' : existing.status;
    const [updated] = await this.db.db.transaction(async (tx) => {
      const [row] = await tx
        .update(dataFixtures)
        .set({
          name: name.slice(0, 200),
          description: input.description ?? existing.description,
          config: config as unknown as Record<string, unknown>,
          provides,
          status: nextStatus,
          version: nextVersion,
          ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
          updatedAt: new Date(),
        })
        .where(eq(dataFixtures.id, fixtureId))
        .returning();
      if (changed) {
        await tx.insert(dataFixtureVersions).values({
          id: uuidv7(),
          fixtureId,
          projectId,
          version: nextVersion,
          snapshot: this.snapshot({
            name: row.name,
            description: row.description,
            config: row.config,
            provides: row.provides,
            source: row.source,
            version: row.version,
            rationale: row.rationale,
          }),
          changeSummary: `更新数据夹具（版本 ${nextVersion}）`,
          createdBy: actor.id,
        });
      }
      return [row];
    });
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.update',
      resourceType: 'data_fixture',
      resourceId: fixtureId,
      detail: { name: updated.name, version: updated.version, status: updated.status },
    });
    return updated;
  }

  async listVersions(projectId: string, fixtureId: string) {
    await this.getRow(projectId, fixtureId);
    return this.db.db
      .select()
      .from(dataFixtureVersions)
      .where(
        and(
          eq(dataFixtureVersions.fixtureId, fixtureId),
          eq(dataFixtureVersions.projectId, projectId),
        ),
      )
      .orderBy(dataFixtureVersions.version);
  }

  async approve(projectId: string, fixtureId: string, actor: { id: string; email?: string }) {
    const existing = await this.getRow(projectId, fixtureId);
    if (existing.status === 'archived') {
      throw validationError(undefined, '已归档的数据夹具不能批准');
    }
    const { config } = await this.validateConfig(projectId, existing.config);
    if (config.setupSteps.length === 0 && config.teardownSteps.length === 0) {
      throw validationError(undefined, '数据夹具至少需要一个步骤');
    }
    const requiresConfirmation = [...config.setupSteps, ...config.teardownSteps].some(
      (step) =>
        step.kind === 'db_seed' ||
        ['DELETE', 'PUT', 'PATCH'].includes(step.method) ||
        (step.request?.body !== undefined && step.method !== 'GET'),
    );
    const [updated] = await this.db.db
      .update(dataFixtures)
      .set({
        status: 'approved',
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        validationReport: {
          ...(existing.validationReport ?? {}),
          valid: true,
          requiresConfirmation,
        },
        updatedAt: new Date(),
      })
      .where(eq(dataFixtures.id, fixtureId))
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.approve',
      resourceType: 'data_fixture',
      resourceId: fixtureId,
      detail: { name: updated.name, requiresConfirmation },
    });
    return updated;
  }

  async archive(projectId: string, fixtureId: string, actor: { id: string; email?: string }) {
    await this.getRow(projectId, fixtureId);
    const [updated] = await this.db.db
      .update(dataFixtures)
      .set({
        status: 'archived',
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(dataFixtures.id, fixtureId))
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.archive',
      resourceType: 'data_fixture',
      resourceId: fixtureId,
    });
    return updated;
  }

  async remove(projectId: string, fixtureId: string, actor: { id: string; email?: string }) {
    await this.getRow(projectId, fixtureId);
    const usage = await this.getUsage(projectId, fixtureId);
    const referenceCount = usage.cases.length + usage.suites.length + usage.plans.length;
    if (referenceCount > 0) {
      throw new AppError(
        ERROR_CODES.DATA_FIXTURE_IN_USE,
        `数据夹具仍被 ${referenceCount} 处引用，请先解绑后再删除`,
        400,
        usage,
      );
    }
    await this.db.db.delete(dataFixtures).where(eq(dataFixtures.id, fixtureId));
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.delete',
      resourceType: 'data_fixture',
      resourceId: fixtureId,
    });
    return { ok: true };
  }

  private async loadSecrets(projectId: string, environmentId: string) {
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
      } catch {
        // ignore broken secret
      }
    };
    for (const row of rows.filter((item) => item.environmentId === null)) apply(row);
    for (const row of rows.filter((item) => item.environmentId === environmentId)) apply(row);
    return result;
  }

  async testRun(
    projectId: string,
    fixtureId: string,
    environmentId: string,
    actor: { id: string; email?: string },
  ) {
    const fixture = await this.getRow(projectId, fixtureId);
    if (fixture.status === 'archived') {
      throw validationError(undefined, '已归档的数据夹具不能试运行');
    }
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!environment) throw notFound('Environment not found');
    const policy = normalizeDataPolicy(environment.dataPolicy);
    if (policy.provisioningMode === 'read_only') {
      throw new AppError(
        ERROR_CODES.DATA_READINESS_BLOCKED_ENV_READ_ONLY,
        '只读环境禁止执行数据夹具试运行',
        400,
      );
    }
    const secretValues = await this.loadSecrets(projectId, environmentId);
    const builtins = createRunBuiltins(uuidv7());
    const context = {
      projectId,
      environment,
      secrets: secretValues,
      variables: { ...(environment.variables ?? {}), ...builtins },
      builtins,
      actorId: actor.id,
    };
    const setup = await this.executor.execute({
      fixture,
      phase: 'setup',
      scope: 'test',
      context,
    });
    const teardown = await this.executor.execute({
      fixture,
      phase: 'teardown',
      scope: 'test',
      context: {
        ...context,
        variables: {
          ...(context.variables ?? {}),
          ...setup.extracted,
        },
      },
    });
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_fixture.test_run',
      resourceType: 'data_fixture',
      resourceId: fixtureId,
      detail: { environmentId, setup: setup.status, teardown: teardown.status },
    });
    return { setup, teardown };
  }

  async listFixtureRuns(
    projectId: string,
    filters: { runId?: string; resultId?: string; fixtureId?: string; limit?: number },
  ) {
    const conditions = [eq(fixtureRuns.projectId, projectId)];
    if (filters.runId) conditions.push(eq(fixtureRuns.runId, filters.runId));
    if (filters.resultId) conditions.push(eq(fixtureRuns.resultId, filters.resultId));
    if (filters.fixtureId) conditions.push(eq(fixtureRuns.fixtureId, filters.fixtureId));
    return this.db.db
      .select()
      .from(fixtureRuns)
      .where(and(...conditions))
      .orderBy(fixtureRuns.executedAt)
      .limit(Math.max(1, Math.min(500, filters.limit ?? 200)));
  }

  async exportFixture(projectId: string, fixtureId: string) {
    const fixture = await this.getRow(projectId, fixtureId);
    return {
      format: 'testmind-data-fixture',
      exportVersion: 1,
      name: fixture.name,
      description: fixture.description,
      config: fixture.config,
      provides: fixture.provides,
      source: fixture.source,
      rationale: fixture.rationale,
    };
  }

  async importFixture(
    projectId: string,
    actor: { id: string; email?: string },
    payload: Record<string, unknown>,
  ) {
    if (payload.format !== 'testmind-data-fixture') {
      throw validationError(undefined, '不支持的夹具模板格式');
    }
    const name =
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : `导入夹具 ${new Date().toISOString()}`;
    const baseName = name.slice(0, 180);
    const existing = await this.list(projectId);
    let finalName = baseName;
    let counter = 2;
    while (existing.some((item) => item.name === finalName)) {
      finalName = `${baseName} (${counter})`;
      counter += 1;
    }
    return this.create(projectId, actor, {
      name: finalName,
      description: typeof payload.description === 'string' ? payload.description : '',
      config: payload.config,
      source: 'human',
      rationale: typeof payload.rationale === 'string' ? payload.rationale : '',
    });
  }

  async listRunsForFixture(projectId: string, fixtureId: string) {
    return this.db.db
      .select()
      .from(fixtureRuns)
      .where(and(eq(fixtureRuns.projectId, projectId), eq(fixtureRuns.fixtureId, fixtureId)))
      .orderBy(fixtureRuns.executedAt)
      .limit(50);
  }

  /** Ensures referenced fixtures exist in the project and have the expected status. */
  async validateFixtureRefs(
    projectId: string,
    fixtureIds: string[],
    options: { allowUnapproved?: boolean } = {},
  ) {
    const unique = [...new Set(fixtureIds)];
    if (unique.length === 0) return [];
    const rows = await this.db.db
      .select()
      .from(dataFixtures)
      .where(eq(dataFixtures.projectId, projectId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const missing = unique.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw validationError({ missing }, `未知的数据夹具：${missing.join(', ')}`);
    }
    for (const id of unique) {
      const fixture = byId.get(id);
      if (!fixture) continue;
      if (fixture.status === 'archived') {
        throw new AppError(
          ERROR_CODES.DATA_FIXTURE_ARCHIVED,
          `数据夹具 ${fixture.name} 已归档`,
          400,
        );
      }
      if (!options.allowUnapproved && fixture.status !== 'approved') {
        throw new AppError(
          ERROR_CODES.DATA_FIXTURE_NOT_APPROVED,
          `数据夹具 ${fixture.name} 尚未批准`,
          400,
        );
      }
    }
    return unique;
  }
}

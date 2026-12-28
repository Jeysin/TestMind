import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createRunBuiltins } from '@testmind/core';
import { uuidv7 } from '@testmind/shared';
import { and, asc, eq, lte } from 'drizzle-orm';
import { notFound } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dataCleanupJobs, dataFixtures, environments, secrets } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { logger } from '../../logger';
import { FixtureExecutorService } from './fixture-executor.service';

type CleanupJobRow = typeof dataCleanupJobs.$inferSelect;

@Injectable()
export class DataLifecycleService implements OnModuleInit, OnModuleDestroy {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);
  private timer: NodeJS.Timeout | null = null;
  private processing = false;

  constructor(
    private readonly db: DbService,
    private readonly fixtures: FixtureExecutorService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.VITEST ||
      process.env.DISABLE_CLEANUP_WORKER === 'true'
    ) {
      return;
    }
    this.timer = setInterval(() => {
      void this.processDueJobs().catch((error) => {
        logger.warn({ err: error }, 'data cleanup worker failed');
      });
    }, 15_000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async scheduleCleanup(input: {
    projectId: string;
    environmentId?: string | null;
    runId?: string | null;
    fixtureId?: string | null;
    resultId?: string | null;
    scope?: 'run' | 'case';
    variables?: Record<string, string>;
    builtins?: Record<string, string>;
    delaySeconds?: number;
    maxAttempts?: number;
  }) {
    const scheduledAt = new Date(Date.now() + (input.delaySeconds ?? 0) * 1000);
    const [created] = await this.db.db
      .insert(dataCleanupJobs)
      .values({
        id: uuidv7(),
        projectId: input.projectId,
        environmentId: input.environmentId ?? null,
        runId: input.runId ?? null,
        fixtureId: input.fixtureId ?? null,
        status: 'pending',
        attempts: 0,
        maxAttempts: Math.max(1, Math.min(10, input.maxAttempts ?? 3)),
        scheduledAt,
        payload: {
          fixtureId: input.fixtureId ?? null,
          resultId: input.resultId ?? null,
          scope: input.scope ?? 'run',
          variables: input.variables ?? {},
          builtins: input.builtins ?? createRunBuiltins(input.runId ?? uuidv7()),
        },
      })
      .returning();
    return created;
  }

  async listJobs(projectId: string, status?: string) {
    const conditions = [eq(dataCleanupJobs.projectId, projectId)];
    if (status) conditions.push(eq(dataCleanupJobs.status, status));
    return this.db.db
      .select()
      .from(dataCleanupJobs)
      .where(and(...conditions))
      .orderBy(asc(dataCleanupJobs.createdAt))
      .limit(200);
  }

  async getJobRow(projectId: string, jobId: string) {
    const [row] = await this.db.db
      .select()
      .from(dataCleanupJobs)
      .where(and(eq(dataCleanupJobs.id, jobId), eq(dataCleanupJobs.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Cleanup job not found');
    return row;
  }

  async retryJob(projectId: string, jobId: string, immediate = true) {
    const row = await this.getJobRow(projectId, jobId);
    const [updated] = await this.db.db
      .update(dataCleanupJobs)
      .set({
        status: 'pending',
        attempts: 0,
        scheduledAt: immediate ? new Date() : new Date(Date.now() + 30_000),
        lastError: '',
        updatedAt: new Date(),
      })
      .where(eq(dataCleanupJobs.id, row.id))
      .returning();
    if (immediate) {
      await this.processDueJobs(new Set([row.id]));
      return this.getJobRow(projectId, jobId);
    }
    return updated;
  }

  async processDueJobs(onlyIds?: Set<string>): Promise<number> {
    if (this.processing) return 0;
    this.processing = true;
    let processed = 0;
    try {
      const jobs = await this.db.db
        .select()
        .from(dataCleanupJobs)
        .where(
          and(eq(dataCleanupJobs.status, 'pending'), lte(dataCleanupJobs.scheduledAt, new Date())),
        )
        .orderBy(asc(dataCleanupJobs.scheduledAt))
        .limit(20);
      for (const job of jobs) {
        if (onlyIds && !onlyIds.has(job.id)) continue;
        processed += 1;
        await this.runCleanupJob(job);
      }
      return processed;
    } finally {
      this.processing = false;
    }
  }

  private async loadSecrets(projectId: string, environmentId: string) {
    const rows = await this.db.db
      .select()
      .from(secrets)
      .where(and(eq(secrets.projectId, projectId), eq(secrets.environmentId, environmentId)));
    const result: Record<string, string> = {};
    for (const row of rows) {
      try {
        result[row.key] = this.cipher.decrypt(row.valueEncrypted);
      } catch {
        // ignore
      }
    }
    return result;
  }

  private async runCleanupJob(job: CleanupJobRow): Promise<void> {
    const payload = (job.payload ?? {}) as Record<string, unknown>;
    const fixtureId =
      job.fixtureId ?? (typeof payload.fixtureId === 'string' ? payload.fixtureId : null);
    const attempts = job.attempts + 1;
    try {
      if (!fixtureId) throw new Error('清理任务缺少夹具');
      if (!job.environmentId) throw new Error('清理任务缺少环境');
      const [fixture] = await this.db.db
        .select()
        .from(dataFixtures)
        .where(and(eq(dataFixtures.id, fixtureId), eq(dataFixtures.projectId, job.projectId)))
        .limit(1);
      if (!fixture) throw new Error('清理任务关联的数据夹具已删除');
      const [environment] = await this.db.db
        .select()
        .from(environments)
        .where(eq(environments.id, job.environmentId))
        .limit(1);
      if (!environment) throw new Error('清理任务关联的环境已删除');
      const secretValues = await this.loadSecrets(job.projectId, environment.id);
      const outcome = await this.fixtures.execute({
        fixture,
        phase: 'teardown',
        scope: payload.scope === 'case' ? 'case' : 'run',
        context: {
          projectId: job.projectId,
          environment,
          secrets: secretValues,
          variables: {
            ...((payload.variables as Record<string, string> | undefined) ?? {}),
            ...((payload.builtins as Record<string, string> | undefined) ?? {}),
          },
          builtins:
            (payload.builtins as Record<string, string> | undefined) ??
            createRunBuiltins(job.runId ?? job.id),
        },
        runId: job.runId,
        resultId: typeof payload.resultId === 'string' ? payload.resultId : null,
      });
      if (outcome.status === 'passed') {
        await this.db.db
          .update(dataCleanupJobs)
          .set({ status: 'done', attempts, lastError: '', updatedAt: new Date() })
          .where(eq(dataCleanupJobs.id, job.id));
      } else {
        await this.markJobFailure(job, attempts, outcome.error ?? '清理失败');
      }
    } catch (error) {
      await this.markJobFailure(
        job,
        attempts,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async markJobFailure(job: CleanupJobRow, attempts: number, message: string) {
    const exhausted = attempts >= job.maxAttempts;
    await this.db.db
      .update(dataCleanupJobs)
      .set({
        status: exhausted ? 'failed' : 'pending',
        attempts,
        lastError: message.slice(0, 500),
        scheduledAt: exhausted ? job.scheduledAt : new Date(Date.now() + 60_000 * attempts),
        updatedAt: new Date(),
      })
      .where(eq(dataCleanupJobs.id, job.id));
  }
}

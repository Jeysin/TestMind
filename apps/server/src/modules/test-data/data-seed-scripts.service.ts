import { Injectable } from '@nestjs/common';
import { normalizeDataPolicy } from '@testmind/core';
import { ERROR_CODES, uuidv7 } from '@testmind/shared';
import { and, eq } from 'drizzle-orm';
import mysql from 'mysql2/promise';
import { Client as PgClient } from 'pg';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { dataSeedScripts, environments, seedRuns } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DataSourcesService } from './data-sources.service';
import { sanitizeErrorMessage } from './data-utils';
import { bindNamedParams, validateSeedStatements } from './sql-guard';

export interface SeedScriptInput {
  name?: string;
  description?: string;
  environmentId?: string | null;
  config?: {
    sourceId?: string;
    sql?: string;
    teardownSql?: string;
    params?: Record<string, string>;
  };
}

export interface SeedExecutionResult {
  status: 'passed' | 'failed' | 'error';
  affectedRows: number;
  durationMs: number;
  statementCount: number;
  error?: string;
  code?: string;
}

type SeedScriptRow = typeof dataSeedScripts.$inferSelect;

@Injectable()
export class DataSeedScriptsService {
  constructor(
    private readonly db: DbService,
    private readonly sources: DataSourcesService,
    private readonly audit: AuditService,
  ) {}

  private async validateInput(projectId: string, input: SeedScriptInput, existing?: SeedScriptRow) {
    const name = (input.name ?? existing?.name ?? '').trim();
    if (!name) throw validationError(undefined, '数据准备脚本名称不能为空');
    const environmentId =
      input.environmentId !== undefined ? input.environmentId : (existing?.environmentId ?? null);
    if (environmentId) {
      const [env] = await this.db.db
        .select({ id: environments.id })
        .from(environments)
        .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
        .limit(1);
      if (!env) throw validationError(undefined, '指定的环境不存在');
    }
    const mergedConfig = {
      ...((existing?.config ?? {}) as Record<string, unknown>),
      ...(input.config ?? {}),
    };
    const sourceId = typeof mergedConfig.sourceId === 'string' ? mergedConfig.sourceId.trim() : '';
    const sql = typeof mergedConfig.sql === 'string' ? mergedConfig.sql : '';
    const teardownSql =
      typeof mergedConfig.teardownSql === 'string' ? mergedConfig.teardownSql : '';
    if (!sourceId) throw validationError(undefined, '数据准备脚本必须绑定数据源');
    if (!sql.trim() && !teardownSql.trim()) {
      throw validationError(undefined, '数据准备脚本至少需要配置 SQL 或清理 SQL');
    }
    const sourceRow = await this.sources.getRow(projectId, sourceId);
    const dialect = sourceRow.type === 'mysql' ? 'mysql' : 'postgres';
    if (sql.trim()) validateSeedStatements(sql, dialect);
    if (teardownSql.trim()) validateSeedStatements(teardownSql, dialect);
    const params: Record<string, string> = {};
    if (
      mergedConfig.params &&
      typeof mergedConfig.params === 'object' &&
      !Array.isArray(mergedConfig.params)
    ) {
      for (const [key, value] of Object.entries(mergedConfig.params as Record<string, unknown>)) {
        if (typeof value === 'string') params[key] = value;
      }
    }
    return {
      name,
      description: input.description ?? existing?.description ?? '',
      environmentId,
      config: {
        sourceId,
        sql: sql.trim(),
        ...(teardownSql.trim() ? { teardownSql: teardownSql.trim() } : {}),
        ...(Object.keys(params).length > 0 ? { params } : {}),
      },
    };
  }

  async list(projectId: string) {
    return this.db.db
      .select()
      .from(dataSeedScripts)
      .where(eq(dataSeedScripts.projectId, projectId))
      .orderBy(dataSeedScripts.createdAt);
  }

  async getRow(projectId: string, scriptId: string): Promise<SeedScriptRow> {
    const [row] = await this.db.db
      .select()
      .from(dataSeedScripts)
      .where(and(eq(dataSeedScripts.id, scriptId), eq(dataSeedScripts.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Data seed script not found');
    return row;
  }

  async create(projectId: string, actor: { id: string; email?: string }, input: SeedScriptInput) {
    const validated = await this.validateInput(projectId, input);
    const [duplicate] = await this.db.db
      .select({ id: dataSeedScripts.id })
      .from(dataSeedScripts)
      .where(
        and(eq(dataSeedScripts.projectId, projectId), eq(dataSeedScripts.name, validated.name)),
      )
      .limit(1);
    if (duplicate) throw conflict('数据准备脚本名称已存在');
    const [created] = await this.db.db
      .insert(dataSeedScripts)
      .values({
        id: uuidv7(),
        projectId,
        environmentId: validated.environmentId,
        name: validated.name,
        description: validated.description,
        config: validated.config,
        status: 'draft',
        version: 1,
        createdBy: actor.id,
      })
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_seed_script.create',
      resourceType: 'data_seed_script',
      resourceId: created.id,
      detail: { name: created.name },
    });
    return created;
  }

  async update(projectId: string, scriptId: string, input: SeedScriptInput) {
    const existing = await this.getRow(projectId, scriptId);
    const validated = await this.validateInput(projectId, input, existing);
    const [updated] = await this.db.db
      .update(dataSeedScripts)
      .set({
        name: validated.name,
        description: validated.description,
        environmentId: validated.environmentId,
        config: validated.config,
        status: existing.status === 'approved' ? 'draft' : existing.status,
        version: existing.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(dataSeedScripts.id, scriptId))
      .returning();
    return updated;
  }

  async approve(projectId: string, scriptId: string, actor: { id: string; email?: string }) {
    const existing = await this.getRow(projectId, scriptId);
    if (existing.status === 'archived') {
      throw validationError(undefined, '已归档的脚本不能批准');
    }
    const [updated] = await this.db.db
      .update(dataSeedScripts)
      .set({
        status: 'approved',
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(dataSeedScripts.id, scriptId))
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_seed_script.approve',
      resourceType: 'data_seed_script',
      resourceId: scriptId,
    });
    return updated;
  }

  async archive(projectId: string, scriptId: string, actor: { id: string; email?: string }) {
    await this.getRow(projectId, scriptId);
    const [updated] = await this.db.db
      .update(dataSeedScripts)
      .set({
        status: 'archived',
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(dataSeedScripts.id, scriptId))
      .returning();
    return updated;
  }

  async remove(projectId: string, scriptId: string, actor: { id: string; email?: string }) {
    await this.getRow(projectId, scriptId);
    await this.db.db.delete(dataSeedScripts).where(eq(dataSeedScripts.id, scriptId));
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_seed_script.delete',
      resourceType: 'data_seed_script',
      resourceId: scriptId,
    });
    return { ok: true };
  }

  async execute(
    projectId: string,
    scriptId: string,
    environmentId: string,
    options: {
      phase?: 'setup' | 'teardown';
      runId?: string;
      actorId?: string | null;
      variables?: Record<string, string>;
    } = {},
  ): Promise<SeedExecutionResult> {
    const script = await this.getRow(projectId, scriptId);
    if (script.status !== 'approved') {
      throw new AppError(ERROR_CODES.DATA_FIXTURE_NOT_APPROVED, '数据准备脚本尚未批准', 400);
    }
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!environment) throw notFound('Environment not found');
    const policy = normalizeDataPolicy(environment.dataPolicy);
    if (policy.provisioningMode !== 'allow' || !policy.allowSeedScripts) {
      throw new AppError(
        ERROR_CODES.DATA_READINESS_BLOCKED_ENV_READ_ONLY,
        '当前环境未开启受控数据准备（Seed），禁止执行数据准备脚本',
        400,
      );
    }
    if (script.environmentId && script.environmentId !== environmentId) {
      throw validationError(undefined, '数据准备脚本与该环境不匹配');
    }
    const config = script.config as {
      sourceId?: string;
      sql?: string;
      teardownSql?: string;
      params?: Record<string, string>;
    };
    const phase = options.phase ?? 'setup';
    const sqlText = phase === 'teardown' ? (config.teardownSql ?? '') : (config.sql ?? '');
    if (!sqlText.trim()) {
      return { status: 'passed', affectedRows: 0, durationMs: 0, statementCount: 0 };
    }
    const sourceId = config.sourceId ?? '';
    if (!sourceId) {
      throw validationError(undefined, '数据准备脚本未绑定数据源');
    }
    const sourceRow = await this.sources.getRow(projectId, sourceId);
    const sourceConfig = await this.sources.getConfig(projectId, sourceId);
    const dialect = sourceRow.type === 'mysql' ? 'mysql' : 'postgres';
    const statements = validateSeedStatements(sqlText, dialect);
    const startedAt = Date.now();
    const variables = options.variables ?? {};
    const renderedParams: Record<string, string> = {};
    for (const [key, template] of Object.entries(config.params ?? {})) {
      renderedParams[key] = template.replace(
        /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,
        (token, name: string) => (variables[name] !== undefined ? variables[name] : token),
      );
    }
    let affectedRows = 0;
    let status: SeedExecutionResult['status'] = 'passed';
    let errorMessage = '';
    const secretValues = [sourceConfig.password];
    try {
      if (dialect === 'postgres') {
        const client = new PgClient({
          host: sourceConfig.host,
          port: sourceConfig.port ?? 5432,
          database: sourceConfig.database,
          user: sourceConfig.user,
          password: sourceConfig.password,
          ssl: sourceConfig.ssl ? { rejectUnauthorized: false } : undefined,
          connectionTimeoutMillis: sourceConfig.queryTimeoutMs ?? 5000,
          statement_timeout: sourceConfig.queryTimeoutMs ?? 10_000,
        });
        try {
          await client.connect();
          await client.query('BEGIN');
          for (const statement of statements) {
            const bound = bindNamedParams(statement, renderedParams, 'postgres');
            const result = await client.query(bound.sql, bound.values);
            affectedRows += result.rowCount ?? 0;
          }
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        } finally {
          await client.end().catch(() => undefined);
        }
      } else {
        const connection = await mysql.createConnection({
          host: sourceConfig.host,
          port: sourceConfig.port ?? 3306,
          database: sourceConfig.database,
          user: sourceConfig.user,
          password: sourceConfig.password,
          ssl: sourceConfig.ssl ? {} : undefined,
          connectTimeout: sourceConfig.queryTimeoutMs ?? 5000,
        });
        try {
          await connection.beginTransaction();
          for (const statement of statements) {
            const bound = bindNamedParams(statement, renderedParams, 'mysql');
            const [result] = await connection.query(bound.sql, bound.values);
            const header = result as { affectedRows?: number };
            affectedRows += Number(header.affectedRows ?? 0);
          }
          await connection.commit();
        } catch (error) {
          await connection.rollback().catch(() => undefined);
          throw error;
        } finally {
          await connection.end().catch(() => undefined);
        }
      }
    } catch (error) {
      status = 'failed';
      errorMessage = sanitizeErrorMessage(error, secretValues);
    }
    const durationMs = Date.now() - startedAt;
    const summary: Record<string, unknown> = {
      phase,
      statementCount: statements.length,
      durationMs,
      version: script.version,
    };
    await this.db.db.insert(seedRuns).values({
      id: uuidv7(),
      projectId,
      environmentId,
      seedScriptId: script.id,
      runId: options.runId ?? null,
      status,
      affectedRows,
      summary,
      error: errorMessage || null,
      executedBy: options.actorId ?? null,
    });
    await this.audit.record({
      projectId,
      actorId: options.actorId ?? null,
      action: 'data_seed_script.execute',
      resourceType: 'data_seed_script',
      resourceId: script.id,
      detail: { environmentId, phase, status, affectedRows },
    });
    return {
      status,
      affectedRows,
      durationMs,
      statementCount: statements.length,
      ...(errorMessage ? { error: errorMessage } : {}),
    };
  }
}

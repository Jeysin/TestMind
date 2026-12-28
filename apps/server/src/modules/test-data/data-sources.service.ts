import { Injectable } from '@nestjs/common';
import { ERROR_CODES, uuidv7 } from '@testmind/shared';
import { and, count, eq } from 'drizzle-orm';
import mysql from 'mysql2/promise';
import { Client as PgClient } from 'pg';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dataResources, dataSources } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { AuditService } from '../audit/audit.service';
import { sanitizeErrorMessage } from './data-utils';

export type DataSourceType = 'postgres' | 'mysql';

export interface DataSourceConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
  allowTables?: string[];
  connectTimeoutMs?: number;
  queryTimeoutMs?: number;
}

export interface DataSourceInput {
  name?: string;
  type?: DataSourceType;
  config?: Partial<DataSourceConfig>;
}

export interface MaskedDataSource {
  id: string;
  projectId: string;
  name: string;
  type: string;
  status: string;
  lastTestedAt: Date | null;
  lastError: string;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  config: {
    host: string;
    port: number;
    database: string;
    user: string;
    ssl?: boolean;
    allowTables?: string[];
    connectTimeoutMs?: number;
    queryTimeoutMs?: number;
    hasPassword: boolean;
  };
}

const DEFAULT_PORTS: Record<DataSourceType, number> = { postgres: 5432, mysql: 3306 };

@Injectable()
export class DataSourcesService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private assertType(type: string | undefined): DataSourceType {
    return type === 'mysql' ? 'mysql' : 'postgres';
  }

  private validateConfig(input: Partial<DataSourceConfig> | undefined, type: DataSourceType) {
    if (!input || typeof input !== 'object') {
      throw validationError(undefined, '数据源配置不能为空');
    }
    const host = typeof input.host === 'string' ? input.host.trim() : '';
    const database = typeof input.database === 'string' ? input.database.trim() : '';
    const user = typeof input.user === 'string' ? input.user.trim() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (!host || !database || !user || !password) {
      throw validationError(undefined, '数据源需要 host / database / user / password');
    }
    const port = input.port !== undefined ? Number(input.port) : DEFAULT_PORTS[type];
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw validationError(undefined, '数据源端口无效');
    }
    const allowTables = Array.isArray(input.allowTables)
      ? input.allowTables
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 200)
      : [];
    const timeout = Number(input.queryTimeoutMs ?? 5000);
    return {
      host,
      port,
      database,
      user,
      password,
      ...(input.ssl === true ? { ssl: true } : {}),
      ...(allowTables.length > 0 ? { allowTables } : {}),
      ...(Number.isFinite(timeout) && timeout > 0
        ? { queryTimeoutMs: Math.min(60_000, Math.max(500, Math.round(timeout))) }
        : {}),
    } satisfies DataSourceConfig;
  }

  private maskRow(row: typeof dataSources.$inferSelect): MaskedDataSource {
    let config: Partial<DataSourceConfig> = {};
    try {
      config = JSON.parse(this.cipher.decrypt(row.configEncrypted)) as DataSourceConfig;
    } catch {
      config = {};
    }
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      type: row.type,
      status: row.status,
      lastTestedAt: row.lastTestedAt,
      lastError: row.lastError,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      config: {
        host: config.host ?? '',
        port: config.port ?? DEFAULT_PORTS[this.assertType(row.type)],
        database: config.database ?? '',
        user: config.user ?? '',
        ...(config.ssl ? { ssl: true } : {}),
        ...(config.allowTables ? { allowTables: config.allowTables } : {}),
        ...(config.queryTimeoutMs ? { queryTimeoutMs: config.queryTimeoutMs } : {}),
        hasPassword: Boolean(config.password),
      },
    };
  }

  async list(projectId: string): Promise<MaskedDataSource[]> {
    const rows = await this.db.db
      .select()
      .from(dataSources)
      .where(eq(dataSources.projectId, projectId))
      .orderBy(dataSources.createdAt);
    return rows.map((row) => this.maskRow(row));
  }

  async getRow(projectId: string, sourceId: string) {
    const [row] = await this.db.db
      .select()
      .from(dataSources)
      .where(and(eq(dataSources.id, sourceId), eq(dataSources.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Data source not found');
    return row;
  }

  async getConfig(projectId: string, sourceId: string): Promise<DataSourceConfig> {
    const row = await this.getRow(projectId, sourceId);
    try {
      return JSON.parse(this.cipher.decrypt(row.configEncrypted)) as DataSourceConfig;
    } catch (error) {
      throw new AppError(
        ERROR_CODES.DATA_QUERY_REJECTED,
        `数据源配置解密失败：${sanitizeErrorMessage(error)}`,
        400,
      );
    }
  }

  async create(projectId: string, actor: { id: string; email?: string }, input: DataSourceInput) {
    const name = input.name?.trim();
    if (!name) throw validationError(undefined, '数据源名称不能为空');
    const type = this.assertType(input.type);
    const config = this.validateConfig(input.config, type);
    const [existing] = await this.db.db
      .select({ id: dataSources.id })
      .from(dataSources)
      .where(and(eq(dataSources.projectId, projectId), eq(dataSources.name, name)))
      .limit(1);
    if (existing) throw conflict('数据源名称已存在');
    const [created] = await this.db.db
      .insert(dataSources)
      .values({
        id: uuidv7(),
        projectId,
        name,
        type,
        configEncrypted: this.cipher.encrypt(JSON.stringify(config)),
        status: 'unknown',
        createdBy: actor.id,
      })
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_source.create',
      resourceType: 'data_source',
      resourceId: created.id,
      detail: { name, type },
    });
    return this.maskRow(created);
  }

  async update(
    projectId: string,
    actor: { id: string; email?: string },
    sourceId: string,
    input: DataSourceInput,
  ) {
    const existing = await this.getRow(projectId, sourceId);
    const name = input.name?.trim() || existing.name;
    if (name !== existing.name) {
      const [duplicate] = await this.db.db
        .select({ id: dataSources.id })
        .from(dataSources)
        .where(and(eq(dataSources.projectId, projectId), eq(dataSources.name, name)))
        .limit(1);
      if (duplicate) throw conflict('数据源名称已存在');
    }
    const type = this.assertType(input.type ?? existing.type);
    let encrypted = existing.configEncrypted;
    if (input.config) {
      const current = await this.getConfig(projectId, sourceId);
      const merged = { ...current, ...input.config };
      if (!input.config.password) merged.password = current.password;
      const config = this.validateConfig(merged, type);
      encrypted = this.cipher.encrypt(JSON.stringify(config));
    }
    const [updated] = await this.db.db
      .update(dataSources)
      .set({
        name,
        type,
        configEncrypted: encrypted,
        ...(input.config ? { status: 'unknown', lastError: '' } : {}),
        updatedAt: new Date(),
      })
      .where(eq(dataSources.id, sourceId))
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_source.update',
      resourceType: 'data_source',
      resourceId: sourceId,
      detail: { name, type },
    });
    return this.maskRow(updated);
  }

  async remove(projectId: string, actor: { id: string; email?: string }, sourceId: string) {
    await this.getRow(projectId, sourceId);
    const [ref] = await this.db.db
      .select({ value: count() })
      .from(dataResources)
      .where(and(eq(dataResources.projectId, projectId), eq(dataResources.sourceId, sourceId)));
    const referenced = Number(ref?.value ?? 0);
    if (referenced > 0) {
      throw new AppError(
        ERROR_CODES.DATA_SOURCE_IN_USE,
        `数据源仍被 ${referenced} 个数据资源引用，请先解绑后再删除`,
        400,
        { referenced },
      );
    }
    await this.db.db.delete(dataSources).where(eq(dataSources.id, sourceId));
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_source.delete',
      resourceType: 'data_source',
      resourceId: sourceId,
    });
    return { ok: true };
  }

  async testConnection(
    projectId: string,
    sourceId: string,
    actor?: { id: string; email?: string },
  ) {
    const row = await this.getRow(projectId, sourceId);
    const config = await this.getConfig(projectId, sourceId);
    const type = this.assertType(row.type);
    const startedAt = Date.now();
    let ok = false;
    let errorMessage = '';
    try {
      if (type === 'postgres') {
        const client = new PgClient({
          host: config.host,
          port: config.port ?? 5432,
          database: config.database,
          user: config.user,
          password: config.password,
          ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
          connectionTimeoutMillis: 5000,
          statement_timeout: config.queryTimeoutMs ?? 5000,
        });
        try {
          await client.connect();
          await client.query('BEGIN TRANSACTION READ ONLY');
          await client.query('SELECT 1');
          await client.query('ROLLBACK');
          ok = true;
        } finally {
          await client.end().catch(() => undefined);
        }
      } else {
        const connection = await mysql.createConnection({
          host: config.host,
          port: config.port ?? 3306,
          database: config.database,
          user: config.user,
          password: config.password,
          ssl: config.ssl ? {} : undefined,
          connectTimeout: 5000,
        });
        try {
          await connection.query('SET SESSION TRANSACTION READ ONLY');
          await connection.query('START TRANSACTION READ ONLY');
          await connection.query('SELECT 1');
          await connection.query('ROLLBACK');
          ok = true;
        } finally {
          await connection.end().catch(() => undefined);
        }
      }
    } catch (error) {
      errorMessage = sanitizeErrorMessage(error, [config.password]);
    }
    const [updated] = await this.db.db
      .update(dataSources)
      .set({
        status: ok ? 'ok' : 'error',
        lastTestedAt: new Date(),
        lastError: ok ? '' : errorMessage,
        updatedAt: new Date(),
      })
      .where(eq(dataSources.id, sourceId))
      .returning();
    if (actor) {
      await this.audit.record({
        projectId,
        actorId: actor.id,
        actorEmail: actor.email ?? null,
        action: 'data_source.test_connection',
        resourceType: 'data_source',
        resourceId: sourceId,
        detail: { ok, durationMs: Date.now() - startedAt },
      });
    }
    return {
      ok,
      latencyMs: Date.now() - startedAt,
      error: ok ? undefined : errorMessage,
      source: this.maskRow(updated),
    };
  }
}

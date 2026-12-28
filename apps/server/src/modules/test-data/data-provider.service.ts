import { Injectable } from '@nestjs/common';
import { generateBuiltinValue } from '@testmind/core';
import { executeApiCase, type RunnerCase } from '@testmind/runner-api';
import { BLOCKED_REASON_CODES, type BlockedReasonCode, DATA_LIMITS } from '@testmind/shared';
import { eq } from 'drizzle-orm';
import mysql from 'mysql2/promise';
import { Client as PgClient } from 'pg';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dataResources, type environments } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { DataSourcesService } from './data-sources.service';
import {
  getByPath,
  maskResolvedValue,
  sanitizeErrorMessage,
  stringifyResolved,
  validateResolvedValue,
} from './data-utils';
import { assertReadOnlySelect, bindNamedParams } from './sql-guard';

export type DataResource = typeof dataResources.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;

export class ResourceResolutionError extends Error {
  constructor(
    public readonly code: BlockedReasonCode,
    message: string,
  ) {
    super(message);
    this.name = 'ResourceResolutionError';
  }
}

export interface ResolvedResourceValue {
  value: string;
  maskedValue: string;
  durationMs: number;
  sensitive: boolean;
}

export interface ResourceResolveContext {
  projectId: string;
  environment: EnvironmentRow;
  variables: Record<string, string>;
  secrets: Record<string, string>;
  allowPrivateNetwork?: boolean;
}

@Injectable()
export class DataProviderService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly sources: DataSourcesService,
  ) {}

  async resolve(
    resource: DataResource,
    ctx: ResourceResolveContext,
  ): Promise<ResolvedResourceValue> {
    const startedAt = Date.now();
    try {
      let value: string;
      switch (resource.type) {
        case 'static':
          value = this.resolveStatic(resource);
          break;
        case 'generator':
          value = this.resolveGenerator(resource);
          break;
        case 'sql':
          value = await this.resolveSql(resource, ctx);
          break;
        case 'http':
          value = await this.resolveHttp(resource, ctx);
          break;
        default:
          throw new ResourceResolutionError(
            BLOCKED_REASON_CODES.RESOURCE_INVALID,
            `不支持的数据资源类型：${resource.type}`,
          );
      }
      const validation = validateResolvedValue(value, resource.validation ?? {});
      if (!validation.ok) {
        throw new ResourceResolutionError(
          BLOCKED_REASON_CODES.RESOURCE_INVALID,
          `数据资源 ${resource.name} 校验失败：${validation.reason ?? '值不符合规则'}`,
        );
      }
      await this.recordStatus(resource, 'ok', '');
      return {
        value,
        maskedValue: maskResolvedValue(value, resource.sensitive),
        durationMs: Date.now() - startedAt,
        sensitive: resource.sensitive,
      };
    } catch (error) {
      const normalized =
        error instanceof ResourceResolutionError
          ? error
          : new ResourceResolutionError(
              BLOCKED_REASON_CODES.RESOURCE_ERROR,
              sanitizeErrorMessage(error, [ctx.secrets?.password ?? '']),
            );
      if (
        normalized.code === BLOCKED_REASON_CODES.RESOURCE_EMPTY ||
        normalized.code === BLOCKED_REASON_CODES.RESOURCE_INVALID
      ) {
        await this.recordStatus(
          resource,
          normalized.code === 'resource_empty' ? 'empty' : 'error',
          normalized.message,
        );
      } else {
        await this.recordStatus(resource, 'error', normalized.message);
      }
      throw normalized;
    }
  }

  private resolveStatic(resource: DataResource): string {
    if (!resource.valueEncrypted) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_INVALID,
        `数据资源 ${resource.name} 未配置静态值`,
      );
    }
    try {
      const value = this.cipher.decrypt(resource.valueEncrypted);
      if (value === '') {
        throw new ResourceResolutionError(
          BLOCKED_REASON_CODES.RESOURCE_EMPTY,
          `数据资源 ${resource.name} 值为空`,
        );
      }
      return value;
    } catch (error) {
      if (error instanceof ResourceResolutionError) throw error;
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_INVALID,
        `数据资源 ${resource.name} 静态值解密失败`,
      );
    }
  }

  private resolveGenerator(resource: DataResource): string {
    const kind = typeof resource.config?.kind === 'string' ? resource.config.kind : 'uuid';
    const valid = ['uuid', 'timestamp', 'timestamp_suffix', 'random_digits', 'random_email'];
    if (!valid.includes(kind)) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_INVALID,
        `数据资源 ${resource.name} 生成器类型无效`,
      );
    }
    return generateBuiltinValue(kind);
  }

  private async resolveSql(resource: DataResource, ctx: ResourceResolveContext): Promise<string> {
    const config = resource.config ?? {};
    const sourceId = typeof config.sourceId === 'string' ? config.sourceId : resource.sourceId;
    if (!sourceId) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_INVALID,
        `数据资源 ${resource.name} 未绑定数据源`,
      );
    }
    const query = typeof config.query === 'string' ? config.query : '';
    const sourceRow = await this.sources.getRow(ctx.projectId, sourceId);
    const sourceConfig = await this.sources.getConfig(ctx.projectId, sourceId);
    const dialect = sourceRow.type === 'mysql' ? 'mysql' : 'postgres';
    const statement = assertReadOnlySelect(query, {
      dialect,
      allowTables: sourceConfig.allowTables ?? [],
    });
    const rawParams: Record<string, unknown> =
      config.params && typeof config.params === 'object' && !Array.isArray(config.params)
        ? (config.params as Record<string, unknown>)
        : {};
    const renderedParams: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(rawParams)) {
      const template = typeof rawValue === 'string' ? rawValue : String(rawValue ?? '');
      const rendered = template.replace(
        /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,
        (token, name: string) => (ctx.variables[name] !== undefined ? ctx.variables[name] : token),
      );
      renderedParams[key] = rendered;
    }
    const bound = bindNamedParams(statement, renderedParams, dialect);
    const timeoutMs = sourceConfig.queryTimeoutMs ?? DATA_LIMITS.defaultResourceQueryTimeoutMs;
    const maxRows = DATA_LIMITS.defaultResourceMaxRows;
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
          connectionTimeoutMillis: timeoutMs,
          statement_timeout: timeoutMs,
        });
        try {
          await client.connect();
          await client.query('BEGIN TRANSACTION READ ONLY');
          await client.query(`SET LOCAL statement_timeout = ${Math.round(timeoutMs)}`);
          const result = await client.query(bound.sql, bound.values);
          await client.query('ROLLBACK').catch(() => undefined);
          return this.extractSqlValue(resource, result.rows.slice(0, maxRows));
        } finally {
          await client.end().catch(() => undefined);
        }
      }
      const connection = await mysql.createConnection({
        host: sourceConfig.host,
        port: sourceConfig.port ?? 3306,
        database: sourceConfig.database,
        user: sourceConfig.user,
        password: sourceConfig.password,
        ssl: sourceConfig.ssl ? {} : undefined,
        connectTimeout: timeoutMs,
      });
      try {
        await connection.query('SET SESSION TRANSACTION READ ONLY');
        await connection.query('START TRANSACTION READ ONLY');
        const [rows] = await connection.query(bound.sql, bound.values);
        await connection.query('ROLLBACK').catch(() => undefined);
        const list = Array.isArray(rows) ? rows : [];
        return this.extractSqlValue(resource, list.slice(0, maxRows));
      } finally {
        await connection.end().catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof ResourceResolutionError) throw error;
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_ERROR,
        `数据资源 ${resource.name} 查询失败：${sanitizeErrorMessage(error, secretValues)}`,
      );
    }
  }

  private extractSqlValue(resource: DataResource, rows: unknown[]): string {
    if (rows.length === 0) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_EMPTY,
        `数据资源 ${resource.name} 未查询到数据`,
      );
    }
    const config = resource.config ?? {};
    const valuePath = typeof config.valuePath === 'string' ? config.valuePath : undefined;
    const column = typeof config.column === 'string' ? config.column : undefined;
    const row = rows[0] as Record<string, unknown> | unknown[];
    let raw: unknown;
    if (valuePath) {
      raw = getByPath(row, valuePath);
    } else if (column && !Array.isArray(row) && row && typeof row === 'object') {
      raw = row[column];
    } else if (Array.isArray(row)) {
      raw = row[0];
    } else if (row && typeof row === 'object') {
      raw = Object.values(row as Record<string, unknown>)[0];
    }
    const value = stringifyResolved(raw);
    if (value === '') {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_EMPTY,
        `数据资源 ${resource.name} 查询结果为空`,
      );
    }
    return value;
  }

  private async resolveHttp(resource: DataResource, ctx: ResourceResolveContext): Promise<string> {
    const config = resource.config ?? {};
    const path = typeof config.path === 'string' ? config.path.trim() : '';
    if (!path || /^https?:\/\//i.test(path)) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_INVALID,
        `数据资源 ${resource.name} 只允许使用相对环境 baseUrl 的路径`,
      );
    }
    if (!ctx.environment.baseUrl) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_ERROR,
        '当前环境未配置 baseUrl',
      );
    }
    const method =
      typeof config.method === 'string' && config.method.trim().toUpperCase()
        ? config.method.trim().toUpperCase()
        : 'GET';
    const runnerCase: RunnerCase = {
      name: resource.name,
      method,
      path,
      request: {
        ...(config.headers && typeof config.headers === 'object'
          ? { headers: config.headers as Record<string, string> }
          : {}),
        ...(config.query && typeof config.query === 'object'
          ? { query: config.query as Record<string, string> }
          : {}),
        ...(config.body !== undefined ? { body: config.body } : {}),
        ...(typeof config.auth === 'boolean' ? { auth: config.auth } : {}),
      },
      assertions: [],
      variables: [],
      scripts: {},
      extractions: [],
    };
    const result = await executeApiCase({
      case: runnerCase,
      environment: {
        baseUrl: ctx.environment.baseUrl,
        variables: ctx.environment.variables ?? {},
      },
      secrets: ctx.secrets,
      extraVariables: ctx.variables,
      timeoutMs: DATA_LIMITS.defaultResourceQueryTimeoutMs,
      retries: 0,
      allowPrivateNetwork: ctx.allowPrivateNetwork ?? this.config.ssrfAllowPrivateNetwork,
    });
    if (result.status !== 'passed' || !result.response) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_ERROR,
        `数据资源 ${resource.name} 请求失败：${result.error ?? result.blockedReason?.message ?? '请求异常'}`,
      );
    }
    if (result.response.status < 200 || result.response.status >= 300) {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_ERROR,
        `数据资源 ${resource.name} 返回非成功状态码 ${result.response.status}`,
      );
    }
    const valuePath = typeof config.valuePath === 'string' ? config.valuePath : undefined;
    const raw = valuePath ? getByPath(result.response.body, valuePath) : result.response.body;
    const value = stringifyResolved(raw);
    if (value === '') {
      throw new ResourceResolutionError(
        BLOCKED_REASON_CODES.RESOURCE_EMPTY,
        `数据资源 ${resource.name} 未提取到值`,
      );
    }
    return value;
  }

  private async recordStatus(
    resource: DataResource,
    status: 'ok' | 'empty' | 'error',
    error: string,
  ): Promise<void> {
    try {
      await this.db.db
        .update(dataResources)
        .set({
          lastStatus: status,
          lastCheckedAt: new Date(),
          lastError: error.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(eq(dataResources.id, resource.id));
    } catch {
      // status bookkeeping must never break resolution
    }
  }
}

import { Injectable } from '@nestjs/common';
import {
  createRunBuiltins,
  isGeneratorKind,
  isValidVariableName,
  normalizeDataPolicy,
} from '@testmind/core';
import { ERROR_CODES, uuidv7 } from '@testmind/shared';
import { and, eq, isNull, or } from 'drizzle-orm';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dataResources, dataResourceTemplates, environments, secrets } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { AuditService } from '../audit/audit.service';
import { DataProviderService, ResourceResolutionError } from './data-provider.service';
import { DataSourcesService } from './data-sources.service';
import { sanitizeErrorMessage } from './data-utils';
import { assertReadOnlySelect } from './sql-guard';

export type DataResourceType = 'static' | 'generator' | 'sql' | 'http';

export interface DataResourceInput {
  name?: string;
  description?: string;
  type?: DataResourceType;
  config?: Record<string, unknown>;
  value?: string;
  validation?: Record<string, unknown>;
  sensitive?: boolean;
  cacheTtlSeconds?: number;
  enabled?: boolean;
  sourceId?: string | null;
  templateId?: string | null;
}

type ResourceRow = typeof dataResources.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;

export interface ResourceTemplateInput {
  key?: string;
  description?: string;
  type?: DataResourceType;
  validation?: Record<string, unknown>;
  sensitive?: boolean;
}

@Injectable()
export class DataResourcesService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly providers: DataProviderService,
    private readonly sources: DataSourcesService,
  ) {}

  private assertType(type: string | undefined): DataResourceType {
    if (type === 'generator' || type === 'sql' || type === 'http') return type;
    return 'static';
  }

  async getEnvironment(projectId: string, environmentId: string): Promise<EnvironmentRow> {
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!environment) throw notFound('Environment not found');
    return environment;
  }

  async list(projectId: string, environmentId?: string) {
    const conditions = [eq(dataResources.projectId, projectId)];
    if (environmentId) conditions.push(eq(dataResources.environmentId, environmentId));
    const rows = await this.db.db
      .select()
      .from(dataResources)
      .where(and(...conditions))
      .orderBy(dataResources.createdAt);
    return rows.map((row) => this.maskRow(row));
  }

  private maskRow(row: ResourceRow) {
    const { valueEncrypted: _valueEncrypted, ...rest } = row;
    return { ...rest, hasValue: Boolean(row.valueEncrypted) };
  }

  async getRow(projectId: string, environmentId: string, resourceId: string): Promise<ResourceRow> {
    const [row] = await this.db.db
      .select()
      .from(dataResources)
      .where(
        and(
          eq(dataResources.id, resourceId),
          eq(dataResources.projectId, projectId),
          eq(dataResources.environmentId, environmentId),
        ),
      )
      .limit(1);
    if (!row) throw notFound('Data resource not found');
    return row;
  }

  async getByName(projectId: string, environmentId: string, name: string) {
    const [row] = await this.db.db
      .select()
      .from(dataResources)
      .where(
        and(
          eq(dataResources.projectId, projectId),
          eq(dataResources.environmentId, environmentId),
          eq(dataResources.name, name),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async validateConfig(
    projectId: string,
    type: DataResourceType,
    input: DataResourceInput,
    existing?: ResourceRow,
  ) {
    const config: Record<string, unknown> = {
      ...(existing?.config ?? {}),
      ...(input.config ?? {}),
    };
    let sourceId: string | null = input.sourceId ?? existing?.sourceId ?? null;
    if (type === 'generator') {
      const kind = typeof config.kind === 'string' ? config.kind : 'uuid';
      if (!isGeneratorKind(kind)) {
        throw validationError(undefined, `不支持的生成器类型：${kind}`);
      }
      config.kind = kind;
    } else if (type === 'sql') {
      if (typeof config.sourceId === 'string' && config.sourceId) {
        sourceId = config.sourceId;
      }
      if (!sourceId) {
        throw validationError(undefined, 'SQL 数据资源必须绑定数据源');
      }
      const sourceRow = await this.sources.getRow(projectId, sourceId);
      const sourceConfig = await this.sources.getConfig(projectId, sourceId);
      const query = typeof config.query === 'string' ? config.query : '';
      const statement = assertReadOnlySelect(query, {
        dialect: sourceRow.type === 'mysql' ? 'mysql' : 'postgres',
        allowTables: sourceConfig.allowTables ?? [],
      });
      config.sourceId = sourceId;
      config.query = statement;
      if (config.params !== undefined) {
        if (!config.params || typeof config.params !== 'object' || Array.isArray(config.params)) {
          throw validationError(undefined, 'SQL 参数 params 必须是对象');
        }
      }
      if (config.valuePath !== undefined && typeof config.valuePath !== 'string') {
        throw validationError(undefined, 'valuePath 必须是字符串');
      }
      if (config.column !== undefined && typeof config.column !== 'string') {
        throw validationError(undefined, 'column 必须是字符串');
      }
    } else if (type === 'http') {
      const path = typeof config.path === 'string' ? config.path.trim() : '';
      if (!path || /^https?:\/\//i.test(path) || !path.startsWith('/')) {
        throw validationError(undefined, 'HTTP 数据资源只允许以 / 开头的相对环境 baseUrl 路径');
      }
      const method = typeof config.method === 'string' ? config.method.trim().toUpperCase() : 'GET';
      if (!['GET', 'POST', 'HEAD'].includes(method)) {
        throw validationError(undefined, 'HTTP 数据资源仅允许 GET / POST / HEAD');
      }
      config.path = path;
      config.method = method;
      if (config.valuePath !== undefined && typeof config.valuePath !== 'string') {
        throw validationError(undefined, 'valuePath 必须是字符串');
      }
    } else if (type === 'static') {
      const value = input.value ?? (existing ? this.decryptValue(existing) : undefined);
      if (!value || value.trim() === '') {
        throw validationError(undefined, '静态数据资源必须提供 value');
      }
    }
    return { config, sourceId };
  }

  private decryptValue(row: ResourceRow): string | undefined {
    if (!row.valueEncrypted) return undefined;
    try {
      return this.cipher.decrypt(row.valueEncrypted);
    } catch {
      return undefined;
    }
  }

  private validateResourceName(name: string | undefined): string {
    const normalized = name?.trim() ?? '';
    if (!normalized || !isValidVariableName(normalized)) {
      throw validationError(undefined, '数据资源名称必须符合变量命名规则且不能以 __ 开头');
    }
    return normalized;
  }

  async create(
    projectId: string,
    environmentId: string,
    actor: { id: string; email?: string },
    input: DataResourceInput,
  ) {
    await this.getEnvironment(projectId, environmentId);
    const name = this.validateResourceName(input.name);
    const type = this.assertType(input.type);
    const { config, sourceId } = await this.validateConfig(projectId, type, input);
    if (input.templateId) {
      await this.getTemplateRow(projectId, input.templateId);
    }
    const [existing] = await this.db.db
      .select({ id: dataResources.id })
      .from(dataResources)
      .where(and(eq(dataResources.environmentId, environmentId), eq(dataResources.name, name)))
      .limit(1);
    if (existing) throw conflict(`当前环境已存在数据资源 ${name}`);
    const [created] = await this.db.db
      .insert(dataResources)
      .values({
        id: uuidv7(),
        projectId,
        environmentId,
        sourceId,
        templateId: input.templateId ?? null,
        name,
        description: input.description ?? '',
        type,
        config,
        valueEncrypted: type === 'static' && input.value ? this.cipher.encrypt(input.value) : null,
        validation: input.validation ?? {},
        sensitive: input.sensitive === true,
        cacheTtlSeconds: Math.max(0, Math.min(86_400, Number(input.cacheTtlSeconds ?? 0) || 0)),
        enabled: input.enabled !== false,
        createdBy: actor.id,
      })
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_resource.create',
      resourceType: 'data_resource',
      resourceId: created.id,
      detail: { name, type, environmentId },
    });
    return this.maskRow(created);
  }

  async update(
    projectId: string,
    environmentId: string,
    resourceId: string,
    actor: { id: string; email?: string },
    input: DataResourceInput,
  ) {
    const existing = await this.getRow(projectId, environmentId, resourceId);
    const name = input.name !== undefined ? this.validateResourceName(input.name) : existing.name;
    if (name !== existing.name) {
      const [duplicate] = await this.db.db
        .select({ id: dataResources.id })
        .from(dataResources)
        .where(and(eq(dataResources.environmentId, environmentId), eq(dataResources.name, name)))
        .limit(1);
      if (duplicate) throw conflict(`当前环境已存在数据资源 ${name}`);
    }
    const type = input.type ? this.assertType(input.type) : this.assertType(existing.type);
    if (input.templateId) await this.getTemplateRow(projectId, input.templateId);
    const { config, sourceId } = await this.validateConfig(projectId, type, input, existing);
    let valueEncrypted = existing.valueEncrypted;
    if (type === 'static') {
      if (input.value !== undefined) {
        valueEncrypted = input.value.trim()
          ? this.cipher.encrypt(input.value)
          : existing.valueEncrypted;
      }
    } else {
      valueEncrypted = null;
    }
    const [updated] = await this.db.db
      .update(dataResources)
      .set({
        name,
        description: input.description ?? existing.description,
        type,
        config,
        sourceId,
        templateId: input.templateId !== undefined ? input.templateId : existing.templateId,
        valueEncrypted,
        validation: input.validation ?? existing.validation,
        sensitive: input.sensitive ?? existing.sensitive,
        cacheTtlSeconds:
          input.cacheTtlSeconds !== undefined
            ? Math.max(0, Math.min(86_400, Number(input.cacheTtlSeconds) || 0))
            : existing.cacheTtlSeconds,
        enabled: input.enabled ?? existing.enabled,
        updatedAt: new Date(),
      })
      .where(eq(dataResources.id, resourceId))
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_resource.update',
      resourceType: 'data_resource',
      resourceId,
      detail: { name, type, environmentId },
    });
    return this.maskRow(updated);
  }

  async remove(
    projectId: string,
    environmentId: string,
    resourceId: string,
    actor: { id: string; email?: string },
  ) {
    await this.getRow(projectId, environmentId, resourceId);
    await this.db.db.delete(dataResources).where(eq(dataResources.id, resourceId));
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_resource.delete',
      resourceType: 'data_resource',
      resourceId,
      detail: { environmentId },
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

  async preview(
    projectId: string,
    environmentId: string,
    resourceId: string,
    actor?: { id: string; email?: string },
  ) {
    const environment = await this.getEnvironment(projectId, environmentId);
    const resource = await this.getRow(projectId, environmentId, resourceId);
    const secretValues = await this.loadSecrets(projectId, environmentId);
    const builtins = createRunBuiltins(uuidv7());
    try {
      const resolved = await this.providers.resolve(resource, {
        projectId,
        environment,
        variables: {
          ...(environment.variables ?? {}),
          ...secretValues,
          ...builtins,
        },
        secrets: secretValues,
        allowPrivateNetwork: this.config.ssrfAllowPrivateNetwork,
      });
      if (actor) {
        await this.audit.record({
          projectId,
          actorId: actor.id,
          actorEmail: actor.email ?? null,
          action: 'data_resource.preview',
          resourceType: 'data_resource',
          resourceId,
          detail: { environmentId, status: 'ok' },
        });
      }
      return {
        status: 'ok' as const,
        valueMasked: resolved.maskedValue,
        sensitive: resolved.sensitive,
        durationMs: resolved.durationMs,
      };
    } catch (error) {
      const code = error instanceof ResourceResolutionError ? error.code : 'resource_error';
      const message = sanitizeErrorMessage(error);
      if (actor) {
        await this.audit.record({
          projectId,
          actorId: actor.id,
          actorEmail: actor.email ?? null,
          action: 'data_resource.preview',
          resourceType: 'data_resource',
          resourceId,
          detail: { environmentId, status: 'error', code },
        });
      }
      return { status: 'error' as const, code, message, durationMs: 0 };
    }
  }

  // ---------- Multi-environment resource templates (P2) ----------

  private async getTemplateRow(projectId: string, templateId: string) {
    const [row] = await this.db.db
      .select()
      .from(dataResourceTemplates)
      .where(
        and(
          eq(dataResourceTemplates.id, templateId),
          eq(dataResourceTemplates.projectId, projectId),
        ),
      )
      .limit(1);
    if (!row) throw notFound('Data resource template not found');
    return row;
  }

  async listTemplates(projectId: string) {
    const templates = await this.db.db
      .select()
      .from(dataResourceTemplates)
      .where(eq(dataResourceTemplates.projectId, projectId))
      .orderBy(dataResourceTemplates.createdAt);
    const resources = await this.db.db
      .select({
        id: dataResources.id,
        name: dataResources.name,
        environmentId: dataResources.environmentId,
        type: dataResources.type,
        enabled: dataResources.enabled,
        lastStatus: dataResources.lastStatus,
        templateId: dataResources.templateId,
      })
      .from(dataResources)
      .where(eq(dataResources.projectId, projectId));
    return templates.map((template) => ({
      ...template,
      bindings: resources
        .filter((resource) => resource.templateId === template.id || resource.name === template.key)
        .map((resource) => ({
          resourceId: resource.id,
          environmentId: resource.environmentId,
          name: resource.name,
          type: resource.type,
          enabled: resource.enabled,
          lastStatus: resource.lastStatus,
        })),
    }));
  }

  async createTemplate(
    projectId: string,
    actor: { id: string; email?: string },
    input: ResourceTemplateInput,
  ) {
    const key = input.key?.trim() ?? '';
    if (!isValidVariableName(key)) {
      throw validationError(undefined, '模板 key 必须符合变量命名规则');
    }
    const [existing] = await this.db.db
      .select({ id: dataResourceTemplates.id })
      .from(dataResourceTemplates)
      .where(
        and(eq(dataResourceTemplates.projectId, projectId), eq(dataResourceTemplates.key, key)),
      )
      .limit(1);
    if (existing) throw conflict(`资源模板 ${key} 已存在`);
    const type = this.assertType(input.type);
    const [created] = await this.db.db
      .insert(dataResourceTemplates)
      .values({
        id: uuidv7(),
        projectId,
        key,
        description: input.description ?? '',
        type,
        validation: input.validation ?? {},
        sensitive: input.sensitive === true,
        createdBy: actor.id,
      })
      .returning();
    await this.audit.record({
      projectId,
      actorId: actor.id,
      actorEmail: actor.email ?? null,
      action: 'data_resource_template.create',
      resourceType: 'data_resource_template',
      resourceId: created.id,
      detail: { key, type },
    });
    return created;
  }

  async updateTemplate(projectId: string, templateId: string, input: ResourceTemplateInput) {
    await this.getTemplateRow(projectId, templateId);
    const [updated] = await this.db.db
      .update(dataResourceTemplates)
      .set({
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.type ? { type: this.assertType(input.type) } : {}),
        ...(input.validation !== undefined ? { validation: input.validation } : {}),
        ...(input.sensitive !== undefined ? { sensitive: input.sensitive } : {}),
        updatedAt: new Date(),
      })
      .where(eq(dataResourceTemplates.id, templateId))
      .returning();
    return updated;
  }

  async removeTemplate(projectId: string, templateId: string) {
    await this.getTemplateRow(projectId, templateId);
    await this.db.db
      .update(dataResources)
      .set({ templateId: null, updatedAt: new Date() })
      .where(eq(dataResources.templateId, templateId));
    await this.db.db.delete(dataResourceTemplates).where(eq(dataResourceTemplates.id, templateId));
    return { ok: true };
  }

  async getEnvironmentPolicy(environment: EnvironmentRow) {
    return normalizeDataPolicy(environment.dataPolicy);
  }

  async assertResourceExists(projectId: string, environmentId: string, name: string) {
    const row = await this.getByName(projectId, environmentId, name);
    if (!row) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, `数据资源 ${name} 不存在`, 400);
    }
    return row;
  }
}

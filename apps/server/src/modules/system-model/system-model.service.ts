import { execFileSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  type EndpointAnalysis,
  type NormalizedEndpoint,
  type NormalizedFlow,
  parseOpenApiDocument,
  type RiskProfile,
} from '@testmind/core';
import { normalizeLocale, type SupportedLocale, uuidv7 } from '@testmind/shared';
import { desc, eq, sql } from 'drizzle-orm';
import { AppError, notFound, validationError } from '../../common/errors';
import {
  cleanGitErrorDetail,
  extractProcessError,
  isGitAuthError,
  isGitNetworkError,
  isGitTransientError,
  withGitNetwork,
} from '../../common/git-ssh';
import { isSshRepoUrl, normalizeGitBranch, normalizeGitRepoUrl } from '../../common/git-url';
import { fetchTextSafely } from '../../common/safe-fetch';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { apiEndpoints, businessFlows, projects, systemModels } from '../../db/schema';
import { NetworkProxyService } from '../network-proxy/network-proxy.service';
import { SshKeysService } from '../ssh-keys/ssh-keys.service';
import {
  isEnvironmentConfigFile,
  isRouteSourceFile,
  type RepoFile,
  selectAnalysisContextFiles,
} from './git-parser';
import { analyzeRepository, finalizeEndpointSemantics, isOpenApiSpecFile } from './schema-analyzer';

function repoHostLabel(repoUrl: string): string {
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(repoUrl)) return new URL(repoUrl).host;
  } catch {
    // fall through to scp-like parsing
  }
  const match = /^[^@]+@([^:/]+)(?::(\d+))?/.exec(repoUrl);
  if (!match) return '';
  return match[2] ? `${match[1]}:${match[2]}` : (match[1] ?? '');
}

async function describeHostResolution(hostLabel: string): Promise<string> {
  const host = hostLabel.replace(/:\d+$/, '');
  if (!host) return '';
  try {
    const results = await lookup(host, { all: true });
    const addresses = [...new Set(results.map((item) => item.address))].slice(0, 4).join(', ');
    return addresses ? `服务端将 ${host} 解析为 ${addresses}` : `服务端无法解析主机名 ${host}`;
  } catch {
    return `服务端无法解析主机名 ${host}`;
  }
}

export interface SystemModelDetail {
  id: string;
  projectId: string;
  version: number;
  sourceType: string;
  sourceRef: string;
  title: string;
  apiVersion: string;
  summary: string;
  riskProfile: RiskProfile;
  schemas: Record<string, unknown>;
  sourceContext: RepoFile[];
  rawSpec?: string | null;
  createdAt: Date;
  endpoints: Array<typeof apiEndpoints.$inferSelect>;
  flows: Array<typeof businessFlows.$inferSelect>;
}

interface ModelInput {
  title: string;
  apiVersion: string;
  summary: string;
  sourceType: string;
  sourceRef: string;
  riskProfile: RiskProfile;
  schemas: Record<string, unknown>;
  sourceContext?: RepoFile[];
  endpoints: NormalizedEndpoint[];
  flows: NormalizedFlow[];
  rawSpec?: string | null;
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.turbo',
]);
@Injectable()
export class SystemModelService {
  private async resolveContentLocale(projectId: string): Promise<SupportedLocale> {
    const [project] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return normalizeLocale(project?.contentLocale) ?? loadConfig().defaultLocale;
  }

  constructor(
    private readonly db: DbService,
    private readonly sshKeys: SshKeysService,
    private readonly networkProxy: NetworkProxyService,
  ) {}

  async importOpenApi(
    projectId: string,
    userId: string,
    input: {
      sourceType: 'paste' | 'url' | 'file';
      url?: string;
      content?: string;
      filename?: string;
    },
  ) {
    let content = input.content;
    let sourceRef = input.filename ?? 'pasted-openapi';

    if (input.sourceType === 'url') {
      if (!input.url) {
        throw new AppError('VALIDATION_ERROR', 'url is required for sourceType=url', 400);
      }
      try {
        const { text } = await fetchTextSafely(input.url, {
          timeoutMs: 15_000,
          maxBytes: 2 * 1024 * 1024,
        });
        content = text;
        sourceRef = input.url;
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(
          'VALIDATION_ERROR',
          `Failed to fetch OpenAPI document: ${(error as Error).message}`,
          400,
        );
      }
    }

    if (!content) {
      throw new AppError('VALIDATION_ERROR', 'content is required', 400);
    }

    let parsed: ReturnType<typeof parseOpenApiDocument>;
    try {
      parsed = parseOpenApiDocument(content);
    } catch (error) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Invalid OpenAPI document: ${(error as Error).message}`,
        400,
      );
    }

    return this.saveModel(projectId, userId, {
      title: parsed.title,
      apiVersion: parsed.version,
      summary: parsed.summary,
      sourceType: 'openapi',
      sourceRef,
      riskProfile: parsed.riskProfile,
      schemas: parsed.schemas,
      endpoints: parsed.endpoints,
      flows: parsed.flows,
      rawSpec: content,
    });
  }

  private async recordGitScan(projectId: string, status: 'success' | 'failed', error = '') {
    await this.db.db
      .update(projects)
      .set({
        gitSyncStatus: status,
        gitSyncError: error.slice(0, 500),
        gitSyncAt: new Date(),
      })
      .where(eq(projects.id, projectId));
  }

  async connectGit(projectId: string, userId: string) {
    const [project] = await this.db.db
      .select({ repoUrl: projects.repoUrl, repoBranch: projects.repoBranch })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) {
      throw notFound('Project not found');
    }
    const repoUrl = normalizeGitRepoUrl(project.repoUrl);
    if (!repoUrl) {
      throw validationError(undefined, '请先在项目概览中配置 Git 仓库地址与分支');
    }
    const branch = normalizeGitBranch(project.repoBranch) || undefined;
    const usesSsh = isSshRepoUrl(repoUrl);
    let networkHandle: ReturnType<typeof withGitNetwork> | null = null;
    try {
      const proxy = await this.networkProxy.getResolvedConfig();
      const privateKey = usesSsh
        ? (await this.sshKeys.getPrivateKeyForUser(userId)).privateKey
        : undefined;
      if (privateKey || proxy) {
        networkHandle = withGitNetwork({
          ...(privateKey ? { privateKey } : {}),
          ...(proxy ? { proxy } : {}),
        });
      }
    } catch (error) {
      const message = (error as Error).message;
      await this.recordGitScan(projectId, 'failed', message);
      throw error;
    }
    const tempDir = mkdtempSync(join(tmpdir(), 'testmind-git-'));
    try {
      const args = ['clone', '--depth', '1'];
      if (branch) args.push('--branch', branch);
      args.push(repoUrl, tempDir);
      let cloneFailure: string | null = null;
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        rmSync(tempDir, { recursive: true, force: true });
        mkdirSync(tempDir, { recursive: true });
        try {
          execFileSync('git', args, {
            timeout: 60_000,
            stdio: 'pipe',
            ...(networkHandle ? { env: networkHandle.env } : {}),
          });
          cloneFailure = null;
          break;
        } catch (error) {
          const detail = cleanGitErrorDetail(extractProcessError(error)) || '未知 Git 错误';
          cloneFailure = detail;
          if (attempt < maxAttempts && isGitTransientError(detail)) {
            await new Promise((resolve) => setTimeout(resolve, attempt * 1200));
            continue;
          }
          break;
        }
      }
      if (cloneFailure) {
        const detail = cloneFailure;
        await this.recordGitScan(projectId, 'failed', detail);
        if (isGitNetworkError(detail)) {
          const hostLabel = repoHostLabel(repoUrl);
          const resolution = await describeHostResolution(hostLabel);
          throw new AppError(
            'VALIDATION_ERROR',
            `Git 仓库连接失败或中途中断${hostLabel ? `（${hostLabel}）` : ''}：${usesSsh ? '这不是 SSH 公钥问题，请确认' : '请确认'} TestMind 服务端所在网络可以访问该仓库地址与端口，DNS 解析 / 内网 VPN 路由正常，或在「设置 → 网络代理」中配置稳定可用的网络代理${resolution ? `；${resolution}` : ''}。${detail}`,
            400,
          );
        }
        if (usesSsh && isGitAuthError(detail)) {
          throw new AppError(
            'VALIDATION_ERROR',
            `SSH 认证失败：请确认已将当前用户的 SSH 公钥添加到 Git 仓库的 Deploy Keys（或账号 SSH Keys），并确认仓库地址与分支正确。${detail}`,
            400,
          );
        }
        if (usesSsh) {
          throw new AppError(
            'VALIDATION_ERROR',
            `SSH 拉取仓库失败：请检查仓库地址、分支与当前用户 SSH 公钥配置。${detail}`,
            400,
          );
        }
        throw new AppError('VALIDATION_ERROR', `克隆 Git 仓库失败：${detail}`, 400);
      }
      let commit = '';
      try {
        commit = execFileSync('git', ['-C', tempDir, 'rev-parse', '--short', 'HEAD'], {
          encoding: 'utf8',
        }).trim();
      } catch {
        commit = 'unknown';
      }

      const files = this.readRepoFiles(tempDir);
      const analysis = analyzeRepository(files);
      const endpoints = analysis.endpoints;
      if (endpoints.length === 0) {
        const message =
          '未在仓库中识别到接口路由。当前支持 Java Spring / JAX-RS、Python FastAPI/Flask/Django、Go Gin/Echo/Fiber/Chi、Rust Actix/Axum/Rocket、C/C++ 主流框架以及 JS/TS Express/Fastify/NestJS';
        await this.recordGitScan(projectId, 'failed', message);
        throw new AppError('VALIDATION_ERROR', message, 400);
      }
      const sourceContext = selectAnalysisContextFiles(files);
      const riskProfile: RiskProfile = { high: 0, medium: 0, low: 0 };
      for (const endpoint of endpoints) riskProfile[endpoint.riskLevel] += 1;
      const repoName =
        repoUrl
          .split('/')
          .filter(Boolean)
          .pop()
          ?.replace(/\.git$/, '') ?? 'repository';
      const locale = await this.resolveContentLocale(projectId);
      const isEn = locale === 'en-US';
      const specNote =
        analysis.openapiSpecFiles.length > 0
          ? isEn
            ? `; OpenAPI/Swagger detected: ${analysis.openapiSpecFiles.slice(0, 2).join(', ')}`
            : `，识别到 OpenAPI/Swagger：${analysis.openapiSpecFiles.slice(0, 2).join('、')}`
          : '';
      const stats = analysis.stats;
      const schemaNote = isEn
        ? `request models ${stats.withRequestSchema}/${stats.total} (no body ${stats.requestNone}, pending ${stats.requestUnknown}), response models ${stats.withResponseSchema}/${stats.total} (no body ${stats.responseNone}, pending ${stats.responseUnknown})`
        : `请求模型 ${stats.withRequestSchema}/${stats.total}（无请求体 ${stats.requestNone}，待补全 ${stats.requestUnknown}），` +
          `响应模型 ${stats.withResponseSchema}/${stats.total}（无响应体 ${stats.responseNone}，待补全 ${stats.responseUnknown}）`;
      const summary = isEn
        ? `${repoName} (${branch ?? 'default'}@${commit}): ${endpoints.length} endpoints (high ${riskProfile.high}, medium ${riskProfile.medium}, low ${riskProfile.low}; ${schemaNote}${specNote}); business flows can be generated with AI`
        : `${repoName}（${branch ?? 'default'}@${commit}）：${endpoints.length} 个接口（高风险 ${riskProfile.high}，中风险 ${riskProfile.medium}，低风险 ${riskProfile.low}；${schemaNote}${specNote}），业务流可通过 AI 生成`;

      const saved = await this.saveModel(projectId, userId, {
        title: repoName,
        apiVersion: commit,
        summary,
        sourceType: 'git',
        sourceRef: `${repoUrl}#${branch ?? 'default'}@${commit}`,
        riskProfile,
        schemas: analysis.schemas,
        sourceContext,
        endpoints,
        flows: [],
      });
      await this.recordGitScan(projectId, 'success');
      return saved;
    } finally {
      networkHandle?.cleanup();
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  async replaceFlowsWithAi(
    projectId: string,
    userId: string | null,
    input: {
      flows: NormalizedFlow[];
      title?: string;
      sourceRef?: string;
      locale?: SupportedLocale;
    },
  ) {
    const latest = await this.getLatest(projectId);
    if (!latest) {
      throw validationError(undefined, '请先扫描 Git 仓库、导入 OpenAPI 或手工创建接口');
    }
    if (latest.endpoints.length === 0) {
      throw validationError(undefined, '当前项目还没有接口，请先补充接口列表');
    }
    const sourceContext = latest.sourceContext ?? [];
    const locale = input.locale ?? (await this.resolveContentLocale(projectId));
    return this.saveModel(projectId, userId, {
      title: input.title ?? latest.title,
      apiVersion: latest.apiVersion,
      summary:
        locale === 'en-US'
          ? `${latest.title}: AI analyzed ${latest.endpoints.length} endpoints and generated ${input.flows.length} business flows`
          : `${latest.title}：基于 ${latest.endpoints.length} 个接口由 AI 分析生成 ${input.flows.length} 条业务流`,
      sourceType: 'ai',
      sourceRef: input.sourceRef ?? `ai-flows@model-v${latest.version}`,
      riskProfile: latest.riskProfile,
      schemas: latest.schemas,
      sourceContext,
      rawSpec: latest.rawSpec,
      endpoints: latest.endpoints.map((endpoint) => ({
        method: endpoint.method as NormalizedEndpoint['method'],
        path: endpoint.path,
        operationId: endpoint.operationId ?? undefined,
        summary: endpoint.summary ?? undefined,
        tags: endpoint.tags,
        parameters: endpoint.parameters as NormalizedEndpoint['parameters'],
        requestSchema: endpoint.requestSchema as NormalizedEndpoint['requestSchema'],
        responseSchema: endpoint.responseSchema as NormalizedEndpoint['responseSchema'],
        requestContentType: endpoint.requestContentType ?? undefined,
        analysis: (endpoint.analysis ?? undefined) as NormalizedEndpoint['analysis'],
        successCode: endpoint.successCode,
        requiresAuth: endpoint.requiresAuth,
        riskLevel: endpoint.riskLevel as NormalizedEndpoint['riskLevel'],
        source: (endpoint.source ?? 'git') as NormalizedEndpoint['source'],
      })),
      flows: input.flows,
    });
  }

  async applyEndpointSchemaUpdates(
    projectId: string,
    userId: string | null,
    input: {
      updates: Array<{
        method: string;
        path: string;
        parameters?: unknown[];
        requestContentType?: string | null;
        requestSchema?: unknown;
        responseSchema?: unknown;
        successCode?: number;
        requiresAuth?: boolean;
        summary?: string;
      }>;
      sourceRef?: string;
      locale?: SupportedLocale;
    },
  ): Promise<{ model: SystemModelDetail; updatedCount: number }> {
    const locale = input.locale ?? (await this.resolveContentLocale(projectId));
    const latest = await this.getLatest(projectId);
    if (!latest) {
      throw validationError(undefined, '请先扫描 Git 仓库、导入 OpenAPI 或手工创建接口');
    }
    const updateMap = new Map(
      input.updates.map((update) => [`${update.method.toUpperCase()} ${update.path}`, update]),
    );
    let updatedCount = 0;
    const endpoints = latest.endpoints.map((row) => {
      const base: NormalizedEndpoint = {
        method: row.method as NormalizedEndpoint['method'],
        path: row.path,
        operationId: row.operationId ?? undefined,
        summary: row.summary ?? undefined,
        tags: row.tags,
        parameters: (row.parameters ?? []) as NormalizedEndpoint['parameters'],
        requestSchema: row.requestSchema ?? undefined,
        responseSchema: row.responseSchema ?? undefined,
        requestContentType: row.requestContentType ?? undefined,
        analysis: (row.analysis ?? {}) as NormalizedEndpoint['analysis'],
        successCode: row.successCode,
        requiresAuth: row.requiresAuth,
        riskLevel: row.riskLevel as NormalizedEndpoint['riskLevel'],
        source: (row.source ?? 'git') as NormalizedEndpoint['source'],
      };
      const update = updateMap.get(`${base.method} ${base.path}`);
      if (!update) return base;

      let changed = false;
      const next: NormalizedEndpoint = { ...base };
      if (Array.isArray(update.parameters) && update.parameters.length > 0) {
        const merged = new Map(
          base.parameters.map((parameter) => [`${parameter.in}:${parameter.name}`, parameter]),
        );
        for (const raw of update.parameters) {
          if (!raw || typeof raw !== 'object') continue;
          const param = raw as Record<string, unknown>;
          if (typeof param.name !== 'string' || !param.name.trim()) continue;
          const location = typeof param.in === 'string' ? param.in : 'query';
          const key = `${location}:${param.name}`;
          const existing = merged.get(key);
          merged.set(key, {
            ...(existing ?? {}),
            name: param.name,
            in: location,
            ...(typeof param.required === 'boolean' ? { required: param.required } : {}),
            ...(param.schema !== undefined
              ? { schema: param.schema }
              : existing?.schema
                ? { schema: existing.schema }
                : { schema: { type: 'string' } }),
          });
        }
        next.parameters = [...merged.values()];
        changed = true;
      }
      if (update.requestContentType !== undefined) {
        next.requestContentType = update.requestContentType ?? undefined;
        changed = true;
      }
      if (update.requestSchema !== undefined) {
        next.requestSchema = update.requestSchema;
        changed = true;
      }
      if (update.responseSchema !== undefined) {
        next.responseSchema = update.responseSchema;
        changed = true;
      }
      if (update.successCode !== undefined) {
        next.successCode = update.successCode;
        changed = true;
      }
      if (update.requiresAuth !== undefined) {
        next.requiresAuth = update.requiresAuth;
        changed = true;
      }
      if (update.summary && (!base.summary || base.summary === `${base.method} ${base.path}`)) {
        next.summary = update.summary;
        changed = true;
      }
      if (!changed) return base;
      updatedCount += 1;
      const notes = [...(base.analysis?.notes ?? [])];
      const aiNote =
        locale === 'en-US'
          ? 'Completed by AI from endpoint info and source code'
          : '由 AI 结合接口信息与源码补全';
      if (!notes.includes(aiNote)) {
        notes.push(aiNote);
      }
      const remainingGaps = (base.analysis?.gaps ?? []).filter((gap) => {
        if (
          Array.isArray(update.parameters) &&
          update.parameters.length > 0 &&
          gap.target === 'parameters'
        ) {
          return false;
        }
        if (
          update.requestSchema !== undefined &&
          update.requestSchema !== null &&
          gap.target === 'request'
        ) {
          return false;
        }
        if (
          update.responseSchema !== undefined &&
          update.responseSchema !== null &&
          gap.target === 'response'
        ) {
          return false;
        }
        return true;
      });
      const nextAnalysis: EndpointAnalysis = {
        ...(base.analysis ?? {}),
        ...(!base.analysis?.source || base.analysis.source === 'none'
          ? { source: 'ai' as const }
          : {}),
        confidence: base.analysis?.confidence === 'declared' ? 'declared' : 'inferred',
        aiAssisted: true,
        notes,
      };
      if (remainingGaps.length > 0) nextAnalysis.gaps = remainingGaps;
      else delete nextAnalysis.gaps;
      next.analysis = nextAnalysis;
      return finalizeEndpointSemantics(next);
    });

    if (updatedCount === 0) {
      return { model: latest, updatedCount: 0 };
    }
    const saved = await this.saveModel(projectId, userId, {
      title: latest.title,
      apiVersion: latest.apiVersion,
      summary:
        locale === 'en-US'
          ? `${latest.title}: AI completed request parameters / data models for ${updatedCount} endpoints`
          : `${latest.title}：AI 补全了 ${updatedCount} 个接口的请求参数 / 数据模型`,
      sourceType: 'ai',
      sourceRef: input.sourceRef ?? `ai-schemas@model-v${latest.version}`,
      riskProfile: latest.riskProfile,
      schemas: latest.schemas,
      sourceContext: latest.sourceContext,
      rawSpec: latest.rawSpec,
      endpoints,
      flows: latest.flows.map((flow) => ({
        name: flow.name,
        description: flow.description,
        endpointRefs: flow.endpointRefs,
        riskLevel: flow.riskLevel as NormalizedFlow['riskLevel'],
      })),
    });
    return { model: saved, updatedCount };
  }

  // ---------- Manual endpoint / flow maintenance ----------

  private async ensureManualModel(projectId: string, userId: string): Promise<SystemModelDetail> {
    const latest = await this.getLatest(projectId);
    if (latest) return latest;
    const [project] = await this.db.db
      .select({ name: projects.name })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) {
      throw notFound('Project not found');
    }
    const modelId = uuidv7();
    const locale = await this.resolveContentLocale(projectId);
    await this.db.db.insert(systemModels).values({
      id: modelId,
      projectId,
      version: 1,
      sourceType: 'manual',
      sourceRef: 'manual',
      title: locale === 'en-US' ? `${project.name} API Model` : `${project.name} 接口模型`,
      apiVersion: '',
      summary: locale === 'en-US' ? 'Manually maintained API model' : '手工维护的接口模型',
      riskProfile: { high: 0, medium: 0, low: 0 },
      schemas: {},
      createdBy: userId,
    });
    return this.getModel(projectId, modelId);
  }

  private async refreshModelRiskProfile(modelId: string) {
    const rows = await this.db.db
      .select({ riskLevel: apiEndpoints.riskLevel })
      .from(apiEndpoints)
      .where(eq(apiEndpoints.modelId, modelId));
    const riskProfile: RiskProfile = { high: 0, medium: 0, low: 0 };
    for (const row of rows) {
      if (row.riskLevel === 'high' || row.riskLevel === 'medium' || row.riskLevel === 'low') {
        riskProfile[row.riskLevel] += 1;
      }
    }
    await this.db.db.update(systemModels).set({ riskProfile }).where(eq(systemModels.id, modelId));
  }

  async createEndpoint(
    projectId: string,
    userId: string,
    input: {
      method: string;
      path: string;
      operationId?: string;
      summary?: string;
      tags?: string[];
      parameters?: unknown[];
      requestContentType?: string;
      requestSchema?: unknown;
      responseSchema?: unknown;
      successCode?: number;
      requiresAuth?: boolean;
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) {
    const model = await this.ensureManualModel(projectId, userId);
    const path = input.path.trim().startsWith('/') ? input.path.trim() : `/${input.path.trim()}`;
    const method = input.method.trim().toUpperCase();
    const successCode = input.successCode ?? 200;
    const requestContentType = input.requestContentType?.trim() || undefined;
    const manual = finalizeEndpointSemantics({
      method,
      requestSchema: input.requestSchema ?? undefined,
      responseSchema: input.responseSchema ?? undefined,
      requestContentType,
      successCode,
      source: 'manual',
      analysis: { source: 'manual', confidence: 'declared', analyzer: 'manual' },
    });
    const [created] = await this.db.db
      .insert(apiEndpoints)
      .values({
        id: uuidv7(),
        modelId: model.id,
        method,
        path,
        operationId: input.operationId?.trim() || null,
        summary: input.summary?.trim() || null,
        tags: input.tags ?? [],
        parameters: input.parameters ?? [],
        requestSchema: input.requestSchema ?? null,
        responseSchema: input.responseSchema ?? null,
        requestContentType: requestContentType ?? null,
        analysis: manual.analysis as unknown as Record<string, unknown>,
        successCode,
        requiresAuth: input.requiresAuth ?? false,
        riskLevel: input.riskLevel ?? 'low',
        source: 'manual',
      })
      .returning();
    await this.refreshModelRiskProfile(model.id);
    return created;
  }

  private async findProjectEndpoint(projectId: string, endpointId: string) {
    const [row] = await this.db.db
      .select({ endpoint: apiEndpoints })
      .from(apiEndpoints)
      .innerJoin(systemModels, eq(apiEndpoints.modelId, systemModels.id))
      .where(eq(apiEndpoints.id, endpointId))
      .limit(1);
    if (!row || !(await this.endpointBelongsToProject(projectId, row.endpoint.modelId))) {
      throw notFound('Endpoint not found');
    }
    return row.endpoint;
  }

  private async endpointBelongsToProject(projectId: string, modelId: string) {
    const [model] = await this.db.db
      .select({ projectId: systemModels.projectId })
      .from(systemModels)
      .where(eq(systemModels.id, modelId))
      .limit(1);
    return model?.projectId === projectId;
  }

  async updateEndpoint(
    projectId: string,
    endpointId: string,
    input: {
      method?: string;
      path?: string;
      operationId?: string | null;
      summary?: string | null;
      tags?: string[];
      parameters?: unknown[];
      requestContentType?: string | null;
      requestSchema?: unknown;
      responseSchema?: unknown;
      successCode?: number;
      requiresAuth?: boolean;
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) {
    const existing = await this.findProjectEndpoint(projectId, endpointId);
    const path =
      input.path !== undefined
        ? input.path.trim().startsWith('/')
          ? input.path.trim()
          : `/${input.path.trim()}`
        : undefined;
    const schemaChanged =
      (input.parameters !== undefined &&
        JSON.stringify(input.parameters) !== JSON.stringify(existing.parameters)) ||
      (input.requestSchema !== undefined &&
        JSON.stringify(input.requestSchema) !== JSON.stringify(existing.requestSchema)) ||
      (input.responseSchema !== undefined &&
        JSON.stringify(input.responseSchema) !== JSON.stringify(existing.responseSchema)) ||
      (input.requestContentType !== undefined &&
        (input.requestContentType?.trim() || null) !== (existing.requestContentType ?? null));
    const nextMethod =
      input.method !== undefined ? input.method.trim().toUpperCase() : existing.method;
    const nextRequestSchema =
      input.requestSchema !== undefined ? input.requestSchema : existing.requestSchema;
    const nextResponseSchema =
      input.responseSchema !== undefined ? input.responseSchema : existing.responseSchema;
    const nextRequestContentType =
      input.requestContentType !== undefined
        ? input.requestContentType?.trim() || undefined
        : (existing.requestContentType ?? undefined);
    const nextSuccessCode =
      input.successCode !== undefined ? input.successCode : existing.successCode;
    const manualAnalysis = schemaChanged
      ? finalizeEndpointSemantics({
          method: nextMethod,
          requestSchema: nextRequestSchema ?? undefined,
          responseSchema: nextResponseSchema ?? undefined,
          requestContentType: nextRequestContentType,
          successCode: nextSuccessCode,
          source: 'manual',
          analysis: { source: 'manual', confidence: 'declared', analyzer: 'manual' },
        }).analysis
      : undefined;
    const [updated] = await this.db.db
      .update(apiEndpoints)
      .set({
        ...(input.method !== undefined ? { method: input.method.trim().toUpperCase() } : {}),
        ...(path !== undefined ? { path } : {}),
        ...(input.operationId !== undefined
          ? { operationId: input.operationId?.trim() || null }
          : {}),
        ...(input.summary !== undefined ? { summary: input.summary?.trim() || null } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
        ...(input.requestContentType !== undefined
          ? { requestContentType: input.requestContentType?.trim() || null }
          : {}),
        ...(input.requestSchema !== undefined ? { requestSchema: input.requestSchema } : {}),
        ...(input.responseSchema !== undefined ? { responseSchema: input.responseSchema } : {}),
        ...(manualAnalysis
          ? { analysis: manualAnalysis as unknown as Record<string, unknown> }
          : {}),
        ...(input.successCode !== undefined ? { successCode: input.successCode } : {}),
        ...(input.requiresAuth !== undefined ? { requiresAuth: input.requiresAuth } : {}),
        ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
      })
      .where(eq(apiEndpoints.id, endpointId))
      .returning();
    await this.refreshModelRiskProfile(existing.modelId);
    return updated;
  }

  async deleteEndpoint(projectId: string, endpointId: string) {
    const existing = await this.findProjectEndpoint(projectId, endpointId);
    await this.db.db.delete(apiEndpoints).where(eq(apiEndpoints.id, endpointId));
    await this.refreshModelRiskProfile(existing.modelId);
    return { ok: true };
  }

  async createFlow(
    projectId: string,
    userId: string,
    input: {
      name: string;
      description?: string;
      endpointRefs?: string[];
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) {
    const model = await this.ensureManualModel(projectId, userId);
    const [created] = await this.db.db
      .insert(businessFlows)
      .values({
        id: uuidv7(),
        modelId: model.id,
        name: input.name.trim(),
        description: input.description?.trim() ?? '',
        endpointRefs: input.endpointRefs ?? [],
        riskLevel: input.riskLevel ?? 'low',
      })
      .returning();
    return created;
  }

  private async findProjectFlow(projectId: string, flowId: string) {
    const [row] = await this.db.db
      .select({ flow: businessFlows })
      .from(businessFlows)
      .innerJoin(systemModels, eq(businessFlows.modelId, systemModels.id))
      .where(eq(businessFlows.id, flowId))
      .limit(1);
    if (!row || !(await this.endpointBelongsToProject(projectId, row.flow.modelId))) {
      throw notFound('Business flow not found');
    }
    return row.flow;
  }

  async updateFlow(
    projectId: string,
    flowId: string,
    input: {
      name?: string;
      description?: string;
      endpointRefs?: string[];
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) {
    await this.findProjectFlow(projectId, flowId);
    const [updated] = await this.db.db
      .update(businessFlows)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        ...(input.endpointRefs !== undefined ? { endpointRefs: input.endpointRefs } : {}),
        ...(input.riskLevel !== undefined ? { riskLevel: input.riskLevel } : {}),
      })
      .where(eq(businessFlows.id, flowId))
      .returning();
    return updated;
  }

  async deleteFlow(projectId: string, flowId: string) {
    await this.findProjectFlow(projectId, flowId);
    await this.db.db.delete(businessFlows).where(eq(businessFlows.id, flowId));
    return { ok: true };
  }

  private readRepoFiles(root: string): RepoFile[] {
    const files: RepoFile[] = [];
    const maxFiles = 700;
    const maxSpecFiles = 20;
    let specCount = 0;
    const walk = (dir: string) => {
      if (files.length >= maxFiles) return;
      for (const entry of readdirSync(dir)) {
        if (IGNORED_DIRS.has(entry)) continue;
        const fullPath = join(dir, entry);
        let stats: ReturnType<typeof statSync>;
        try {
          stats = statSync(fullPath);
        } catch {
          continue;
        }
        if (stats.isDirectory()) {
          walk(fullPath);
        } else if (stats.isFile() && stats.size <= 300_000) {
          const relPath = relative(root, fullPath).replace(/\\/g, '/');
          if (isRouteSourceFile(entry) || isEnvironmentConfigFile(relPath)) {
            files.push({ path: relPath, content: readFileSync(fullPath, 'utf8') });
          } else if (/\.(ya?ml|json)$/i.test(entry) && specCount < maxSpecFiles) {
            const content = readFileSync(fullPath, 'utf8');
            if (isOpenApiSpecFile({ path: relPath, content })) {
              specCount += 1;
              files.push({ path: relPath, content });
            }
          }
        }
        if (files.length >= maxFiles) return;
      }
    };
    walk(root);
    return files;
  }

  private async saveModel(projectId: string, userId: string | null, input: ModelInput) {
    const [latest] = await this.db.db
      .select({ version: sql<number>`coalesce(max(${systemModels.version}), 0)` })
      .from(systemModels)
      .where(eq(systemModels.projectId, projectId));
    const nextVersion = Number(latest?.version ?? 0) + 1;
    const modelId = uuidv7();

    await this.db.db.transaction(async (tx) => {
      await tx.insert(systemModels).values({
        id: modelId,
        projectId,
        version: nextVersion,
        sourceType: input.sourceType,
        sourceRef: input.sourceRef,
        title: input.title,
        apiVersion: input.apiVersion,
        summary: input.summary,
        riskProfile: input.riskProfile,
        schemas: input.schemas,
        sourceContext: input.sourceContext ?? [],
        rawSpec: input.rawSpec ?? null,
        createdBy: userId,
      });
      if (input.endpoints.length > 0) {
        await tx.insert(apiEndpoints).values(
          input.endpoints.map((endpoint) => ({
            id: uuidv7(),
            modelId,
            method: endpoint.method,
            path: endpoint.path,
            operationId: endpoint.operationId ?? null,
            summary: endpoint.summary ?? null,
            tags: endpoint.tags,
            parameters: endpoint.parameters as unknown[],
            requestSchema: endpoint.requestSchema ?? null,
            responseSchema: endpoint.responseSchema ?? null,
            requestContentType: endpoint.requestContentType ?? null,
            analysis: (endpoint.analysis ?? {}) as Record<string, unknown>,
            successCode: endpoint.successCode,
            requiresAuth: endpoint.requiresAuth,
            riskLevel: endpoint.riskLevel,
            source: endpoint.source,
          })),
        );
      }
      if (input.flows.length > 0) {
        await tx.insert(businessFlows).values(
          input.flows.map((flow) => ({
            id: uuidv7(),
            modelId,
            name: flow.name,
            description: flow.description,
            endpointRefs: flow.endpointRefs,
            riskLevel: flow.riskLevel,
          })),
        );
      }
    });

    return this.getModel(projectId, modelId);
  }

  async getLatest(projectId: string): Promise<SystemModelDetail | null> {
    const [latest] = await this.db.db
      .select({ id: systemModels.id })
      .from(systemModels)
      .where(eq(systemModels.projectId, projectId))
      .orderBy(desc(systemModels.version))
      .limit(1);
    if (!latest) return null;
    return this.getModel(projectId, latest.id);
  }

  async getModel(projectId: string, modelId: string): Promise<SystemModelDetail> {
    const [model] = await this.db.db
      .select()
      .from(systemModels)
      .where(eq(systemModels.id, modelId))
      .limit(1);
    if (!model || model.projectId !== projectId) {
      throw notFound('System model not found');
    }
    const endpoints = await this.db.db
      .select()
      .from(apiEndpoints)
      .where(eq(apiEndpoints.modelId, modelId));
    const flows = await this.db.db
      .select()
      .from(businessFlows)
      .where(eq(businessFlows.modelId, modelId));
    return {
      id: model.id,
      projectId: model.projectId,
      version: model.version,
      sourceType: model.sourceType,
      sourceRef: model.sourceRef,
      title: model.title,
      apiVersion: model.apiVersion,
      summary: model.summary,
      riskProfile: model.riskProfile,
      schemas: model.schemas,
      sourceContext: model.sourceContext ?? [],
      rawSpec: model.rawSpec,
      createdAt: model.createdAt,
      endpoints,
      flows,
    };
  }

  async listVersions(projectId: string) {
    return this.db.db
      .select({
        id: systemModels.id,
        version: systemModels.version,
        sourceType: systemModels.sourceType,
        sourceRef: systemModels.sourceRef,
        title: systemModels.title,
        apiVersion: systemModels.apiVersion,
        summary: systemModels.summary,
        riskProfile: systemModels.riskProfile,
        createdAt: systemModels.createdAt,
      })
      .from(systemModels)
      .where(eq(systemModels.projectId, projectId))
      .orderBy(desc(systemModels.version));
  }
}

export function toSystemModelLike(detail: SystemModelDetail) {
  return {
    title: detail.title,
    version: detail.apiVersion || String(detail.version),
    description: detail.summary,
    summary: detail.summary,
    riskProfile: detail.riskProfile,
    schemas: detail.schemas,
    endpoints: detail.endpoints.map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      operationId: endpoint.operationId,
      summary: endpoint.summary,
      tags: endpoint.tags,
      parameters: endpoint.parameters,
      requestSchema: endpoint.requestSchema,
      responseSchema: endpoint.responseSchema,
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
      riskLevel: endpoint.riskLevel,
    })),
    flows: detail.flows.map((flow) => ({
      name: flow.name,
      description: flow.description,
      endpointRefs: flow.endpointRefs,
      riskLevel: flow.riskLevel,
    })),
  };
}

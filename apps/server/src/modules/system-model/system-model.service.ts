import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  type NormalizedEndpoint,
  type NormalizedFlow,
  parseOpenApiDocument,
  type RiskProfile,
} from '@testmind/core';
import { uuidv7 } from '@testmind/shared';
import { desc, eq, sql } from 'drizzle-orm';
import { AppError, notFound, validationError } from '../../common/errors';
import { normalizeGitBranch, normalizeGitRepoUrl } from '../../common/git-url';
import { fetchTextSafely } from '../../common/safe-fetch';
import { DbService } from '../../db/db.service';
import { apiEndpoints, businessFlows, projects, systemModels } from '../../db/schema';
import { buildFlowsFromEndpoints, parseRoutesFromFiles, type RepoFile } from './git-parser';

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
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.py']);

@Injectable()
export class SystemModelService {
  constructor(private readonly db: DbService) {}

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
    const tempDir = mkdtempSync(join(tmpdir(), 'testmind-git-'));
    try {
      const args = ['clone', '--depth', '1'];
      if (branch) args.push('--branch', branch);
      args.push(repoUrl, tempDir);
      try {
        execFileSync('git', args, { timeout: 60_000, stdio: 'pipe' });
      } catch (error) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Failed to clone repository: ${(error as Error).message}`,
          400,
        );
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
      const endpoints = parseRoutesFromFiles(files);
      if (endpoints.length === 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          'No routes found in repository (supported: Express/Fastify/NestJS/FastAPI)',
          400,
        );
      }
      const flows = buildFlowsFromEndpoints(endpoints);
      const riskProfile: RiskProfile = { high: 0, medium: 0, low: 0 };
      for (const endpoint of endpoints) riskProfile[endpoint.riskLevel] += 1;
      const repoName =
        repoUrl
          .split('/')
          .filter(Boolean)
          .pop()
          ?.replace(/\.git$/, '') ?? 'repository';
      const summary = `${repoName}（${branch ?? 'default'}@${commit}）：${endpoints.length} 个接口，${flows.length} 条业务流（高风险 ${riskProfile.high}，中风险 ${riskProfile.medium}，低风险 ${riskProfile.low}）`;

      return this.saveModel(projectId, userId, {
        title: repoName,
        apiVersion: commit,
        summary,
        sourceType: 'git',
        sourceRef: `${repoUrl}#${branch ?? 'default'}@${commit}`,
        riskProfile,
        schemas: {},
        endpoints,
        flows,
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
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
    await this.db.db.insert(systemModels).values({
      id: modelId,
      projectId,
      version: 1,
      sourceType: 'manual',
      sourceRef: 'manual',
      title: `${project.name} 接口模型`,
      apiVersion: '',
      summary: '手工维护的接口模型',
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
      summary?: string;
      tags?: string[];
      parameters?: unknown[];
      requestSchema?: unknown;
      responseSchema?: unknown;
      successCode?: number;
      requiresAuth?: boolean;
      riskLevel?: 'high' | 'medium' | 'low';
    },
  ) {
    const model = await this.ensureManualModel(projectId, userId);
    const path = input.path.trim().startsWith('/') ? input.path.trim() : `/${input.path.trim()}`;
    const [created] = await this.db.db
      .insert(apiEndpoints)
      .values({
        id: uuidv7(),
        modelId: model.id,
        method: input.method.trim().toUpperCase(),
        path,
        operationId: null,
        summary: input.summary?.trim() || null,
        tags: input.tags ?? [],
        parameters: input.parameters ?? [],
        requestSchema: input.requestSchema ?? null,
        responseSchema: input.responseSchema ?? null,
        successCode: input.successCode ?? 200,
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
      summary?: string | null;
      tags?: string[];
      parameters?: unknown[];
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
    const [updated] = await this.db.db
      .update(apiEndpoints)
      .set({
        ...(input.method !== undefined ? { method: input.method.trim().toUpperCase() } : {}),
        ...(path !== undefined ? { path } : {}),
        ...(input.summary !== undefined ? { summary: input.summary?.trim() || null } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
        ...(input.requestSchema !== undefined ? { requestSchema: input.requestSchema } : {}),
        ...(input.responseSchema !== undefined ? { responseSchema: input.responseSchema } : {}),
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
    const walk = (dir: string) => {
      if (files.length >= 300) return;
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
        } else if (stats.isFile() && CODE_EXTENSIONS.has(extname(entry)) && stats.size <= 200_000) {
          files.push({
            path: relative(root, fullPath).replace(/\\/g, '/'),
            content: readFileSync(fullPath, 'utf8'),
          });
        }
        if (files.length >= 300) return;
      }
    };
    walk(root);
    return files;
  }

  private async saveModel(projectId: string, userId: string, input: ModelInput) {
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

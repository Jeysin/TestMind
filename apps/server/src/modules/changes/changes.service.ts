import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { buildUpdateProposalMessages, PROMPT_VERSIONS } from '@testmind/ai';
import {
  type DiffEndpoint,
  type DiffModel,
  diffSystemModels,
  type OpenApiChange,
  type ParsedSystemModel,
  parseOpenApiDocument,
} from '@testmind/core';
import { normalizeLocale, type SupportedLocale, uuidv7 } from '@testmind/shared';
import { and, asc, count, desc, eq, getTableColumns, isNull, ne } from 'drizzle-orm';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { withGitNetwork } from '../../common/git-ssh';
import { isSshRepoUrl, normalizeGitBranch, normalizeGitRepoUrl } from '../../common/git-url';
import { fetchTextSafely } from '../../common/safe-fetch';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  changeEvents,
  projects,
  secrets,
  testCases,
  testSuites,
  updateProposals,
} from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { logger } from '../../logger';
import { AiService } from '../ai/ai.service';
import { buildCaseSnapshot, diffSnapshots } from '../generation/case-versions';
import { type CaseUpdateInput, GenerationService } from '../generation/generation.service';
import { NetworkProxyService } from '../network-proxy/network-proxy.service';
import { RunsService } from '../runs/runs.service';
import { SshKeysService } from '../ssh-keys/ssh-keys.service';
import { type SystemModelDetail, SystemModelService } from '../system-model/system-model.service';
import { diffRepoCommits } from './git-diff';
import { analyzeImpact, type ImpactAnalysisResult } from './impact-analyzer';
import { tryRunOasdiff } from './oasdiff';
import {
  buildFixtureProposal,
  buildNewCaseProposal,
  type CaseSnapshotLike,
} from './proposal-builder';

type ChangeEventRow = typeof changeEvents.$inferSelect;
type ProposalRow = typeof updateProposals.$inferSelect;
type CaseRow = typeof testCases.$inferSelect;

const WEBHOOK_SECRET_KEY = 'GIT_WEBHOOK_SECRET';
const MAX_SPEC_SIZE = 2 * 1024 * 1024;

export interface OpenApiChangeInput {
  content?: string;
  url?: string;
  filename?: string;
  apply?: boolean;
}

export interface GitChangeInput {
  repoUrl?: string;
  baseCommit: string;
  headCommit: string;
  branch?: string;
}

export interface ChangeEventFilters {
  status?: string;
  source?: string;
}

export interface ProposalFilters {
  status?: string;
  changeEventId?: string;
  caseId?: string;
}

export interface AcceptProposalOptions {
  runAffectedSuites?: boolean;
  environmentId?: string;
  dataSetId?: string;
  comment?: string;
}

interface DegradedAiAnalysis {
  summary: string;
  suspectedEndpoints: string[];
  provider: string;
  model: string;
  promptVersion: string;
}

function summarizeChanges(changes: OpenApiChange[]) {
  return {
    total: changes.length,
    breaking: changes.filter((item) => item.severity === 'breaking').length,
    nonBreaking: changes.filter((item) => item.severity === 'non_breaking').length,
    info: changes.filter((item) => item.severity === 'info').length,
  };
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

function toDiffModelFromParsed(parsed: ParsedSystemModel): DiffModel {
  return {
    schemas: parsed.schemas,
    endpoints: parsed.endpoints.map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      parameters: endpoint.parameters,
      requestSchema: endpoint.requestSchema,
      responseSchema: endpoint.responseSchema,
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
    })),
  };
}

function toDiffModelFromDetail(detail: SystemModelDetail): DiffModel {
  return {
    schemas: detail.schemas,
    endpoints: detail.endpoints.map((endpoint) => ({
      method: endpoint.method,
      path: endpoint.path,
      parameters: endpoint.parameters,
      requestSchema: endpoint.requestSchema,
      responseSchema: endpoint.responseSchema,
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
    })),
  };
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

function extractChangedFiles(payload: Record<string, unknown>) {
  const fileMap = new Map<string, string>();
  const addFiles = (list: unknown, status: string) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const path = String(item ?? '').trim();
      if (path && !fileMap.has(path)) fileMap.set(path, status);
    }
  };
  const collectFromCommit = (commit: unknown) => {
    if (!commit || typeof commit !== 'object') return;
    const record = commit as Record<string, unknown>;
    addFiles(record.added, 'A');
    addFiles(record.modified, 'M');
    addFiles(record.removed, 'D');
  };
  if (Array.isArray(payload.commits)) {
    for (const commit of payload.commits) collectFromCommit(commit);
  }
  collectFromCommit(payload.head_commit);
  if (Array.isArray(payload.files)) {
    for (const file of payload.files) {
      if (!file || typeof file !== 'object') continue;
      const record = file as Record<string, unknown>;
      const path = String(record.filename ?? record.new_path ?? record.path ?? '').trim();
      if (!path) continue;
      const status = String(record.status ?? 'M')
        .toUpperCase()
        .startsWith('A')
        ? 'A'
        : String(record.status ?? 'M')
              .toUpperCase()
              .startsWith('D')
          ? 'D'
          : 'M';
      if (!fileMap.has(path)) fileMap.set(path, status);
    }
  }
  return [...fileMap.entries()].map(([path, status]) => ({ path, status }));
}

function extractGitMeta(provider: string, eventType: string, payload: Record<string, unknown>) {
  const repository = (payload.repository ?? {}) as Record<string, unknown>;
  const project = (payload.project ?? {}) as Record<string, unknown>;
  const pullRequest = (payload.pull_request ?? {}) as Record<string, unknown>;
  const prBase = (pullRequest.base ?? {}) as Record<string, unknown>;
  const prHead = (pullRequest.head ?? {}) as Record<string, unknown>;
  const prRepo = (prHead.repo ?? {}) as Record<string, unknown>;
  const objectAttributes = (payload.object_attributes ?? {}) as Record<string, unknown>;
  const diffRefs = (objectAttributes.diff_refs ?? {}) as Record<string, unknown>;
  const lastCommit = (objectAttributes.last_commit ?? {}) as Record<string, unknown>;

  const repoUrl = String(
    repository.clone_url ??
      repository.git_http_url ??
      repository.html_url ??
      repository.web_url ??
      project.git_http_url ??
      project.web_url ??
      prRepo.clone_url ??
      prRepo.html_url ??
      '',
  );
  const repoName = String(
    repository.full_name ??
      repository.name ??
      project.path_with_namespace ??
      repoUrl ??
      'repository',
  );
  const rawRef = String(payload.ref ?? '');
  const branch =
    eventType === 'pull_request'
      ? String(prHead.ref ?? objectAttributes.source_branch ?? '')
      : rawRef.replace(/^refs\/heads\//, '');
  const baseRef =
    eventType === 'pull_request'
      ? String(prBase.ref ?? objectAttributes.target_branch ?? '')
      : rawRef.replace(/^refs\/heads\//, '');
  const headRef = branch;
  const baseCommit = String(
    payload.before ?? prBase.sha ?? diffRefs.base_sha ?? objectAttributes.base_sha ?? '',
  );
  const headCommit = String(
    payload.after ?? payload.checkout_sha ?? prHead.sha ?? diffRefs.head_sha ?? lastCommit.id ?? '',
  );
  const changedFiles = extractChangedFiles(payload);
  const commits = Array.isArray(payload.commits)
    ? payload.commits.slice(0, 20).map((commit) => {
        const record = (commit ?? {}) as Record<string, unknown>;
        const author =
          record.author && typeof record.author === 'object'
            ? (record.author as Record<string, unknown>).name
            : record.author_name;
        return {
          id: String(record.id ?? record.sha ?? ''),
          message: String(record.message ?? record.title ?? '').slice(0, 300),
          author: String(author ?? ''),
        };
      })
    : [];
  const prTitle =
    typeof pullRequest.title === 'string'
      ? pullRequest.title
      : typeof objectAttributes.title === 'string'
        ? objectAttributes.title
        : null;
  const sender =
    payload.sender && typeof payload.sender === 'object'
      ? (payload.sender as Record<string, unknown>).login
      : (payload.user_name ?? payload.user_name);
  return {
    repoUrl,
    repoName,
    branch,
    baseRef,
    headRef,
    baseCommit,
    headCommit,
    changedFiles,
    commits,
    prTitle,
    sender: sender ? String(sender) : null,
    provider,
  };
}

@Injectable()
export class ChangesService {
  private readonly config = loadConfig();
  private readonly cipher = new SecretCipher(this.config.masterKey);

  constructor(
    private readonly db: DbService,
    private readonly systemModel: SystemModelService,
    private readonly generation: GenerationService,
    private readonly runs: RunsService,
    private readonly ai: AiService,
    private readonly sshKeys: SshKeysService,
    private readonly networkProxy: NetworkProxyService,
  ) {}

  // ---------- Webhook secret & signature ----------

  async rotateWebhookSecret(projectId: string) {
    const [project] = await this.db.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw notFound('Project not found');
    const secret = randomBytes(24).toString('hex');
    const encrypted = this.cipher.encrypt(secret);
    const [existing] = await this.db.db
      .select({ id: secrets.id })
      .from(secrets)
      .where(
        and(
          eq(secrets.projectId, projectId),
          eq(secrets.key, WEBHOOK_SECRET_KEY),
          isNull(secrets.environmentId),
        ),
      )
      .limit(1);
    if (existing) {
      await this.db.db
        .update(secrets)
        .set({ valueEncrypted: encrypted, updatedAt: new Date() })
        .where(eq(secrets.id, existing.id));
    } else {
      await this.db.db.insert(secrets).values({
        id: uuidv7(),
        projectId,
        environmentId: null,
        key: WEBHOOK_SECRET_KEY,
        valueEncrypted: encrypted,
        description: 'Git Webhook 签名密钥',
      });
    }
    return {
      secret,
      webhookPath: `/api/webhooks/git/${projectId}`,
      providers: ['github', 'gitlab', 'gitee'],
    };
  }

  private async getWebhookSecret(projectId: string): Promise<string | null> {
    const [row] = await this.db.db
      .select({ valueEncrypted: secrets.valueEncrypted })
      .from(secrets)
      .where(
        and(
          eq(secrets.projectId, projectId),
          eq(secrets.key, WEBHOOK_SECRET_KEY),
          isNull(secrets.environmentId),
        ),
      )
      .limit(1);
    if (!row) return null;
    try {
      return this.cipher.decrypt(row.valueEncrypted);
    } catch {
      return null;
    }
  }

  private async verifyWebhook(
    projectId: string,
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ) {
    const secret = await this.getWebhookSecret(projectId);
    if (!secret) {
      throw new AppError('AUTH_REQUIRED', 'Webhook secret is not configured for this project', 401);
    }
    const githubSignature = headerValue(headers, 'x-hub-signature-256');
    const gitlabToken = headerValue(headers, 'x-gitlab-token');
    const giteeToken = headerValue(headers, 'x-gitee-token');
    const genericSignature = headerValue(headers, 'x-testmind-signature');

    if (githubSignature) {
      const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
      if (!safeEqual(githubSignature, expected)) {
        throw new AppError('AUTH_REQUIRED', 'Invalid GitHub webhook signature', 401);
      }
      return {
        provider: 'github',
        eventName: headerValue(headers, 'x-github-event') ?? 'push',
        deliveryId: headerValue(headers, 'x-github-delivery'),
      };
    }
    if (gitlabToken) {
      if (!safeEqual(gitlabToken, secret)) {
        throw new AppError('AUTH_REQUIRED', 'Invalid GitLab webhook token', 401);
      }
      return {
        provider: 'gitlab',
        eventName: headerValue(headers, 'x-gitlab-event') ?? 'push',
        deliveryId: headerValue(headers, 'x-gitlab-event-uuid'),
      };
    }
    if (giteeToken) {
      if (!safeEqual(giteeToken, secret)) {
        throw new AppError('AUTH_REQUIRED', 'Invalid Gitee webhook token', 401);
      }
      return {
        provider: 'gitee',
        eventName: headerValue(headers, 'x-gitee-event') ?? 'push',
        deliveryId: headerValue(headers, 'x-gitee-event-id'),
      };
    }
    if (genericSignature) {
      const normalized = genericSignature.replace(/^sha256=/, '');
      const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
      if (!safeEqual(normalized, expected)) {
        throw new AppError('AUTH_REQUIRED', 'Invalid webhook signature', 401);
      }
      return {
        provider: headerValue(headers, 'x-testmind-provider') ?? 'manual',
        eventName: headerValue(headers, 'x-testmind-event') ?? 'push',
        deliveryId: headerValue(headers, 'x-testmind-delivery'),
      };
    }
    throw new AppError('AUTH_REQUIRED', 'Missing webhook signature', 401);
  }

  // ---------- Event creation ----------

  async handleGitWebhook(
    projectId: string,
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ) {
    const verified = await this.verifyWebhook(projectId, rawBody, headers);
    const [project] = await this.db.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw notFound('Project not found');

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw validationError(undefined, 'Invalid JSON webhook payload');
    }
    const eventNameLower = verified.eventName.toLowerCase();
    let eventType: 'push' | 'pull_request' | null = null;
    if (
      eventNameLower.includes('pull_request') ||
      eventNameLower.includes('merge_request') ||
      eventNameLower.includes('merge request') ||
      payload.object_kind === 'merge_request'
    ) {
      eventType = 'pull_request';
    } else if (eventNameLower.includes('push') || Array.isArray(payload.commits)) {
      eventType = 'push';
    }
    if (!eventType) {
      return { ignored: true, event: verified.eventName };
    }

    const dedupeKey = `${verified.provider}:${verified.deliveryId ?? hashText(rawBody)}`;
    const [existing] = await this.db.db
      .select({ id: changeEvents.id, status: changeEvents.status })
      .from(changeEvents)
      .where(and(eq(changeEvents.projectId, projectId), eq(changeEvents.dedupeKey, dedupeKey)))
      .limit(1);
    if (existing) {
      return { duplicate: true, eventId: existing.id, status: existing.status };
    }

    const meta = extractGitMeta(verified.provider, eventType, payload);
    const title = `Git ${eventType === 'pull_request' ? 'PR' : 'push'}：${meta.repoName || meta.repoUrl}${meta.branch ? `（${meta.branch}）` : ''}`;
    const eventId = uuidv7();
    try {
      await this.db.db.insert(changeEvents).values({
        id: eventId,
        projectId,
        source: 'git',
        provider: verified.provider,
        eventType,
        title,
        status: 'received',
        dedupeKey,
        deliveryId: verified.deliveryId ?? null,
        repository: meta.repoUrl || meta.repoName,
        branch: meta.branch,
        baseRef: meta.baseRef,
        headRef: meta.headRef,
        baseCommit: meta.baseCommit,
        headCommit: meta.headCommit,
        sourceRef: meta.repoUrl,
        payload: {
          commits: meta.commits,
          changedFiles: meta.changedFiles,
          prTitle: meta.prTitle,
          sender: meta.sender,
        },
        incoming: {
          repoUrl: meta.repoUrl,
          baseCommit: meta.baseCommit,
          headCommit: meta.headCommit,
          changedFiles: meta.changedFiles,
        },
      });
    } catch (error) {
      const [raceExisting] = await this.db.db
        .select({ id: changeEvents.id, status: changeEvents.status })
        .from(changeEvents)
        .where(and(eq(changeEvents.projectId, projectId), eq(changeEvents.dedupeKey, dedupeKey)))
        .limit(1);
      if (raceExisting) {
        return { duplicate: true, eventId: raceExisting.id, status: raceExisting.status };
      }
      throw error;
    }

    setImmediate(() => {
      void this.processEvent(eventId).catch((error) => {
        logger.error({ err: error, eventId }, 'webhook change event processing crashed');
      });
    });
    return {
      duplicate: false,
      eventId,
      status: 'received',
      provider: verified.provider,
      eventType,
    };
  }

  private async createDegradedOpenApiEvent(
    projectId: string,
    userId: string,
    input: { content: string; filename: string; parseError: string },
  ) {
    const latest = await this.systemModel.getLatest(projectId);
    const caseRows = await this.loadImpactCaseRows(projectId);
    const cases = this.toImpactCases(caseRows);
    const flows = (latest?.flows ?? []).map((flow) => ({
      name: flow.name,
      endpointRefs: flow.endpointRefs,
    }));
    const degradedReason = `OpenAPI 解析失败：${input.parseError}`;
    const changes: OpenApiChange[] = [
      {
        id: 'chg-1',
        kind: 'degraded',
        severity: 'info',
        breaking: false,
        location: 'other',
        description: degradedReason,
      },
    ];
    const impact = analyzeImpact({
      cases,
      changes,
      flows,
      degraded: true,
      confidence: 0.2,
      degradedReason,
    });
    const diff = {
      engine: 'degraded',
      degraded: true,
      degradedReason,
      confidence: 0.2,
      changes,
      summary: summarizeChanges(changes),
      endpoints: { added: [], removed: [], changed: [] },
    };
    const eventId = uuidv7();
    const [created] = await this.db.db
      .insert(changeEvents)
      .values({
        id: eventId,
        projectId,
        source: 'openapi',
        provider: 'manual',
        eventType: 'manual_sync',
        title: `OpenAPI 变更：${input.filename}（解析失败）`,
        summary: `OpenAPI 解析失败，已降级为文件级影响分析（置信度 20%）`,
        status: 'analyzed',
        sourceRef: input.filename,
        payload: { parseError: input.parseError },
        incoming: { content: input.content, filename: input.filename },
        diff,
        impact: impact as unknown as Record<string, unknown>,
        baselineModelId: latest?.id ?? null,
        createdBy: userId,
        analyzedAt: new Date(),
      })
      .returning();
    return created;
  }

  async createOpenApiChangeEvent(projectId: string, userId: string, input: OpenApiChangeInput) {
    let content = input.content;
    let sourceRef = input.filename ?? 'manual-openapi-sync';
    if (!content && input.url) {
      try {
        const { text } = await fetchTextSafely(input.url, {
          timeoutMs: 15_000,
          maxBytes: MAX_SPEC_SIZE,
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
      throw validationError(undefined, 'content or url is required');
    }

    let parsed: ParsedSystemModel;
    try {
      parsed = parseOpenApiDocument(content);
    } catch (error) {
      const created = await this.createDegradedOpenApiEvent(projectId, userId, {
        content,
        filename: sourceRef,
        parseError: (error as Error).message,
      });
      if (input.apply) {
        // Cannot apply an unparseable document; return the analyzed degraded event.
        return this.getEventDetail(projectId, created.id);
      }
      return this.getEventDetail(projectId, created.id);
    }

    const latest = await this.systemModel.getLatest(projectId);
    const eventId = uuidv7();
    await this.db.db.insert(changeEvents).values({
      id: eventId,
      projectId,
      source: 'openapi',
      provider: 'manual',
      eventType: 'manual_sync',
      title: `OpenAPI 变更：${sourceRef}`,
      status: 'received',
      sourceRef,
      payload: {
        info: { title: parsed.title, version: parsed.version },
        endpointCount: parsed.endpoints.length,
        flowCount: parsed.flows.length,
      },
      incoming: { content, filename: sourceRef },
      baselineModelId: latest?.id ?? null,
      createdBy: userId,
    });
    await this.processEvent(eventId);
    if (input.apply) {
      await this.applyOpenApiEvent(projectId, userId, eventId);
    }
    return this.getEventDetail(projectId, eventId);
  }

  async createGitChangeEvent(projectId: string, userId: string, input: GitChangeInput) {
    const [project] = await this.db.db
      .select({ repoUrl: projects.repoUrl, repoBranch: projects.repoBranch })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw notFound('Project not found');
    const repoUrl = normalizeGitRepoUrl(input.repoUrl?.trim() || project.repoUrl);
    if (!repoUrl) {
      throw validationError(undefined, '请先在项目概览中配置 Git 仓库地址与分支');
    }
    const branch = normalizeGitBranch(input.branch ?? project.repoBranch);
    const eventId = uuidv7();
    await this.db.db.insert(changeEvents).values({
      id: eventId,
      projectId,
      source: 'git',
      provider: 'manual',
      eventType: 'manual_sync',
      title: `代码变更：${repoUrl} ${input.baseCommit.slice(0, 7)}..${input.headCommit.slice(0, 7)}`,
      status: 'received',
      repository: repoUrl,
      branch,
      baseRef: input.baseCommit,
      headRef: input.headCommit,
      baseCommit: input.baseCommit,
      headCommit: input.headCommit,
      sourceRef: repoUrl,
      incoming: {
        repoUrl,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit,
        branch,
      },
      createdBy: userId,
    });
    await this.processEvent(eventId);
    return this.getEventDetail(projectId, eventId);
  }

  // ---------- Processing ----------

  private async getEventRow(projectId: string, eventId: string): Promise<ChangeEventRow> {
    const [row] = await this.db.db
      .select()
      .from(changeEvents)
      .where(and(eq(changeEvents.id, eventId), eq(changeEvents.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Change event not found');
    return row;
  }

  private async loadImpactCaseRows(projectId: string) {
    return this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), ne(testCases.status, 'rejected')));
  }

  private toImpactCases(rows: CaseRow[]) {
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      method: row.method,
      path: row.path,
      scenario: row.scenario,
      version: row.version,
      request: (row.request ?? {}) as {
        pathParams?: Record<string, unknown>;
        query?: Record<string, unknown>;
        headers?: Record<string, unknown>;
        body?: unknown;
        auth?: boolean;
      },
      assertions: (row.assertions ?? []) as Array<Record<string, unknown>>,
      tags: row.tags,
    }));
  }

  private async analyzeDegradedCode(
    projectId: string,
    eventId: string,
    model: SystemModelDetail | null,
    files: Array<{ path: string; status: string }>,
    reason: string,
  ): Promise<DegradedAiAnalysis> {
    const endpoints = model?.endpoints ?? [];
    const suspected = new Set<string>();
    for (const endpoint of endpoints) {
      const segment = endpoint.path.split('/').filter(Boolean)[0] ?? '';
      if (!segment) continue;
      const matched = files.some((file) => {
        const lower = file.path.toLowerCase();
        return lower.includes(segment.toLowerCase());
      });
      if (matched) suspected.add(`${endpoint.method} ${endpoint.path}`);
    }
    const heuristicSummary = `未识别到路由级变更（${reason}），涉及 ${files.length} 个文件：${files
      .slice(0, 5)
      .map((file) => file.path)
      .join(', ')}${files.length > 5 ? ' 等' : ''}；建议人工确认受影响接口`;
    try {
      const ai = await this.ai.createGateway(projectId, eventId);
      if (!ai.isFixture && ai.gateway) {
        const result = await ai.gateway.completeJson<{
          summary?: string;
          suspectedEndpoints?: string[];
        }>({
          messages: [
            {
              role: 'system',
              content:
                'You are a senior backend engineer. Code changes could not be mapped to routes automatically. Given changed files and known endpoints, return JSON only: {"summary": string, "suspectedEndpoints": string[]}. suspectedEndpoints must use "METHOD /path" from the known endpoints.',
            },
            {
              role: 'user',
              content: JSON.stringify(
                {
                  changedFiles: files.slice(0, 30),
                  knownEndpoints: endpoints.map((item) => `${item.method} ${item.path}`),
                },
                null,
                2,
              ),
            },
          ],
          purpose: 'code_change_degraded_analysis',
          temperature: 0.1,
        });
        const validRefs = new Set(endpoints.map((item) => `${item.method} ${item.path}`));
        const aiSuspected = Array.isArray(result.data?.suspectedEndpoints)
          ? result.data.suspectedEndpoints.filter((item) => validRefs.has(item))
          : [];
        for (const item of aiSuspected) suspected.add(item);
        return {
          summary:
            typeof result.data?.summary === 'string' && result.data.summary
              ? result.data.summary
              : heuristicSummary,
          suspectedEndpoints: [...suspected],
          provider: ai.provider,
          model: ai.model,
          promptVersion: 'v1',
        };
      }
    } catch (error) {
      logger.warn({ err: error, eventId }, 'degraded code AI analysis failed; using heuristic');
    }
    return {
      summary: heuristicSummary,
      suspectedEndpoints: [...suspected],
      provider: 'fixture',
      model: 'heuristic',
      promptVersion: 'heuristic-v1',
    };
  }

  async processEvent(eventId: string): Promise<void> {
    const [claimed] = await this.db.db
      .update(changeEvents)
      .set({ status: 'analyzing', updatedAt: new Date() })
      .where(and(eq(changeEvents.id, eventId), ne(changeEvents.status, 'analyzing')))
      .returning();
    if (!claimed) return;

    const event = claimed;
    try {
      const latest = await this.systemModel.getLatest(event.projectId);
      let diff: Record<string, unknown> = {};
      let afterModel: DiffModel | null = null;
      let suspectedEndpoints: string[] = [];
      let degradedReason: string | undefined;

      if (event.source === 'openapi') {
        const content = String((event.incoming as { content?: unknown })?.content ?? '');
        let parsed: ParsedSystemModel | null = null;
        let parseError: string | undefined;
        try {
          parsed = parseOpenApiDocument(content);
        } catch (error) {
          parseError = (error as Error).message;
        }
        if (!parsed) {
          degradedReason = `OpenAPI 解析失败：${parseError ?? 'unknown error'}`;
          const changes: OpenApiChange[] = [
            {
              id: 'chg-1',
              kind: 'degraded',
              severity: 'info',
              breaking: false,
              location: 'other',
              description: degradedReason,
            },
          ];
          diff = {
            engine: 'degraded',
            degraded: true,
            degradedReason,
            confidence: 0.2,
            changes,
            summary: summarizeChanges(changes),
            endpoints: { added: [], removed: [], changed: [] },
          };
          afterModel = null;
        } else {
          const beforeModel: DiffModel = latest
            ? toDiffModelFromDetail(latest)
            : { schemas: {}, endpoints: [] };
          afterModel = toDiffModelFromParsed(parsed);
          const builtin = diffSystemModels(beforeModel, afterModel);
          let changes = builtin.changes;
          let engine = 'builtin';
          let fallbackReason: string | undefined;
          if (latest?.rawSpec && content) {
            const oasdiffResult = tryRunOasdiff(latest.rawSpec, content);
            if (
              oasdiffResult &&
              (oasdiffResult.changes.length > 0 || builtin.changes.length === 0)
            ) {
              changes = oasdiffResult.changes;
              engine = 'oasdiff';
            } else if (!oasdiffResult) {
              fallbackReason = 'oasdiff 不可用或执行失败，已使用内置 diff 引擎';
            }
          } else if (latest && !latest.rawSpec) {
            fallbackReason = '基线模型未保存原始 OpenAPI，已使用内置 diff 引擎';
          }
          diff = {
            engine,
            degraded: false,
            confidence: 1,
            changes,
            summary: summarizeChanges(changes),
            endpoints: builtin.endpoints,
            ...(fallbackReason ? { fallbackReason } : {}),
            parsed: {
              title: parsed.title,
              version: parsed.version,
              endpointCount: parsed.endpoints.length,
            },
          };
        }
      } else if (event.source === 'git') {
        const incoming = (event.incoming ?? {}) as {
          repoUrl?: string;
          baseCommit?: string;
          headCommit?: string;
          changedFiles?: Array<{ path: string; status: string }>;
        };
        const repoUrl = incoming.repoUrl || event.repository;
        const baseCommit = event.baseCommit || incoming.baseCommit || '';
        const headCommit = event.headCommit || incoming.headCommit || '';
        const payloadFiles = Array.isArray(incoming.changedFiles) ? incoming.changedFiles : [];
        let networkHandle: ReturnType<typeof withGitNetwork> | null = null;
        try {
          const proxy = await this.networkProxy.getResolvedConfig();
          let privateKey: string | undefined;
          if (isSshRepoUrl(repoUrl)) {
            let actorId = event.createdBy;
            if (!actorId) {
              const [projectRow] = await this.db.db
                .select({ createdBy: projects.createdBy })
                .from(projects)
                .where(eq(projects.id, event.projectId))
                .limit(1);
              actorId = projectRow?.createdBy ?? null;
            }
            if (actorId) {
              const key = await this.sshKeys.getPrivateKeyForUser(actorId);
              privateKey = key.privateKey;
            }
          }
          if (privateKey || proxy) {
            networkHandle = withGitNetwork({
              ...(privateKey ? { privateKey } : {}),
              ...(proxy ? { proxy } : {}),
            });
          }
          const gitResult = (() => {
            try {
              return diffRepoCommits({
                repoUrl,
                baseCommit,
                headCommit,
                ...(networkHandle ? { env: networkHandle.env } : {}),
              });
            } finally {
              networkHandle?.cleanup();
            }
          })();
          const changes = gitResult.changes;
          const endpointAdded = changes
            .filter((item) => item.kind === 'endpoint_added')
            .map((item) => `${item.method?.toUpperCase()} ${item.path}`);
          const endpointRemoved = changes
            .filter((item) => item.kind === 'endpoint_removed')
            .map((item) => `${item.method?.toUpperCase()} ${item.path}`);
          diff = {
            engine: gitResult.engine,
            degraded: gitResult.degraded,
            ...(gitResult.degradedReason ? { degradedReason: gitResult.degradedReason } : {}),
            confidence: gitResult.confidence,
            changes,
            summary: summarizeChanges(changes),
            endpoints: { added: endpointAdded, removed: endpointRemoved, changed: [] },
            files: gitResult.files,
            baseRoutes: gitResult.baseRoutes,
            headRoutes: gitResult.headRoutes,
          };
          if (gitResult.degraded) {
            degradedReason = gitResult.degradedReason;
            const aiAnalysis = await this.analyzeDegradedCode(
              event.projectId,
              event.id,
              latest,
              gitResult.files,
              gitResult.degradedReason ?? '未识别到路由级变更',
            );
            diff.aiAnalysis = aiAnalysis;
            suspectedEndpoints = aiAnalysis.suspectedEndpoints;
          }
        } catch (error) {
          degradedReason = `无法读取仓库变更内容：${(error as Error).message}`;
          const changes: OpenApiChange[] =
            payloadFiles.length > 0
              ? payloadFiles.slice(0, 50).map((file, index) => ({
                  id: `chg-${index + 1}`,
                  kind: 'code_file_changed' as const,
                  severity: 'info' as const,
                  breaking: false,
                  location: 'code' as const,
                  field: file.path,
                  after: file.path,
                  description: `文件变更：${file.status} ${file.path}`,
                }))
              : [
                  {
                    id: 'chg-1',
                    kind: 'degraded',
                    severity: 'info',
                    breaking: false,
                    location: 'code',
                    description: degradedReason,
                  },
                ];
          const aiAnalysis = await this.analyzeDegradedCode(
            event.projectId,
            event.id,
            latest,
            payloadFiles,
            degradedReason,
          );
          suspectedEndpoints = aiAnalysis.suspectedEndpoints;
          diff = {
            engine: 'degraded',
            degraded: true,
            degradedReason,
            confidence: 0.3,
            changes,
            summary: summarizeChanges(changes),
            endpoints: { added: [], removed: [], changed: [] },
            files: payloadFiles,
            aiAnalysis,
          };
        }
      } else {
        throw new Error(`Unsupported change event source: ${event.source}`);
      }

      const changes = (diff.changes ?? []) as OpenApiChange[];
      const caseRows = await this.loadImpactCaseRows(event.projectId);
      const impactCases = this.toImpactCases(caseRows);
      const flows = (latest?.flows ?? []).map((flow) => ({
        name: flow.name,
        endpointRefs: flow.endpointRefs,
      }));
      const impact = analyzeImpact({
        cases: impactCases,
        changes,
        flows,
        degraded: Boolean(diff.degraded),
        confidence: Number(diff.confidence ?? 1),
        suspectedEndpoints,
        degradedReason,
      });

      const summary = this.buildEventSummary(changes, impact, Boolean(diff.degraded));
      await this.db.db
        .update(changeEvents)
        .set({
          status: 'analyzed',
          diff,
          impact: impact as unknown as Record<string, unknown>,
          summary,
          error: null,
          baselineModelId: latest?.id ?? null,
          analyzedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(changeEvents.id, eventId));

      await this.generateProposals(event, impact, changes, latest, afterModel, caseRows);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn({ err: error, eventId }, 'change event analysis failed');
      await this.db.db
        .update(changeEvents)
        .set({
          status: 'failed',
          error: message,
          analyzedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(changeEvents.id, eventId));
    }
  }

  private async resolveContentLocale(projectId: string): Promise<SupportedLocale> {
    const [project] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return normalizeLocale(project?.contentLocale) ?? loadConfig().defaultLocale;
  }

  private buildEventSummary(
    changes: OpenApiChange[],
    impact: ImpactAnalysisResult,
    degraded: boolean,
  ) {
    const summary = summarizeChanges(changes);
    const parts = [
      `识别 ${summary.total} 项变更（破坏性 ${summary.breaking}，非破坏性 ${summary.nonBreaking}）`,
      `受影响用例 ${impact.summary.affectedCases} 条（会失败 ${impact.summary.willFail}，断言需更新 ${impact.summary.assertionUpdate}，需人工确认 ${impact.summary.needsReview}，可新增覆盖 ${impact.summary.coverageGap}）`,
    ];
    if (degraded)
      parts.push(`已降级为文件级影响分析（置信度 ${Math.round(impact.confidence * 100)}%）`);
    return parts.join('；');
  }

  // ---------- Proposals ----------

  private async generateProposals(
    event: ChangeEventRow,
    impact: ImpactAnalysisResult,
    changes: OpenApiChange[],
    latest: SystemModelDetail | null,
    afterModel: DiffModel | null,
    cases: CaseRow[],
  ) {
    const caseMap = new Map(cases.map((item) => [item.id, item]));
    const contentLocale = await this.resolveContentLocale(event.projectId);
    const isEn = contentLocale === 'en-US';
    const ai = await this.ai.createGateway(event.projectId, event.id);
    let aiCalls = 0;
    const maxAiCalls = 10;
    let createdCount = 0;

    for (const item of impact.items) {
      if (createdCount >= 50) break;
      if (item.caseId) {
        const caseRow = caseMap.get(item.caseId);
        if (!caseRow) continue;
        const currentSnapshot = buildCaseSnapshot(caseRow as unknown as Record<string, unknown>);
        const relevant = changes.filter(
          (change) =>
            change.method?.toUpperCase() === caseRow.method.toUpperCase() &&
            change.path === caseRow.path,
        );
        const caseChanges = relevant.length > 0 ? relevant : changes;
        let proposedSnapshot: Record<string, unknown> | null = null;
        let rationale = '';
        let provider = 'fixture';
        let modelName = 'deterministic-fixture';
        let promptVersion = 'fixture-v1';

        if (!ai.isFixture && ai.gateway && aiCalls < maxAiCalls) {
          aiCalls += 1;
          try {
            const endpoint = afterModel?.endpoints.find(
              (ep) =>
                ep.method.toUpperCase() === caseRow.method.toUpperCase() &&
                ep.path === caseRow.path,
            );
            const messages = buildUpdateProposalMessages({
              testCase: currentSnapshot,
              changes: caseChanges as unknown as Array<Record<string, unknown>>,
              reasons: item.reasons,
              endpoint: endpoint
                ? {
                    method: endpoint.method,
                    path: endpoint.path,
                    successCode: endpoint.successCode,
                    requiresAuth: endpoint.requiresAuth,
                    requestSchema: endpoint.requestSchema,
                    responseSchema: endpoint.responseSchema,
                  }
                : null,
              locale: contentLocale,
            });
            const result = await ai.gateway.completeJson<{
              rationale?: string;
              changeSummary?: string;
              updatedCase?: Record<string, unknown>;
            }>({ messages, purpose: 'update_proposal', temperature: 0.1 });
            const updatedCase = result.data?.updatedCase;
            if (
              updatedCase &&
              typeof updatedCase === 'object' &&
              Array.isArray(updatedCase.assertions) &&
              updatedCase.assertions.length > 0 &&
              updatedCase.request &&
              typeof updatedCase.request === 'object'
            ) {
              const picked: Record<string, unknown> = { ...currentSnapshot };
              for (const field of [
                'name',
                'description',
                'request',
                'assertions',
                'variables',
                'tags',
                'scripts',
                'extractions',
              ]) {
                if (updatedCase[field] !== undefined) picked[field] = updatedCase[field];
              }
              const candidate = buildCaseSnapshot(picked);
              const candidateDiff = diffSnapshots(currentSnapshot, candidate);
              if (candidateDiff.length > 0) {
                proposedSnapshot = candidate;
                rationale =
                  typeof result.data.rationale === 'string' && result.data.rationale
                    ? result.data.rationale
                    : isEn
                      ? `AI generated update suggestions based on ${caseChanges.length} changes`
                      : `AI 根据 ${caseChanges.length} 项变更生成更新建议`;
                provider = ai.provider;
                modelName = ai.model;
                promptVersion = PROMPT_VERSIONS.updateProposal;
              }
            }
          } catch (error) {
            logger.warn(
              { err: error, eventId: event.id, caseId: caseRow.id },
              'AI proposal failed; falling back to fixture',
            );
          }
        }

        if (!proposedSnapshot) {
          const fixture = buildFixtureProposal(
            currentSnapshot as CaseSnapshotLike,
            caseChanges,
            item.reasons,
            { needsReview: item.needsReview, locale: contentLocale },
          );
          proposedSnapshot = buildCaseSnapshot(fixture.proposedCase as Record<string, unknown>);
          rationale = fixture.rationale;
          provider = 'fixture';
          modelName = 'deterministic-fixture';
          promptVersion = 'fixture-v1';
        }
        const diffEntries = diffSnapshots(currentSnapshot, proposedSnapshot);
        if (diffEntries.length === 0) continue;
        await this.db.db.insert(updateProposals).values({
          id: uuidv7(),
          projectId: event.projectId,
          changeEventId: event.id,
          caseId: caseRow.id,
          type: 'update_case',
          status: 'pending',
          title: isEn ? `Update case: ${caseRow.name}` : `更新用例：${caseRow.name}`,
          rationale,
          confidence: item.confidence,
          category: item.category,
          currentVersion: caseRow.version,
          proposedCase: proposedSnapshot,
          diff: diffEntries as unknown as unknown[],
          provider,
          model: modelName,
          promptVersion,
          createdBy: event.createdBy ?? null,
        });
        createdCount += 1;
      } else if (item.category === 'coverage_gap' && item.method && item.path) {
        const endpoint: DiffEndpoint = afterModel?.endpoints.find(
          (ep) => ep.method.toUpperCase() === item.method.toUpperCase() && ep.path === item.path,
        ) ?? {
          method: item.method,
          path: item.path,
          successCode: item.method.toUpperCase() === 'POST' ? 201 : 200,
          requiresAuth: false,
        };
        const schemas = afterModel?.schemas ?? latest?.schemas ?? {};
        const fixture = buildNewCaseProposal(
          endpoint,
          schemas,
          item.reasons[0] ?? item.reasons.join(isEn ? '; ' : '；'),
          contentLocale,
        );
        const proposedSnapshot = buildCaseSnapshot(fixture.proposedCase as Record<string, unknown>);
        const diffEntries = diffSnapshots({}, proposedSnapshot);
        await this.db.db.insert(updateProposals).values({
          id: uuidv7(),
          projectId: event.projectId,
          changeEventId: event.id,
          caseId: null,
          type: 'new_case',
          status: 'pending',
          title: fixture.title,
          rationale: fixture.rationale,
          confidence: item.confidence,
          category: 'coverage_gap',
          currentVersion: null,
          proposedCase: proposedSnapshot,
          diff: diffEntries as unknown as unknown[],
          provider: 'fixture',
          model: 'deterministic-fixture',
          promptVersion: 'fixture-v1',
          createdBy: event.createdBy ?? null,
        });
        createdCount += 1;
      }
    }
  }

  // ---------- Query / detail ----------

  async listEvents(
    projectId: string,
    filters: ChangeEventFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(changeEvents.projectId, projectId)];
    if (filters.status) conditions.push(eq(changeEvents.status, filters.status));
    if (filters.source) conditions.push(eq(changeEvents.source, filters.source));
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(changeEvents).where(where);
    const items = await this.db.db
      .select({
        id: changeEvents.id,
        projectId: changeEvents.projectId,
        source: changeEvents.source,
        provider: changeEvents.provider,
        eventType: changeEvents.eventType,
        title: changeEvents.title,
        summary: changeEvents.summary,
        status: changeEvents.status,
        dedupeKey: changeEvents.dedupeKey,
        deliveryId: changeEvents.deliveryId,
        repository: changeEvents.repository,
        branch: changeEvents.branch,
        baseRef: changeEvents.baseRef,
        headRef: changeEvents.headRef,
        baseCommit: changeEvents.baseCommit,
        headCommit: changeEvents.headCommit,
        sourceRef: changeEvents.sourceRef,
        payload: changeEvents.payload,
        diff: changeEvents.diff,
        impact: changeEvents.impact,
        error: changeEvents.error,
        baselineModelId: changeEvents.baselineModelId,
        appliedModelId: changeEvents.appliedModelId,
        createdBy: changeEvents.createdBy,
        createdAt: changeEvents.createdAt,
        updatedAt: changeEvents.updatedAt,
        analyzedAt: changeEvents.analyzedAt,
      })
      .from(changeEvents)
      .where(where)
      .orderBy(desc(changeEvents.createdAt), desc(changeEvents.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async getEventDetail(projectId: string, eventId: string) {
    const event = await this.getEventRow(projectId, eventId);
    const incoming = { ...((event.incoming ?? {}) as Record<string, unknown>) };
    if ('content' in incoming) {
      incoming.hasContent = Boolean(incoming.content);
      delete incoming.content;
    }
    const proposals = await this.db.db
      .select({
        ...getTableColumns(updateProposals),
        caseName: testCases.name,
        caseMethod: testCases.method,
        casePath: testCases.path,
        caseScenario: testCases.scenario,
        caseCurrentVersion: testCases.version,
      })
      .from(updateProposals)
      .leftJoin(testCases, eq(updateProposals.caseId, testCases.id))
      .where(
        and(eq(updateProposals.projectId, projectId), eq(updateProposals.changeEventId, eventId)),
      )
      .orderBy(asc(updateProposals.createdAt), asc(updateProposals.id));
    return { ...event, incoming, proposals };
  }

  async reanalyzeEvent(projectId: string, eventId: string, userId: string) {
    const event = await this.getEventRow(projectId, eventId);
    if (event.status === 'analyzing') {
      throw conflict('Change event is being analyzed');
    }
    await this.db.db.delete(updateProposals).where(eq(updateProposals.changeEventId, eventId));
    await this.db.db
      .update(changeEvents)
      .set({
        status: 'received',
        error: null,
        analyzedAt: null,
        updatedAt: new Date(),
        createdBy: event.createdBy ?? userId,
      })
      .where(eq(changeEvents.id, eventId));
    await this.processEvent(eventId);
    return this.getEventDetail(projectId, eventId);
  }

  async applyOpenApiEvent(projectId: string, userId: string, eventId: string) {
    const event = await this.getEventRow(projectId, eventId);
    if (event.source !== 'openapi') {
      throw validationError(
        undefined,
        'Only OpenAPI change events can be applied as a new system model',
      );
    }
    const content = String((event.incoming as { content?: unknown })?.content ?? '');
    if (!content) {
      throw validationError(undefined, 'Change event has no OpenAPI content');
    }
    if (event.appliedModelId) {
      const model = await this.systemModel.getModel(projectId, event.appliedModelId);
      return { event: await this.getEventDetail(projectId, eventId), model, alreadyApplied: true };
    }
    const filename = String(
      (event.incoming as { filename?: unknown })?.filename ??
        event.sourceRef ??
        'openapi-sync.yaml',
    );
    const model = await this.systemModel.importOpenApi(projectId, userId, {
      sourceType: 'paste',
      content,
      filename,
    });
    await this.db.db
      .update(changeEvents)
      .set({
        status: 'applied',
        appliedModelId: model.id,
        updatedAt: new Date(),
      })
      .where(eq(changeEvents.id, eventId));
    return { event: await this.getEventDetail(projectId, eventId), model, alreadyApplied: false };
  }

  async runAffectedSuites(
    projectId: string,
    eventId: string,
    userId: string,
    options: { environmentId?: string; dataSetId?: string; extraCaseIds?: string[] } = {},
  ) {
    const event = await this.getEventRow(projectId, eventId);
    const impact = (event.impact ?? {}) as Partial<ImpactAnalysisResult>;
    const affectedCaseIds = new Set<string>(options.extraCaseIds ?? []);
    for (const item of impact.items ?? []) {
      if (item.caseId) affectedCaseIds.add(item.caseId);
    }
    const caseIds = [...affectedCaseIds];
    if (caseIds.length === 0) {
      return { eventId, affectedCaseIds: caseIds, suites: [], runs: [] };
    }
    const suites = await this.db.db
      .select()
      .from(testSuites)
      .where(eq(testSuites.projectId, projectId));
    const matching = suites.filter((suite) =>
      (suite.caseIds ?? []).some((id) => affectedCaseIds.has(id)),
    );
    const runs: Array<Record<string, unknown>> = [];
    for (const suite of matching) {
      try {
        const run = await this.runs.runSuite(projectId, userId, suite.id, {
          ...(options.environmentId ? { environmentId: options.environmentId } : {}),
          ...(options.dataSetId ? { dataSetId: options.dataSetId } : {}),
        });
        runs.push({ suiteId: suite.id, suiteName: suite.name, run });
      } catch (error) {
        runs.push({
          suiteId: suite.id,
          suiteName: suite.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      eventId,
      affectedCaseIds: caseIds,
      suites: matching.map((suite) => ({ id: suite.id, name: suite.name })),
      runs,
    };
  }

  // ---------- Proposals query / review ----------

  async listProposals(
    projectId: string,
    filters: ProposalFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(updateProposals.projectId, projectId)];
    if (filters.status) conditions.push(eq(updateProposals.status, filters.status));
    if (filters.changeEventId) {
      conditions.push(eq(updateProposals.changeEventId, filters.changeEventId));
    }
    if (filters.caseId) conditions.push(eq(updateProposals.caseId, filters.caseId));
    const where = and(...conditions);
    const [totalRow] = await this.db.db
      .select({ value: count() })
      .from(updateProposals)
      .where(where);
    const items = await this.db.db
      .select({
        ...getTableColumns(updateProposals),
        caseName: testCases.name,
        caseMethod: testCases.method,
        casePath: testCases.path,
        caseScenario: testCases.scenario,
        caseCurrentVersion: testCases.version,
      })
      .from(updateProposals)
      .leftJoin(testCases, eq(updateProposals.caseId, testCases.id))
      .where(where)
      .orderBy(desc(updateProposals.createdAt), desc(updateProposals.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  private async getProposalRow(projectId: string, proposalId: string): Promise<ProposalRow> {
    const [row] = await this.db.db
      .select()
      .from(updateProposals)
      .where(and(eq(updateProposals.id, proposalId), eq(updateProposals.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Update proposal not found');
    return row;
  }

  async getProposal(projectId: string, proposalId: string) {
    const proposal = await this.getProposalRow(projectId, proposalId);
    const [caseRow] = proposal.caseId
      ? await this.db.db
          .select({
            id: testCases.id,
            name: testCases.name,
            method: testCases.method,
            path: testCases.path,
            scenario: testCases.scenario,
            version: testCases.version,
            status: testCases.status,
            description: testCases.description,
            request: testCases.request,
            assertions: testCases.assertions,
            variables: testCases.variables,
            tags: testCases.tags,
            scripts: testCases.scripts,
            extractions: testCases.extractions,
          })
          .from(testCases)
          .where(eq(testCases.id, proposal.caseId))
          .limit(1)
      : [];
    return {
      ...proposal,
      case: caseRow ?? null,
      currentSnapshot: caseRow
        ? buildCaseSnapshot(caseRow as unknown as Record<string, unknown>)
        : null,
    };
  }

  async acceptProposal(
    projectId: string,
    proposalId: string,
    userId: string,
    options: AcceptProposalOptions = {},
  ) {
    const proposal = await this.getProposalRow(projectId, proposalId);
    if (proposal.status !== 'pending') {
      throw conflict('Update proposal has already been reviewed');
    }
    const proposed = (proposal.proposedCase ?? {}) as Record<string, unknown>;
    let appliedCase: CaseRow;
    if (proposal.type === 'update_case') {
      if (!proposal.caseId) {
        throw validationError(undefined, 'Update proposal is missing caseId');
      }
      await this.generation.getCase(projectId, proposal.caseId);
      const input: CaseUpdateInput = {
        changeSummary: `变更同步：${proposal.title}`,
        ...(typeof proposed.name === 'string' ? { name: proposed.name } : {}),
        ...(typeof proposed.description === 'string' ? { description: proposed.description } : {}),
        ...(typeof proposed.method === 'string' ? { method: proposed.method } : {}),
        ...(typeof proposed.path === 'string' ? { path: proposed.path } : {}),
        ...(proposed.request && typeof proposed.request === 'object'
          ? { request: proposed.request as Record<string, unknown> }
          : {}),
        ...(Array.isArray(proposed.assertions)
          ? { assertions: proposed.assertions as Array<Record<string, unknown>> }
          : {}),
        ...(Array.isArray(proposed.variables) ? { variables: proposed.variables } : {}),
        ...(typeof proposed.scenario === 'string' ? { scenario: proposed.scenario } : {}),
        ...(typeof proposed.confidence === 'number' ? { confidence: proposed.confidence } : {}),
        ...(Array.isArray(proposed.tags) ? { tags: proposed.tags.map(String) } : {}),
        ...(proposed.scripts && typeof proposed.scripts === 'object'
          ? { scripts: proposed.scripts as { pre?: string; post?: string } }
          : {}),
        ...(Array.isArray(proposed.extractions)
          ? { extractions: proposed.extractions as Array<Record<string, unknown>> }
          : {}),
      };
      appliedCase = await this.generation.updateCase(projectId, proposal.caseId, input, userId);
    } else if (proposal.type === 'new_case') {
      appliedCase = await this.generation.createCase(projectId, userId, {
        name: String(proposed.name ?? '变更同步新增用例'),
        description: typeof proposed.description === 'string' ? proposed.description : '',
        method: String(proposed.method ?? 'GET'),
        path: String(proposed.path ?? '/'),
        scenario: String(proposed.scenario ?? 'positive'),
        request: (proposed.request as Record<string, unknown>) ?? {},
        assertions: Array.isArray(proposed.assertions)
          ? (proposed.assertions as Array<Record<string, unknown>>)
          : [],
        variables: Array.isArray(proposed.variables) ? proposed.variables : [],
        tags: Array.isArray(proposed.tags) ? proposed.tags.map(String) : [],
        scripts: (proposed.scripts as { pre?: string; post?: string }) ?? {},
        extractions: Array.isArray(proposed.extractions)
          ? (proposed.extractions as Array<Record<string, unknown>>)
          : [],
        confidence: typeof proposed.confidence === 'number' ? proposed.confidence : 0.75,
        source: 'ai',
        validationReport: {
          valid: true,
          warnings: [],
          errors: [],
          source: 'change-sync',
          proposalId: proposal.id,
        },
      });
    } else {
      throw validationError(undefined, `Unsupported proposal type: ${proposal.type}`);
    }

    const [updated] = await this.db.db
      .update(updateProposals)
      .set({
        status: 'accepted',
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewNote: options.comment ?? '',
        appliedCaseId: appliedCase.id,
        appliedVersion: appliedCase.version,
        updatedAt: new Date(),
      })
      .where(eq(updateProposals.id, proposalId))
      .returning();

    let affectedRuns: Awaited<ReturnType<ChangesService['runAffectedSuites']>> | undefined;
    if (options.runAffectedSuites) {
      affectedRuns = await this.runAffectedSuites(projectId, proposal.changeEventId, userId, {
        ...(options.environmentId ? { environmentId: options.environmentId } : {}),
        ...(options.dataSetId ? { dataSetId: options.dataSetId } : {}),
        extraCaseIds: [appliedCase.id],
      });
    }
    return {
      proposal: updated,
      case: appliedCase,
      ...(affectedRuns ? { affectedRuns } : {}),
    };
  }

  async rejectProposal(projectId: string, proposalId: string, userId: string, note?: string) {
    const proposal = await this.getProposalRow(projectId, proposalId);
    if (proposal.status !== 'pending') {
      throw conflict('Update proposal has already been reviewed');
    }
    const [updated] = await this.db.db
      .update(updateProposals)
      .set({
        status: 'rejected',
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewNote: note ?? '',
        updatedAt: new Date(),
      })
      .where(eq(updateProposals.id, proposalId))
      .returning();
    return updated;
  }
}

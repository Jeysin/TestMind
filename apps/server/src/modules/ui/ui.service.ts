import { Inject, Injectable } from '@nestjs/common';
import { buildDesktopUiCasesMessages, buildUiCasesMessages, PROMPT_VERSIONS } from '@testmind/ai';
import {
  capturePageSnapshot,
  describeLocator,
  locatorKey,
  normalizeUiLocator,
  UI_ASSERTION_ACTIONS,
  type UiCaseDefinition,
  type UiLocator,
  type UiPageContext,
  type UiPlatform,
  type UiStep,
  validateUiCaseDefinition,
} from '@testmind/runner-ui-web';
import { normalizeLocale, type SupportedLocale, uuidv7 } from '@testmind/shared';
import { and, desc, eq, getTableColumns, ilike, inArray } from 'drizzle-orm';
import { conflict, notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  environments,
  projects,
  testCases,
  testCaseVersions,
  testResults,
  uiHealEvents,
  uiHealProposals,
} from '../../db/schema';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';
import { logger } from '../../logger';
import { AiService } from '../ai/ai.service';
import { buildCaseSnapshot, diffSnapshots, summarizeChanges } from '../generation/case-versions';
import { SystemModelService } from '../system-model/system-model.service';
import { buildFixtureDesktopCases, normalizeAiDesktopUiCase } from './ui-desktop-fixture';
import {
  buildFixtureUiCases,
  normalizeAiUiCase,
  type UiCaseDraft,
  type UiModelLike,
} from './ui-fixture';

type CaseRow = typeof testCases.$inferSelect;
type ProposalRow = typeof uiHealProposals.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;

function normalizePlatform(value?: string): UiPlatform {
  if (value === 'electron' || value === 'windows') return value;
  return 'web';
}

function caseTypeForPlatform(platform: UiPlatform): 'ui_web' | 'ui_desktop' {
  return platform === 'web' ? 'ui_web' : 'ui_desktop';
}

function platformFromRow(row: CaseRow): UiPlatform {
  if (row.platform === 'electron' || row.platform === 'windows') return row.platform;
  return 'web';
}

export interface GenerateUiCasesInput {
  name?: string;
  description?: string;
  prompt?: string;
  scenario?: string;
  environmentId?: string;
  includePageContext?: boolean;
  platform?: UiPlatform;
  locale?: SupportedLocale;
}

export interface UiCaseInput {
  name: string;
  description?: string;
  path?: string;
  scenario?: string;
  platform?: UiPlatform;
  steps: UiStep[];
  variables?: Record<string, string>;
  tags?: string[];
  changeSummary?: string;
}

export interface UiCaseUpdateInput {
  name?: string;
  description?: string;
  path?: string;
  scenario?: string;
  platform?: UiPlatform;
  steps?: UiStep[];
  variables?: Record<string, string>;
  tags?: string[];
  changeSummary?: string;
}

export interface UiCaseFilters {
  status?: string;
  scenario?: string;
  q?: string;
  platform?: string;
}

export interface ProposalFilters {
  status?: string;
  kind?: string;
  caseId?: string;
}

export interface HealEventFilters {
  runId?: string;
  caseId?: string;
  status?: string;
  limit?: number;
}

const MAX_PAGE_CONTEXT_ARIA = 12_000;
const MAX_PAGE_CONTEXT_DOM = 8_000;

@Injectable()
export class UiService {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DbService,
    private readonly systemModel: SystemModelService,
    private readonly ai: AiService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  // ---------- Cases ----------

  async listCases(projectId: string, filters: UiCaseFilters = {}) {
    const conditions = [eq(testCases.projectId, projectId)];
    if (filters.platform === 'electron' || filters.platform === 'windows') {
      conditions.push(eq(testCases.type, 'ui_desktop'), eq(testCases.platform, filters.platform));
    } else if (filters.platform === 'desktop') {
      conditions.push(eq(testCases.type, 'ui_desktop'));
    } else if (filters.platform === 'all') {
      conditions.push(inArray(testCases.type, ['ui_web', 'ui_desktop']));
    } else {
      conditions.push(eq(testCases.type, 'ui_web'));
    }
    if (filters.status) conditions.push(eq(testCases.status, filters.status));
    if (filters.scenario) conditions.push(eq(testCases.scenario, filters.scenario));
    if (filters.q) conditions.push(ilike(testCases.name, `%${filters.q}%`));
    return this.db.db
      .select()
      .from(testCases)
      .where(and(...conditions))
      .orderBy(desc(testCases.updatedAt), desc(testCases.id));
  }

  async getCaseRow(projectId: string, caseId: string): Promise<CaseRow> {
    const [row] = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.id, caseId), eq(testCases.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('UI test case not found');
    return row;
  }

  async getCase(projectId: string, caseId: string) {
    const row = await this.getCaseRow(projectId, caseId);
    if (row.type !== 'ui_web' && row.type !== 'ui_desktop') {
      throw notFound('UI test case not found');
    }
    const versions = await this.db.db
      .select({
        id: testCaseVersions.id,
        version: testCaseVersions.version,
        changeSummary: testCaseVersions.changeSummary,
        createdBy: testCaseVersions.createdBy,
        createdAt: testCaseVersions.createdAt,
      })
      .from(testCaseVersions)
      .where(eq(testCaseVersions.caseId, caseId))
      .orderBy(desc(testCaseVersions.version));
    return { ...row, versions };
  }

  private caseDefinitionFromRow(
    row: CaseRow,
    overrides: Partial<UiCaseDefinition> = {},
  ): UiCaseDefinition {
    const request = (row.request ?? {}) as Record<string, unknown>;
    const variables =
      overrides.variables ??
      (request.variables && typeof request.variables === 'object'
        ? (request.variables as Record<string, string>)
        : {});
    return {
      name: overrides.name ?? row.name,
      description: overrides.description ?? row.description,
      path: overrides.path ?? row.path,
      scenario: overrides.scenario ?? row.scenario,
      platform: overrides.platform ?? platformFromRow(row),
      steps: overrides.steps ?? ((row.steps ?? []) as UiStep[]),
      variables,
      tags: overrides.tags ?? row.tags,
    };
  }

  private async resolveEnvironment(
    projectId: string,
    environmentId?: string,
  ): Promise<EnvironmentRow | undefined> {
    if (environmentId) {
      const [environment] = await this.db.db
        .select()
        .from(environments)
        .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
        .limit(1);
      return environment;
    }
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(eq(environments.projectId, projectId))
      .orderBy(environments.createdAt)
      .limit(1);
    return environment;
  }

  private async resolveContentLocale(projectId: string): Promise<SupportedLocale> {
    const [project] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return normalizeLocale(project?.contentLocale) ?? loadConfig().defaultLocale;
  }

  async generateCases(projectId: string, userId: string, input: GenerateUiCasesInput) {
    const locale = normalizeLocale(input.locale) ?? (await this.resolveContentLocale(projectId));
    const latest = await this.systemModel.getLatest(projectId);
    if (!latest) {
      throw validationError(undefined, '请先导入 OpenAPI 或扫描代码生成系统画像，再生成 UI 用例');
    }
    const modelLike: UiModelLike = {
      title: latest.title,
      version: latest.version,
      endpoints: latest.endpoints.map((endpoint) => ({
        method: endpoint.method,
        path: endpoint.path,
        summary: endpoint.summary,
        tags: endpoint.tags,
        requiresAuth: endpoint.requiresAuth,
      })),
      flows: latest.flows.map((flow) => ({
        name: flow.name,
        description: flow.description,
        endpointRefs: flow.endpointRefs,
      })),
    };
    const platform = normalizePlatform(input.platform);
    let drafts: UiCaseDraft[] =
      platform === 'web'
        ? buildFixtureUiCases(modelLike, locale)
        : buildFixtureDesktopCases(platform, modelLike, locale);
    let source: 'ai' | 'fixture' = 'fixture';
    let provider = 'fixture';
    let model = 'deterministic-fixture';
    let promptVersion = 'fixture-v1';
    let pageContextUsed = false;
    const warnings: string[] = [];
    const systemContext = {
      title: latest.title,
      version: latest.version,
      summary: latest.summary,
      endpoints: latest.endpoints.map((endpoint) => ({
        ref: `${endpoint.method.toUpperCase()} ${endpoint.path}`,
        method: endpoint.method.toUpperCase(),
        path: endpoint.path,
        summary: endpoint.summary,
        tags: endpoint.tags,
        requiresAuth: endpoint.requiresAuth,
      })),
      flows: latest.flows.map((flow) => ({
        name: flow.name,
        description: flow.description,
        endpointRefs: flow.endpointRefs,
      })),
      schemas: latest.schemas,
    };

    try {
      const ai = await this.ai.createGateway(projectId);
      if (!ai.isFixture && ai.gateway) {
        if (platform === 'web') {
          const environment = await this.resolveEnvironment(projectId, input.environmentId);
          let pageContext: UiPageContext | null = null;
          if (environment?.baseUrl && input.includePageContext !== false) {
            try {
              pageContext = await capturePageSnapshot(environment.baseUrl, { timeoutMs: 15000 });
              pageContextUsed = true;
            } catch (error) {
              warnings.push(
                `页面上下文采集失败：${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
          const existing = await this.listCases(projectId, { platform: 'web' });
          const messages = buildUiCasesMessages({
            context: systemContext,
            environment: environment?.baseUrl ? { baseUrl: environment.baseUrl } : null,
            pageContext: pageContext
              ? {
                  url: pageContext.url,
                  title: pageContext.title,
                  ariaSnapshot: pageContext.ariaSnapshot.slice(0, MAX_PAGE_CONTEXT_ARIA),
                  domSnippet: pageContext.domSnippet.slice(0, MAX_PAGE_CONTEXT_DOM),
                }
              : null,
            ...(input.prompt ? { prompt: input.prompt } : {}),
            existingCases: existing.map((item) => item.name),
            locale,
          });
          const response = await ai.gateway.completeJson<{ cases?: unknown[] }>({
            messages,
            purpose: 'ui_cases',
            temperature: 0.2,
          });
          const rawCases = Array.isArray(response.data?.cases) ? response.data.cases : [];
          const aiDrafts = rawCases
            .map((item) => normalizeAiUiCase(item))
            .filter((item): item is UiCaseDraft => Boolean(item));
          if (aiDrafts.length > 0) {
            drafts = aiDrafts;
            source = 'ai';
            provider = ai.provider;
            model = ai.model;
            promptVersion = PROMPT_VERSIONS.uiCases;
          } else {
            warnings.push(
              'AI 未返回合规的 UI 用例（已过滤非语义定位器/无断言步骤），已回退 fixture',
            );
          }
        } else {
          const existing = await this.listCases(projectId, { platform });
          const messages = buildDesktopUiCasesMessages({
            context: systemContext,
            platform,
            ...(input.prompt ? { prompt: input.prompt } : {}),
            existingCases: existing.map((item) => item.name),
            locale,
          });
          const response = await ai.gateway.completeJson<{ cases?: unknown[] }>({
            messages,
            purpose: 'desktop_ui_cases',
            temperature: 0.2,
          });
          const rawCases = Array.isArray(response.data?.cases) ? response.data.cases : [];
          const aiDrafts = rawCases
            .map((item) => normalizeAiDesktopUiCase(item, platform))
            .filter((item): item is UiCaseDraft => Boolean(item));
          if (aiDrafts.length > 0) {
            drafts = aiDrafts;
            source = 'ai';
            provider = ai.provider;
            model = ai.model;
            promptVersion = PROMPT_VERSIONS.desktopUiCases;
          } else {
            warnings.push(
              'AI 未返回合规的桌面 UI 用例（已过滤非语义定位器/无断言步骤），已回退 fixture',
            );
          }
        }
      }
    } catch (error) {
      logger.warn({ err: error, projectId }, 'AI UI case generation failed; using fixture');
      warnings.push(
        `AI 生成失败，已回退 fixture：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (input.name?.trim() && drafts.length > 0) {
      drafts = drafts.map((draft, index) =>
        index === 0 ? { ...draft, name: input.name?.trim().slice(0, 200) || draft.name } : draft,
      );
    }

    const created: CaseRow[] = [];
    for (const draft of drafts) {
      const id = uuidv7();
      const stepAssertions = draft.steps
        .filter((step) => UI_ASSERTION_ACTIONS.includes(step.action))
        .map((step) => ({
          type: step.action,
          target: step.target ?? null,
          expected: step.expected ?? null,
          match: step.match ?? null,
        }));
      const [row] = await this.db.db
        .insert(testCases)
        .values({
          id,
          projectId,
          planId: null,
          modelId: latest.id,
          type: caseTypeForPlatform(platform),
          name: draft.name,
          description: input.description?.trim() || draft.description,
          method: 'UI',
          path: draft.path,
          scenario: draft.scenario,
          request: {
            variables: draft.variables,
            rationale: draft.rationale,
            ...(pageContextUsed ? { pageContextUsed: true } : {}),
          },
          assertions: stepAssertions,
          variables: [],
          source: 'ai',
          confidence: draft.confidence,
          assertionStrength: stepAssertions.length,
          validationReport: {
            valid: true,
            warnings: [],
            errors: [],
            provider,
            model,
            promptVersion,
            generatorSource: draft.source,
            rationale: draft.rationale,
            platform,
            ...(pageContextUsed ? { pageContextUsed: true } : {}),
          },
          status: 'draft',
          taskId: null,
          createdBy: userId,
          version: 1,
          tags: draft.tags,
          scripts: {},
          extractions: [],
          steps: draft.steps,
          platform,
        })
        .returning();
      await this.db.db.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId: row.id,
        projectId,
        version: row.version,
        snapshot: buildCaseSnapshot(row as unknown as Record<string, unknown>),
        changeSummary:
          locale === 'en-US'
            ? draft.source === 'ai'
              ? 'AI generated UI case'
              : 'Fixture generated UI case'
            : draft.source === 'ai'
              ? 'AI 生成 UI 用例'
              : 'Fixture 生成 UI 用例',
        createdBy: userId,
      });
      created.push(row);
    }

    return {
      items: created,
      source,
      provider,
      model,
      promptVersion,
      pageContextUsed,
      warnings,
    };
  }

  async createCase(projectId: string, userId: string, input: UiCaseInput) {
    const platform = normalizePlatform(input.platform);
    const definition: UiCaseDefinition = {
      name: input.name.trim(),
      description: input.description ?? '',
      path: input.path?.trim() || (platform === 'web' ? '/' : ''),
      scenario: input.scenario?.trim() || 'smoke',
      platform,
      steps: input.steps,
      variables: input.variables ?? {},
      tags:
        input.tags ??
        (platform === 'web'
          ? ['ui_web', input.scenario?.trim() || 'smoke']
          : ['ui_desktop', platform, input.scenario?.trim() || 'smoke']),
    };
    const validation = validateUiCaseDefinition(definition);
    if (!validation.valid) {
      throw validationError(
        { errors: validation.errors },
        `UI 用例校验失败：${validation.errors.join('; ')}`,
      );
    }
    const latest = await this.systemModel.getLatest(projectId);
    const id = uuidv7();
    const stepAssertions = definition.steps
      .filter((step) => UI_ASSERTION_ACTIONS.includes(step.action))
      .map((step) => ({
        type: step.action,
        target: step.target ?? null,
        expected: step.expected ?? null,
        match: step.match ?? null,
      }));
    return this.db.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(testCases)
        .values({
          id,
          projectId,
          planId: null,
          modelId: latest?.id ?? null,
          type: caseTypeForPlatform(platform),
          name: definition.name,
          description: definition.description ?? '',
          method: 'UI',
          path: definition.path ?? '',
          scenario: definition.scenario ?? 'smoke',
          request: { variables: definition.variables ?? {}, rationale: '手动创建' },
          assertions: stepAssertions,
          variables: [],
          source: 'human',
          confidence: 1,
          assertionStrength: stepAssertions.length,
          validationReport: {
            valid: true,
            warnings: validation.warnings,
            errors: [],
            platform,
          },
          status: 'draft',
          taskId: null,
          createdBy: userId,
          version: 1,
          tags: definition.tags ?? [],
          scripts: {},
          extractions: [],
          steps: definition.steps,
          platform,
        })
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId: row.id,
        projectId,
        version: row.version,
        snapshot: buildCaseSnapshot(row as unknown as Record<string, unknown>),
        changeSummary: platform === 'web' ? '手动创建 UI 用例' : '手动创建桌面 UI 用例',
        createdBy: userId,
      });
      return row;
    });
  }

  async updateCase(projectId: string, caseId: string, input: UiCaseUpdateInput, userId?: string) {
    const existing = await this.getCaseRow(projectId, caseId);
    if (existing.type !== 'ui_web' && existing.type !== 'ui_desktop') {
      throw validationError(undefined, '仅支持编辑 UI 用例');
    }
    const request = (existing.request ?? {}) as Record<string, unknown>;
    const nextSteps = input.steps ?? ((existing.steps ?? []) as UiStep[]);
    const nextVariables =
      input.variables ??
      (request.variables && typeof request.variables === 'object'
        ? (request.variables as Record<string, string>)
        : {});
    const nextName = input.name?.trim() || existing.name;
    const nextDescription = input.description ?? existing.description;
    const nextPath = input.path !== undefined ? input.path.trim() : existing.path;
    const nextScenario = input.scenario?.trim() || existing.scenario;
    const nextPlatform = input.platform
      ? normalizePlatform(input.platform)
      : platformFromRow(existing);
    const nextType = caseTypeForPlatform(nextPlatform);
    const nextTags = input.tags ?? existing.tags;
    const definition: UiCaseDefinition = {
      name: nextName,
      description: nextDescription,
      path: nextPath,
      scenario: nextScenario,
      platform: nextPlatform,
      steps: nextSteps,
      variables: nextVariables,
      tags: nextTags,
    };
    const validation = validateUiCaseDefinition(definition);
    if (!validation.valid) {
      throw validationError(
        { errors: validation.errors },
        `UI 用例校验失败：${validation.errors.join('; ')}`,
      );
    }
    const nextRequest = { ...request, variables: nextVariables };
    const candidate = {
      ...existing,
      name: nextName,
      description: nextDescription,
      path: nextPath,
      scenario: nextScenario,
      platform: nextPlatform,
      type: nextType,
      steps: nextSteps,
      tags: nextTags,
      request: nextRequest,
    } as CaseRow;
    const diff = diffSnapshots(
      buildCaseSnapshot(existing as unknown as Record<string, unknown>),
      buildCaseSnapshot(candidate as unknown as Record<string, unknown>),
    );
    if (diff.length === 0) return existing;
    const newVersion = existing.version + 1;
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(testCases)
        .set({
          name: nextName,
          description: nextDescription,
          path: nextPath,
          scenario: nextScenario,
          platform: nextPlatform,
          type: nextType,
          steps: nextSteps,
          tags: nextTags,
          request: nextRequest,
          version: newVersion,
          updatedAt: new Date(),
        })
        .where(eq(testCases.id, caseId))
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId,
        projectId,
        version: newVersion,
        snapshot: buildCaseSnapshot(updated as unknown as Record<string, unknown>),
        changeSummary: input.changeSummary?.trim() || summarizeChanges(diff),
        createdBy: userId ?? null,
      });
      return updated;
    });
  }

  async setCaseStatus(projectId: string, caseId: string, status: string) {
    const existing = await this.getCaseRow(projectId, caseId);
    if (existing.type !== 'ui_web' && existing.type !== 'ui_desktop') {
      throw notFound('UI test case not found');
    }
    const [updated] = await this.db.db
      .update(testCases)
      .set({ status, updatedAt: new Date() })
      .where(eq(testCases.id, caseId))
      .returning();
    return updated;
  }

  async deleteCase(projectId: string, caseId: string) {
    const existing = await this.getCaseRow(projectId, caseId);
    if (existing.type !== 'ui_web' && existing.type !== 'ui_desktop') {
      throw notFound('UI test case not found');
    }
    await this.db.db.delete(testCases).where(eq(testCases.id, caseId));
  }

  /** Applies a healed locator to a case step (bumps version, writes version snapshot). */
  async applyLocatorChange(
    projectId: string,
    caseId: string,
    stepIndex: number,
    newLocator: UiLocator,
    meta: { userId?: string | null; changeSummary: string },
  ): Promise<CaseRow> {
    const existing = await this.getCaseRow(projectId, caseId);
    const steps = Array.isArray(existing.steps)
      ? (existing.steps as UiStep[]).map((step) => ({ ...step }))
      : [];
    const step = steps[stepIndex];
    if (!step) throw validationError(undefined, `步骤 ${stepIndex + 1} 不存在`);
    if (!step.target) throw validationError(undefined, `步骤 ${stepIndex + 1} 没有可更新的定位器`);
    step.target = newLocator;
    const definition = this.caseDefinitionFromRow(existing, { steps });
    const validation = validateUiCaseDefinition(definition);
    if (!validation.valid) {
      throw validationError(
        { errors: validation.errors },
        `自愈定位器校验失败：${validation.errors.join('; ')}`,
      );
    }
    const newVersion = existing.version + 1;
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(testCases)
        .set({ steps, version: newVersion, updatedAt: new Date() })
        .where(eq(testCases.id, caseId))
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId,
        projectId,
        version: newVersion,
        snapshot: buildCaseSnapshot(updated as unknown as Record<string, unknown>),
        changeSummary: meta.changeSummary,
        createdBy: meta.userId ?? null,
      });
      return updated;
    });
  }

  /** Applies a human-confirmed assertion expectation change to a case step. */
  async applyAssertionChange(
    projectId: string,
    caseId: string,
    stepIndex: number,
    expected: string,
    meta: { userId?: string | null; changeSummary: string },
  ): Promise<CaseRow> {
    const existing = await this.getCaseRow(projectId, caseId);
    const steps = Array.isArray(existing.steps)
      ? (existing.steps as UiStep[]).map((step) => ({ ...step }))
      : [];
    const step = steps[stepIndex];
    if (!step) throw validationError(undefined, `步骤 ${stepIndex + 1} 不存在`);
    step.expected = expected;
    const definition = this.caseDefinitionFromRow(existing, { steps });
    const validation = validateUiCaseDefinition(definition);
    if (!validation.valid) {
      throw validationError(
        { errors: validation.errors },
        `断言更新校验失败：${validation.errors.join('; ')}`,
      );
    }
    const newVersion = existing.version + 1;
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(testCases)
        .set({ steps, version: newVersion, updatedAt: new Date() })
        .where(eq(testCases.id, caseId))
        .returning();
      await tx.insert(testCaseVersions).values({
        id: uuidv7(),
        caseId,
        projectId,
        version: newVersion,
        snapshot: buildCaseSnapshot(updated as unknown as Record<string, unknown>),
        changeSummary: meta.changeSummary,
        createdBy: meta.userId ?? null,
      });
      return updated;
    });
  }

  // ---------- Heal proposals ----------

  async listProposals(projectId: string, filters: ProposalFilters = {}) {
    const conditions = [eq(uiHealProposals.projectId, projectId)];
    if (filters.status) conditions.push(eq(uiHealProposals.status, filters.status));
    if (filters.kind) conditions.push(eq(uiHealProposals.kind, filters.kind));
    if (filters.caseId) conditions.push(eq(uiHealProposals.caseId, filters.caseId));
    return this.db.db
      .select({
        ...getTableColumns(uiHealProposals),
        caseName: testCases.name,
        casePath: testCases.path,
      })
      .from(uiHealProposals)
      .leftJoin(testCases, eq(uiHealProposals.caseId, testCases.id))
      .where(and(...conditions))
      .orderBy(desc(uiHealProposals.createdAt), desc(uiHealProposals.id))
      .limit(200);
  }

  async getProposalRow(projectId: string, proposalId: string): Promise<ProposalRow> {
    const [row] = await this.db.db
      .select()
      .from(uiHealProposals)
      .where(and(eq(uiHealProposals.id, proposalId), eq(uiHealProposals.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('UI heal proposal not found');
    return row;
  }

  async acceptProposal(projectId: string, proposalId: string, userId: string, note?: string) {
    const proposal = await this.getProposalRow(projectId, proposalId);
    if (proposal.status !== 'pending') {
      throw conflict('该自愈建议已处理');
    }
    if (!proposal.caseId) {
      throw validationError(undefined, '关联用例已删除，无法应用建议');
    }
    let updatedCase: CaseRow;
    if (proposal.kind === 'locator') {
      const locator = normalizeUiLocator(proposal.newLocator, { allowCss: false });
      if (!locator) throw validationError(undefined, '自愈建议缺少有效的语义定位器');
      updatedCase = await this.applyLocatorChange(
        projectId,
        proposal.caseId,
        proposal.stepIndex,
        locator,
        {
          userId,
          changeSummary: `人工确认自愈建议：步骤 ${proposal.stepIndex + 1} 定位器更新为 ${describeLocator(locator)}`,
        },
      );
    } else if (proposal.kind === 'assertion') {
      const proposed = (proposal.proposedChange ?? {}) as Record<string, unknown>;
      const expected = proposed.expected;
      if (typeof expected !== 'string') {
        throw validationError(undefined, '该断言建议缺少可应用的期望值，请在用例编辑器中人工修改');
      }
      updatedCase = await this.applyAssertionChange(
        projectId,
        proposal.caseId,
        proposal.stepIndex,
        expected,
        {
          userId,
          changeSummary: `人工确认断言更新：步骤 ${proposal.stepIndex + 1} 期望值改为 "${expected}"`,
        },
      );
    } else {
      throw validationError(
        undefined,
        '步骤变更建议需在用例编辑器中人工修改步骤后保存，不能自动应用',
      );
    }
    const [updatedProposal] = await this.db.db
      .update(uiHealProposals)
      .set({
        status: 'applied',
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewNote: note?.trim() ?? '',
        appliedCaseId: updatedCase.id,
        appliedVersion: updatedCase.version,
        updatedAt: new Date(),
      })
      .where(eq(uiHealProposals.id, proposalId))
      .returning();
    return { proposal: updatedProposal, case: updatedCase };
  }

  async rejectProposal(projectId: string, proposalId: string, userId: string, note?: string) {
    const proposal = await this.getProposalRow(projectId, proposalId);
    if (proposal.status !== 'pending') {
      throw conflict('该自愈建议已处理');
    }
    const [updated] = await this.db.db
      .update(uiHealProposals)
      .set({
        status: 'rejected',
        reviewedBy: userId,
        reviewedAt: new Date(),
        reviewNote: note?.trim() ?? '',
        updatedAt: new Date(),
      })
      .where(eq(uiHealProposals.id, proposalId))
      .returning();
    return updated;
  }

  // ---------- Heal events & metrics ----------

  async listHealEvents(projectId: string, filters: HealEventFilters = {}) {
    const conditions = [eq(uiHealEvents.projectId, projectId)];
    if (filters.runId) conditions.push(eq(uiHealEvents.runId, filters.runId));
    if (filters.caseId) conditions.push(eq(uiHealEvents.caseId, filters.caseId));
    if (filters.status) conditions.push(eq(uiHealEvents.status, filters.status));
    const limit = Math.max(1, Math.min(filters.limit ?? 200, 500));
    return this.db.db
      .select()
      .from(uiHealEvents)
      .where(and(...conditions))
      .orderBy(desc(uiHealEvents.createdAt), desc(uiHealEvents.id))
      .limit(limit);
  }

  async getMetrics(projectId: string) {
    const events = await this.db.db
      .select({
        status: uiHealEvents.status,
        layer: uiHealEvents.layer,
        kind: uiHealEvents.kind,
        durationMs: uiHealEvents.durationMs,
      })
      .from(uiHealEvents)
      .where(eq(uiHealEvents.projectId, projectId));
    const healedEvents = events.filter((item) => item.status === 'healed');
    const failedEvents = events.filter((item) => item.status === 'failed');
    const blockedEvents = events.filter((item) => item.status === 'blocked');
    const attempts = healedEvents.length + failedEvents.length;
    const healSuccessRate = attempts > 0 ? healedEvents.length / attempts : 0;
    const avgHealDurationMs =
      healedEvents.length > 0
        ? Math.round(
            healedEvents.reduce((sum, item) => sum + Number(item.durationMs ?? 0), 0) /
              healedEvents.length,
          )
        : 0;

    const healedResults = await this.db.db
      .select({ id: testResults.id, status: testResults.status })
      .from(testResults)
      .where(and(eq(testResults.projectId, projectId), eq(testResults.healed, true)));
    const failedAfterHeal = healedResults.filter((item) => item.status !== 'passed').length;

    const proposals = await this.db.db
      .select({
        kind: uiHealProposals.kind,
        status: uiHealProposals.status,
        autoApplied: uiHealProposals.autoApplied,
      })
      .from(uiHealProposals)
      .where(eq(uiHealProposals.projectId, projectId));
    const rejectedLocator = proposals.filter(
      (item) => item.kind === 'locator' && item.status === 'rejected',
    ).length;
    const misRepairs = failedAfterHeal + rejectedLocator;
    const misRepairRate =
      healedResults.length > 0 ? Math.min(1, misRepairs / healedResults.length) : 0;

    const uiCases = await this.db.db
      .select({ uiHealthStatus: testCases.uiHealthStatus, platform: testCases.platform })
      .from(testCases)
      .where(
        and(eq(testCases.projectId, projectId), inArray(testCases.type, ['ui_web', 'ui_desktop'])),
      );

    return {
      uiCaseCount: uiCases.length,
      webCaseCount: uiCases.filter((item) => item.platform === 'web' || !item.platform).length,
      electronCaseCount: uiCases.filter((item) => item.platform === 'electron').length,
      windowsCaseCount: uiCases.filter((item) => item.platform === 'windows').length,
      desktopCaseCount: uiCases.filter(
        (item) => item.platform === 'electron' || item.platform === 'windows',
      ).length,
      healAttempts: attempts,
      healedEvents: healedEvents.length,
      failedHealEvents: failedEvents.length,
      blockedEvents: blockedEvents.length,
      guardrailBlocked: blockedEvents.length,
      healSuccessRate: Number(healSuccessRate.toFixed(4)),
      healedResults: healedResults.length,
      failedAfterHeal,
      rejectedLocatorProposals: rejectedLocator,
      misRepairRate: Number(misRepairRate.toFixed(4)),
      avgHealDurationMs,
      byLayer: {
        layer1: healedEvents.filter((item) => item.layer === 1).length,
        layer2: healedEvents.filter((item) => item.layer === 2).length,
        layer3: healedEvents.filter((item) => item.layer === 3).length,
      },
      flakyCases: uiCases.filter((item) => item.uiHealthStatus === 'flaky').length,
      needsMaintenanceCases: uiCases.filter((item) => item.uiHealthStatus === 'needs_maintenance')
        .length,
      pendingProposals: proposals.filter((item) => item.status === 'pending').length,
      autoAppliedProposals: proposals.filter((item) => item.autoApplied).length,
      autoApplyPolicy: this.config.uiHealAutoApply,
    };
  }

  // ---------- Result artifacts ----------

  private artifactContentType(name: string): string {
    const lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.zip')) return 'application/zip';
    if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
    if (lower.endsWith('.txt')) return 'text/plain; charset=utf-8';
    if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
    return 'application/octet-stream';
  }

  async getResultArtifact(projectId: string, resultId: string, artifact: string) {
    const [row] = await this.db.db
      .select({ artifacts: testResults.artifacts })
      .from(testResults)
      .where(and(eq(testResults.id, resultId), eq(testResults.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('Test result not found');
    const artifacts = (row.artifacts ?? {}) as Record<string, unknown>;
    const files = (artifacts.files ?? {}) as Record<string, string>;
    const key = files[artifact];
    if (!key) throw notFound('UI artifact not found');
    const buffer = await this.storage.get(key);
    return { filename: artifact, contentType: this.artifactContentType(artifact), buffer };
  }

  async getArtifactByKey(projectId: string, key: string) {
    const prefix = `projects/${projectId}/ui/`;
    if (!key?.startsWith(prefix) || key.includes('..')) {
      throw validationError(undefined, 'Invalid artifact key');
    }
    const buffer = await this.storage.get(key);
    const filename = key.split('/').pop() || 'artifact';
    return { filename, contentType: this.artifactContentType(filename), buffer };
  }

  // Helper used by the executor to avoid duplicate pending locator proposals.
  findPendingLocatorProposal(
    pending: ProposalRow[],
    caseId: string,
    stepIndex: number,
    newLocator: UiLocator,
  ): ProposalRow | undefined {
    const targetKey = locatorKey(newLocator);
    return pending.find(
      (item) =>
        item.caseId === caseId &&
        item.stepIndex === stepIndex &&
        item.kind === 'locator' &&
        item.status === 'pending' &&
        item.newLocator &&
        locatorKey(
          normalizeUiLocator(item.newLocator, { allowCss: false }) ?? {
            strategy: 'css',
            value: '',
          },
        ) === targetKey,
    );
  }
}

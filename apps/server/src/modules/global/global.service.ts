import { Injectable } from '@nestjs/common';
import type { UserSummary } from '@testmind/shared';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import {
  aiCallLogs,
  apiEndpoints,
  auditLogs,
  businessFlows,
  defects,
  environments,
  generationTasks,
  perfScenarios,
  projectMembers,
  projects,
  systemModels,
  testCases,
  testDataSets,
  testPlans,
  testRuns,
  testSuites,
} from '../../db/schema';
import { generationTaskPublicColumns } from '../generation/task-columns';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UI_CASE_TYPES = ['ui_web', 'ui_desktop'];

function likePattern(value: string): string {
  return `%${value.replace(/[%_]/g, (char) => `\\${char}`)}%`;
}

function queryString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export interface GlobalListFilters {
  projectId?: string;
  q?: string;
  status?: string;
  type?: string;
  method?: string;
  riskLevel?: string;
  platform?: string;
  severity?: string;
  priority?: string;
}

@Injectable()
export class GlobalService {
  constructor(private readonly db: DbService) {}

  private async accessibleProjects(user: UserSummary) {
    if (user.role === 'admin') {
      return this.db.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .orderBy(desc(projects.createdAt));
    }
    return this.db.db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .innerJoin(
        projectMembers,
        and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, user.id)),
      )
      .orderBy(desc(projects.createdAt));
  }

  private resolveScope(
    accessible: Array<{ id: string; name: string }>,
    projectId?: string,
  ): { ids: string[]; names: Map<string, string> } | null {
    const names = new Map(accessible.map((item) => [item.id, item.name]));
    if (projectId) {
      if (!UUID_RE.test(projectId) || !names.has(projectId)) return null;
      return { ids: [projectId], names };
    }
    if (accessible.length === 0) return null;
    return { ids: accessible.map((item) => item.id), names };
  }

  private async latestModels(projectIds: string[]) {
    const rows = await this.db.db
      .select({
        id: systemModels.id,
        projectId: systemModels.projectId,
        version: systemModels.version,
        title: systemModels.title,
      })
      .from(systemModels)
      .where(inArray(systemModels.projectId, projectIds))
      .orderBy(desc(systemModels.version), desc(systemModels.createdAt));
    const latest = new Map<
      string,
      { id: string; projectId: string; version: number; title: string }
    >();
    for (const row of rows) {
      if (!latest.has(row.projectId)) latest.set(row.projectId, row);
    }
    return [...latest.values()];
  }

  async listProjects(user: UserSummary) {
    return { items: await this.accessibleProjects(user) };
  }

  async listFlows(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };
    const models = await this.latestModels(scope.ids);
    if (models.length === 0) return { items: [], total: 0, page, pageSize };
    const modelById = new Map(models.map((model) => [model.id, model]));

    const conditions = [
      inArray(
        businessFlows.modelId,
        models.map((model) => model.id),
      ),
    ];
    if (filters.riskLevel) conditions.push(eq(businessFlows.riskLevel, filters.riskLevel));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(businessFlows.name, pattern),
        ilike(businessFlows.description, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(businessFlows).where(where);
    const rows = await this.db.db
      .select()
      .from(businessFlows)
      .where(where)
      .orderBy(businessFlows.name)
      .limit(pageSize)
      .offset(offset);
    const items = rows.map((row) => {
      const model = modelById.get(row.modelId);
      const projectId = model?.projectId ?? '';
      return {
        ...row,
        projectId,
        projectName: scope.names.get(projectId) ?? '',
        modelVersion: model?.version ?? null,
        modelTitle: model?.title ?? '',
      };
    });
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listEndpoints(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };
    const models = await this.latestModels(scope.ids);
    if (models.length === 0) return { items: [], total: 0, page, pageSize };
    const modelById = new Map(models.map((model) => [model.id, model]));

    const conditions = [
      inArray(
        apiEndpoints.modelId,
        models.map((model) => model.id),
      ),
    ];
    if (filters.method) conditions.push(eq(apiEndpoints.method, filters.method.toUpperCase()));
    if (filters.riskLevel) conditions.push(eq(apiEndpoints.riskLevel, filters.riskLevel));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(apiEndpoints.path, pattern),
        ilike(apiEndpoints.summary, pattern),
        ilike(apiEndpoints.operationId, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(apiEndpoints).where(where);
    const rows = await this.db.db
      .select()
      .from(apiEndpoints)
      .where(where)
      .orderBy(apiEndpoints.path, apiEndpoints.method)
      .limit(pageSize)
      .offset(offset);
    const items = rows.map((row) => {
      const model = modelById.get(row.modelId);
      const projectId = model?.projectId ?? '';
      return {
        ...row,
        projectId,
        projectName: scope.names.get(projectId) ?? '',
        modelVersion: model?.version ?? null,
        modelTitle: model?.title ?? '',
      };
    });
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listTestPlans(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(testPlans.projectId, scope.ids)];
    if (filters.status) conditions.push(eq(testPlans.status, filters.status));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(ilike(testPlans.name, pattern), ilike(testPlans.summary, pattern));
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testPlans).where(where);
    const items = await this.db.db
      .select({ ...getTableColumns(testPlans), projectName: projects.name })
      .from(testPlans)
      .innerJoin(projects, eq(projects.id, testPlans.projectId))
      .where(where)
      .orderBy(desc(testPlans.updatedAt), desc(testPlans.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listTestCases(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(testCases.projectId, scope.ids)];
    if (filters.type) conditions.push(eq(testCases.type, filters.type));
    if (filters.status) conditions.push(eq(testCases.status, filters.status));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(testCases.name, pattern),
        ilike(testCases.description, pattern),
        ilike(testCases.path, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testCases).where(where);
    const items = await this.db.db
      .select({
        id: testCases.id,
        projectId: testCases.projectId,
        projectName: projects.name,
        type: testCases.type,
        name: testCases.name,
        description: testCases.description,
        method: testCases.method,
        path: testCases.path,
        scenario: testCases.scenario,
        status: testCases.status,
        source: testCases.source,
        confidence: testCases.confidence,
        version: testCases.version,
        tags: testCases.tags,
        runCount: testCases.runCount,
        passCount: testCases.passCount,
        avgDurationMs: testCases.avgDurationMs,
        stabilityScore: testCases.stabilityScore,
        lastRunStatus: testCases.lastRunStatus,
        lastVerifiedAt: testCases.lastVerifiedAt,
        createdAt: testCases.createdAt,
        updatedAt: testCases.updatedAt,
      })
      .from(testCases)
      .innerJoin(projects, eq(projects.id, testCases.projectId))
      .where(where)
      .orderBy(desc(testCases.updatedAt), desc(testCases.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listSuites(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(testSuites.projectId, scope.ids)];
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(ilike(testSuites.name, pattern), ilike(testSuites.description, pattern));
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testSuites).where(where);
    const items = await this.db.db
      .select({
        id: testSuites.id,
        projectId: testSuites.projectId,
        projectName: projects.name,
        name: testSuites.name,
        description: testSuites.description,
        type: testSuites.type,
        caseIds: testSuites.caseIds,
        createdBy: testSuites.createdBy,
        createdAt: testSuites.createdAt,
        updatedAt: testSuites.updatedAt,
      })
      .from(testSuites)
      .innerJoin(projects, eq(projects.id, testSuites.projectId))
      .where(where)
      .orderBy(desc(testSuites.updatedAt), desc(testSuites.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listDataSets(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(testDataSets.projectId, scope.ids)];
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(testDataSets.name, pattern),
        ilike(testDataSets.description, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testDataSets).where(where);
    const items = await this.db.db
      .select({
        id: testDataSets.id,
        projectId: testDataSets.projectId,
        projectName: projects.name,
        name: testDataSets.name,
        description: testDataSets.description,
        rowCount: sql<number>`coalesce(jsonb_array_length(${testDataSets.rows}), 0)`,
        createdAt: testDataSets.createdAt,
        updatedAt: testDataSets.updatedAt,
      })
      .from(testDataSets)
      .innerJoin(projects, eq(projects.id, testDataSets.projectId))
      .where(where)
      .orderBy(desc(testDataSets.updatedAt), desc(testDataSets.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listPerfScenarios(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(perfScenarios.projectId, scope.ids)];
    if (filters.status) conditions.push(eq(perfScenarios.status, filters.status));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(perfScenarios.name, pattern),
        ilike(perfScenarios.description, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(perfScenarios).where(where);
    const items = await this.db.db
      .select({
        id: perfScenarios.id,
        projectId: perfScenarios.projectId,
        projectName: projects.name,
        name: perfScenarios.name,
        description: perfScenarios.description,
        template: perfScenarios.template,
        targetEndpoints: perfScenarios.targetEndpoints,
        loadProfile: perfScenarios.loadProfile,
        thresholds: perfScenarios.thresholds,
        version: perfScenarios.version,
        status: perfScenarios.status,
        source: perfScenarios.source,
        createdAt: perfScenarios.createdAt,
        updatedAt: perfScenarios.updatedAt,
      })
      .from(perfScenarios)
      .innerJoin(projects, eq(projects.id, perfScenarios.projectId))
      .where(where)
      .orderBy(desc(perfScenarios.updatedAt), desc(perfScenarios.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listUiCases(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [
      inArray(testCases.projectId, scope.ids),
      inArray(testCases.type, UI_CASE_TYPES),
    ];
    const platform = filters.platform;
    if (platform === 'web') conditions.push(eq(testCases.type, 'ui_web'));
    else if (platform === 'desktop') conditions.push(eq(testCases.type, 'ui_desktop'));
    else if (platform === 'electron' || platform === 'windows') {
      conditions.push(eq(testCases.type, 'ui_desktop'), eq(testCases.platform, platform));
    }
    if (filters.status) conditions.push(eq(testCases.status, filters.status));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(testCases.name, pattern),
        ilike(testCases.description, pattern),
        ilike(testCases.path, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testCases).where(where);
    const items = await this.db.db
      .select({
        id: testCases.id,
        projectId: testCases.projectId,
        projectName: projects.name,
        type: testCases.type,
        name: testCases.name,
        description: testCases.description,
        path: testCases.path,
        scenario: testCases.scenario,
        platform: testCases.platform,
        status: testCases.status,
        version: testCases.version,
        tags: testCases.tags,
        runCount: testCases.runCount,
        passCount: testCases.passCount,
        lastRunStatus: testCases.lastRunStatus,
        healCount: testCases.healCount,
        uiHealthStatus: testCases.uiHealthStatus,
        createdAt: testCases.createdAt,
        updatedAt: testCases.updatedAt,
      })
      .from(testCases)
      .innerJoin(projects, eq(projects.id, testCases.projectId))
      .where(where)
      .orderBy(desc(testCases.updatedAt), desc(testCases.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listRuns(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(testRuns.projectId, scope.ids)];
    if (filters.status) conditions.push(eq(testRuns.status, filters.status));
    if (filters.type) conditions.push(eq(testRuns.type, filters.type));
    if (filters.q) conditions.push(ilike(testRuns.name, likePattern(filters.q)));
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(testRuns).where(where);
    const items = await this.db.db
      .select({
        ...getTableColumns(testRuns),
        projectName: projects.name,
        suiteName: testSuites.name,
        environmentName: environments.name,
        dataSetName: testDataSets.name,
      })
      .from(testRuns)
      .innerJoin(projects, eq(projects.id, testRuns.projectId))
      .leftJoin(testSuites, eq(testRuns.suiteId, testSuites.id))
      .leftJoin(environments, eq(testRuns.environmentId, environments.id))
      .leftJoin(testDataSets, eq(testRuns.dataSetId, testDataSets.id))
      .where(where)
      .orderBy(desc(testRuns.createdAt), desc(testRuns.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listDefects(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(defects.projectId, scope.ids)];
    if (filters.status) {
      const values = filters.status
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      if (values.length === 1) conditions.push(eq(defects.status, values[0]));
      else if (values.length > 1) conditions.push(inArray(defects.status, values));
    }
    if (filters.severity) conditions.push(eq(defects.severity, filters.severity));
    if (filters.priority) conditions.push(eq(defects.priority, filters.priority));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(defects.title, pattern),
        ilike(defects.description, pattern),
        ilike(defects.code, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(defects).where(where);
    const items = await this.db.db
      .select({
        id: defects.id,
        projectId: defects.projectId,
        projectName: projects.name,
        number: defects.number,
        code: defects.code,
        title: defects.title,
        description: defects.description,
        status: defects.status,
        severity: defects.severity,
        priority: defects.priority,
        assigneeId: defects.assigneeId,
        reporterId: defects.reporterId,
        caseId: defects.caseId,
        runId: defects.runId,
        foundVersion: defects.foundVersion,
        fixedVersion: defects.fixedVersion,
        tags: defects.tags,
        createdAt: defects.createdAt,
        updatedAt: defects.updatedAt,
        closedAt: defects.closedAt,
      })
      .from(defects)
      .innerJoin(projects, eq(projects.id, defects.projectId))
      .where(where)
      .orderBy(desc(defects.updatedAt), desc(defects.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async listGenerationTasks(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const scope = this.resolveScope(accessible, filters.projectId);
    if (!scope) return { items: [], total: 0, page, pageSize };

    const conditions = [inArray(generationTasks.projectId, scope.ids)];
    if (filters.status) conditions.push(eq(generationTasks.status, filters.status));
    if (filters.type) conditions.push(eq(generationTasks.type, filters.type));
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(generationTasks.type, pattern),
        ilike(generationTasks.stage, pattern),
        ilike(generationTasks.error, pattern),
        ilike(projects.name, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db
      .select({ value: count() })
      .from(generationTasks)
      .innerJoin(projects, eq(projects.id, generationTasks.projectId))
      .where(where);
    const items = await this.db.db
      .select({
        ...generationTaskPublicColumns,
        projectName: projects.name,
      })
      .from(generationTasks)
      .innerJoin(projects, eq(projects.id, generationTasks.projectId))
      .where(where)
      .orderBy(desc(generationTasks.createdAt), desc(generationTasks.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async getGenerationTask(user: UserSummary, taskId: string) {
    if (!UUID_RE.test(taskId)) {
      return null;
    }
    const [task] = await this.db.db
      .select({
        ...generationTaskPublicColumns,
        projectName: projects.name,
      })
      .from(generationTasks)
      .innerJoin(projects, eq(projects.id, generationTasks.projectId))
      .where(eq(generationTasks.id, taskId))
      .limit(1);
    if (!task) return null;
    const accessible = await this.accessibleProjects(user);
    if (!accessible.some((item) => item.id === task.projectId)) return null;
    const [usageRow] = await this.db.db
      .select({
        promptTokens: sql<number>`coalesce(sum(${aiCallLogs.promptTokens}), 0)`,
        completionTokens: sql<number>`coalesce(sum(${aiCallLogs.completionTokens}), 0)`,
        totalTokens: sql<number>`coalesce(sum(${aiCallLogs.totalTokens}), 0)`,
        durationMs: sql<number>`coalesce(sum(${aiCallLogs.durationMs}), 0)`,
        callCount: count(aiCallLogs.id),
      })
      .from(aiCallLogs)
      .where(eq(aiCallLogs.taskId, task.id));
    const usage = {
      promptTokens: Number(usageRow?.promptTokens ?? 0),
      completionTokens: Number(usageRow?.completionTokens ?? 0),
      totalTokens: Number(usageRow?.totalTokens ?? 0),
      durationMs: Number(usageRow?.durationMs ?? 0),
      callCount: Number(usageRow?.callCount ?? 0),
    };
    return { ...task, usage };
  }

  async listAuditLogs(
    user: UserSummary,
    filters: GlobalListFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const accessible = await this.accessibleProjects(user);
    const allowedIds = new Set(accessible.map((item) => item.id));
    let scopeIds: string[];
    const includeGlobal = user.role === 'admin';

    if (user.role === 'admin') {
      scopeIds = [...allowedIds];
    } else {
      const adminRows = await this.db.db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .where(
          and(eq(projectMembers.userId, user.id), inArray(projectMembers.role, ['owner', 'admin'])),
        );
      scopeIds = adminRows.map((row) => row.projectId).filter((id) => allowedIds.has(id));
    }

    if (filters.projectId) {
      if (!UUID_RE.test(filters.projectId) || !allowedIds.has(filters.projectId)) {
        return { items: [], total: 0, page, pageSize };
      }
      if (!includeGlobal && !scopeIds.includes(filters.projectId)) {
        return { items: [], total: 0, page, pageSize };
      }
      scopeIds = [filters.projectId];
    } else if (!includeGlobal && scopeIds.length === 0) {
      return { items: [], total: 0, page, pageSize };
    }

    const conditions = [];
    if (filters.projectId || !includeGlobal) {
      conditions.push(inArray(auditLogs.projectId, scopeIds));
    } else {
      const scopeFilter =
        scopeIds.length > 0
          ? or(inArray(auditLogs.projectId, scopeIds), isNull(auditLogs.projectId))
          : undefined;
      if (scopeFilter) conditions.push(scopeFilter);
    }
    if (filters.q) {
      const pattern = likePattern(filters.q);
      const search = or(
        ilike(auditLogs.action, pattern),
        ilike(auditLogs.resourceType, pattern),
        ilike(auditLogs.actorEmail, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalRow] = await this.db.db.select({ value: count() }).from(auditLogs).where(where);
    const items = await this.db.db
      .select({
        id: auditLogs.id,
        projectId: auditLogs.projectId,
        projectName: projects.name,
        actorId: auditLogs.actorId,
        actorEmail: auditLogs.actorEmail,
        action: auditLogs.action,
        resourceType: auditLogs.resourceType,
        resourceId: auditLogs.resourceId,
        detail: auditLogs.detail,
        requestId: auditLogs.requestId,
        ip: auditLogs.ip,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(projects, eq(projects.id, auditLogs.projectId))
      .where(where)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }
}

export { queryString };

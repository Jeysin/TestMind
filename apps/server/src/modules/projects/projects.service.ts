import { Inject, Injectable } from '@nestjs/common';
import { normalizeLocale, type SupportedLocale, type UserSummary, uuidv7 } from '@testmind/shared';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { notFound, validationError } from '../../common/errors';
import { normalizeGitBranch, normalizeGitRepoUrl } from '../../common/git-url';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import {
  aiCallLogs,
  apiEndpoints,
  auditLogs,
  businessFlows,
  changeEvents,
  defects,
  environments,
  generationTasks,
  modelConfigs,
  perfScenarios,
  projectMembers,
  projects,
  secrets,
  systemModels,
  testCases,
  testDataSets,
  testPlans,
  testRuns,
  testSuites,
  updateProposals,
} from '../../db/schema';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';
import { logger } from '../../logger';
import { ManagedEnvironmentService } from '../isolation/managed-environment.service';

export type ProjectSyncStatus =
  'unlinked' | 'unscanned' | 'syncing' | 'synced' | 'pending' | 'failed';

export interface ProjectSyncInfo {
  status: ProjectSyncStatus;
  repoLinked: boolean;
  latestEventAt: Date | null;
  latestEventTitle: string;
  latestEventStatus: string | null;
  pendingProposals: number;
  syncingEvents: number;
  lastScanAt: Date | null;
  lastScanError: string;
}

function emptySyncInfo(): ProjectSyncInfo {
  return {
    status: 'unlinked',
    repoLinked: false,
    latestEventAt: null,
    latestEventTitle: '',
    latestEventStatus: null,
    pendingProposals: 0,
    syncingEvents: 0,
    lastScanAt: null,
    lastScanError: '',
  };
}

@Injectable()
export class ProjectsService {
  private readonly defaultLocale = loadConfig().defaultLocale;

  constructor(
    private readonly db: DbService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    private readonly managedEnv: ManagedEnvironmentService,
  ) {}

  /** Effective content language: project setting, otherwise instance default. */
  resolveContentLocale(projectContentLocale: string | null | undefined): SupportedLocale {
    return normalizeLocale(projectContentLocale) ?? this.defaultLocale;
  }

  /** Resolves the effective content language for AI generation in a project. */
  async getEffectiveContentLocale(projectId: string): Promise<SupportedLocale> {
    const [row] = await this.db.db
      .select({ contentLocale: projects.contentLocale })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return this.resolveContentLocale(row?.contentLocale);
  }

  private withLocale<T extends { contentLocale?: string | null }>(project: T) {
    return {
      ...project,
      effectiveContentLocale: this.resolveContentLocale(project.contentLocale),
    };
  }

  /**
   * Derives a project's sync status from repository linkage and change-sync events so users can
   * see whether analysis/tests are based on the latest code at a glance.
   */
  async computeSyncForProjects(
    rows: Array<{ id: string; repoUrl?: string | null }>,
  ): Promise<Map<string, ProjectSyncInfo>> {
    const result = new Map<string, ProjectSyncInfo>();
    if (rows.length === 0) return result;
    const projectIds = rows.map((row) => row.id);

    const events = await this.db.db
      .select({
        id: changeEvents.id,
        projectId: changeEvents.projectId,
        status: changeEvents.status,
        source: changeEvents.source,
        title: changeEvents.title,
        appliedModelId: changeEvents.appliedModelId,
        createdAt: changeEvents.createdAt,
      })
      .from(changeEvents)
      .where(inArray(changeEvents.projectId, projectIds))
      .orderBy(desc(changeEvents.createdAt), desc(changeEvents.id));

    const pendingRows = await this.db.db
      .select({ projectId: updateProposals.projectId, value: count() })
      .from(updateProposals)
      .where(
        and(inArray(updateProposals.projectId, projectIds), eq(updateProposals.status, 'pending')),
      )
      .groupBy(updateProposals.projectId);
    const pendingByProject = new Map(
      pendingRows.map((row) => [row.projectId, Number(row.value ?? 0)]),
    );

    const modelRows = await this.db.db
      .select({
        projectId: systemModels.projectId,
        sourceType: systemModels.sourceType,
        createdAt: systemModels.createdAt,
      })
      .from(systemModels)
      .where(inArray(systemModels.projectId, projectIds))
      .orderBy(desc(systemModels.createdAt));
    const latestModelByProject = new Map<string, { sourceType: string }>();
    for (const model of modelRows) {
      if (!latestModelByProject.has(model.projectId)) {
        latestModelByProject.set(model.projectId, { sourceType: model.sourceType });
      }
    }

    const scanRows = await this.db.db
      .select({
        id: projects.id,
        gitSyncStatus: projects.gitSyncStatus,
        gitSyncError: projects.gitSyncError,
        gitSyncAt: projects.gitSyncAt,
      })
      .from(projects)
      .where(inArray(projects.id, projectIds));
    const scanByProject = new Map(scanRows.map((row) => [row.id, row]));

    const eventsByProject = new Map<string, typeof events>();
    for (const event of events) {
      const list = eventsByProject.get(event.projectId) ?? [];
      list.push(event);
      eventsByProject.set(event.projectId, list);
    }

    for (const row of rows) {
      const projectEvents = eventsByProject.get(row.id) ?? [];
      const latest = projectEvents[0];
      const latestModel = latestModelByProject.get(row.id);
      const scan = scanByProject.get(row.id);
      const hasGitEvidence =
        latestModel?.sourceType === 'git' || projectEvents.some((event) => event.source === 'git');
      const repoLinked = Boolean(row.repoUrl?.trim()) || hasGitEvidence;
      const syncingEvents = projectEvents.filter(
        (event) => event.status === 'received' || event.status === 'analyzing',
      ).length;
      const pendingProposals = pendingByProject.get(row.id) ?? 0;
      let status: ProjectSyncStatus;
      if (!repoLinked) {
        status = 'unlinked';
      } else if (syncingEvents > 0) {
        status = 'syncing';
      } else if (latest?.status === 'failed' || scan?.gitSyncStatus === 'failed') {
        status = 'failed';
      } else if (
        (latest && latest.status === 'analyzed' && !latest.appliedModelId) ||
        pendingProposals > 0
      ) {
        status = 'pending';
      } else if (scan?.gitSyncStatus === 'success' || hasGitEvidence) {
        status = 'synced';
      } else {
        status = 'unscanned';
      }
      result.set(row.id, {
        status,
        repoLinked,
        latestEventAt: latest?.createdAt ?? null,
        latestEventTitle: latest?.title ?? '',
        latestEventStatus: latest?.status ?? null,
        pendingProposals,
        syncingEvents,
        lastScanAt: scan?.gitSyncAt ?? null,
        lastScanError: scan?.gitSyncError ?? '',
      });
    }
    return result;
  }

  async listForUser(user: UserSummary, page: number, pageSize: number, offset: number) {
    let rows: Array<typeof projects.$inferSelect & { role?: string }>;
    let total = 0;
    if (user.role === 'admin') {
      const [totalRow] = await this.db.db.select({ value: count() }).from(projects);
      const items = await this.db.db
        .select()
        .from(projects)
        .orderBy(desc(projects.createdAt))
        .limit(pageSize)
        .offset(offset);
      rows = items.map((row) => ({ ...row, role: 'owner' as const }));
      total = Number(totalRow?.value ?? 0);
    } else {
      const membershipFilter = and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, user.id),
      );
      const [totalRow] = await this.db.db
        .select({ value: count() })
        .from(projects)
        .innerJoin(projectMembers, membershipFilter);
      const items = await this.db.db
        .select({
          id: projects.id,
          name: projects.name,
          description: projects.description,
          repoUrl: projects.repoUrl,
          repoBranch: projects.repoBranch,
          gitSyncStatus: projects.gitSyncStatus,
          gitSyncError: projects.gitSyncError,
          gitSyncAt: projects.gitSyncAt,
          modelConfigId: projects.modelConfigId,
          contentLocale: projects.contentLocale,
          createdBy: projects.createdBy,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
          role: projectMembers.role,
        })
        .from(projects)
        .innerJoin(projectMembers, membershipFilter)
        .orderBy(desc(projects.createdAt))
        .limit(pageSize)
        .offset(offset);
      rows = items;
      total = Number(totalRow?.value ?? 0);
    }
    const syncMap = await this.computeSyncForProjects(rows);
    return {
      items: rows.map((row) => {
        const sync = syncMap.get(row.id) ?? emptySyncInfo();
        return this.withLocale({ ...row, syncStatus: sync.status, sync });
      }),
      total,
    };
  }

  private async assertModelConfig(modelConfigId: string) {
    const [row] = await this.db.db
      .select({ id: modelConfigs.id })
      .from(modelConfigs)
      .where(and(eq(modelConfigs.id, modelConfigId), eq(modelConfigs.enabled, true)))
      .limit(1);
    if (!row) {
      throw validationError(undefined, '所选模型配置不存在或已停用');
    }
  }

  async create(
    user: UserSummary,
    input: {
      name: string;
      description?: string;
      repoUrl?: string;
      repoBranch?: string;
      modelConfigId?: string | null;
      contentLocale?: SupportedLocale | null;
    },
  ) {
    if (input.modelConfigId) {
      await this.assertModelConfig(input.modelConfigId);
    }
    const repoUrl = normalizeGitRepoUrl(input.repoUrl);
    const repoBranch = repoUrl ? normalizeGitBranch(input.repoBranch) : '';
    const projectId = uuidv7();
    const [project] = await this.db.db
      .insert(projects)
      .values({
        id: projectId,
        name: input.name,
        description: input.description ?? '',
        repoUrl,
        repoBranch,
        modelConfigId: input.modelConfigId ?? null,
        contentLocale: input.contentLocale ?? null,
        createdBy: user.id,
      })
      .returning();
    await this.db.db.insert(projectMembers).values({
      id: uuidv7(),
      projectId,
      userId: user.id,
      role: 'owner',
    });
    const syncMap = await this.computeSyncForProjects([project]);
    const sync = syncMap.get(projectId) ?? emptySyncInfo();
    return this.withLocale({ ...project, role: 'owner' as const, syncStatus: sync.status, sync });
  }

  async getById(projectId: string) {
    const [project] = await this.db.db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) {
      throw notFound('Project not found');
    }
    return project;
  }

  async getDetail(projectId: string) {
    return this.withLocale(await this.getById(projectId));
  }

  /**
   * Permanently deletes a project and all of its assets. Project-scoped tables cascade via
   * foreign keys; tables without FKs and external artifacts (object storage, managed runtime
   * sessions) are cleaned up explicitly.
   */
  async remove(projectId: string) {
    const project = await this.getById(projectId);
    await this.managedEnv.stopActiveSessionsForProject(projectId);
    await this.db.db.transaction(async (tx) => {
      await tx.delete(aiCallLogs).where(eq(aiCallLogs.projectId, projectId));
      await tx.delete(auditLogs).where(eq(auditLogs.projectId, projectId));
      const [deleted] = await tx
        .delete(projects)
        .where(eq(projects.id, projectId))
        .returning({ id: projects.id });
      if (!deleted) {
        throw notFound('Project not found');
      }
    });
    try {
      const removed = await this.storage.deletePrefix(`projects/${projectId}/`);
      logger.info({ projectId, removed }, 'deleted project object storage artifacts');
    } catch (error) {
      logger.warn({ err: error, projectId }, 'failed to delete project object storage artifacts');
    }
    logger.info({ projectId, name: project.name }, 'project deleted');
    return { ok: true };
  }

  private async modelConfigView(modelConfigId: string | null) {
    if (!modelConfigId) return null;
    const [row] = await this.db.db
      .select({
        id: modelConfigs.id,
        name: modelConfigs.name,
        provider: modelConfigs.provider,
        model: modelConfigs.model,
        baseUrl: modelConfigs.baseUrl,
        enabled: modelConfigs.enabled,
        isDefault: modelConfigs.isDefault,
      })
      .from(modelConfigs)
      .where(eq(modelConfigs.id, modelConfigId))
      .limit(1);
    return row ?? null;
  }

  async overview(projectId: string) {
    const project = await this.getById(projectId);
    const syncMap = await this.computeSyncForProjects([project]);
    const sync = syncMap.get(projectId) ?? emptySyncInfo();

    const [
      membersRows,
      envsRows,
      secretsRows,
      plansRows,
      casesRows,
      suitesRows,
      dataSetRows,
      perfRows,
      uiRows,
      defectRows,
      taskRows,
      runRows,
      latestModelRows,
      recentRunRows,
      defaultModelRows,
    ] = await Promise.all([
      this.db.db
        .select({ value: count() })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(environments)
        .where(eq(environments.projectId, projectId)),
      this.db.db.select({ value: count() }).from(secrets).where(eq(secrets.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(testPlans)
        .where(eq(testPlans.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(testCases)
        .where(eq(testCases.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(testSuites)
        .where(eq(testSuites.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(testDataSets)
        .where(eq(testDataSets.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(perfScenarios)
        .where(eq(perfScenarios.projectId, projectId)),
      this.db.db
        .select({ value: count() })
        .from(testCases)
        .where(
          and(
            eq(testCases.projectId, projectId),
            inArray(testCases.type, ['ui_web', 'ui_desktop']),
          ),
        ),
      this.db.db
        .select({ status: defects.status, severity: defects.severity })
        .from(defects)
        .where(eq(defects.projectId, projectId)),
      this.db.db
        .select({ status: generationTasks.status })
        .from(generationTasks)
        .where(eq(generationTasks.projectId, projectId)),
      this.db.db
        .select({ status: testRuns.status })
        .from(testRuns)
        .where(eq(testRuns.projectId, projectId)),
      this.db.db
        .select({
          id: systemModels.id,
          title: systemModels.title,
          version: systemModels.version,
          sourceType: systemModels.sourceType,
          sourceRef: systemModels.sourceRef,
          summary: systemModels.summary,
          riskProfile: systemModels.riskProfile,
          createdAt: systemModels.createdAt,
        })
        .from(systemModels)
        .where(eq(systemModels.projectId, projectId))
        .orderBy(desc(systemModels.version))
        .limit(1),
      this.db.db
        .select({
          id: testRuns.id,
          name: testRuns.name,
          type: testRuns.type,
          status: testRuns.status,
          stats: testRuns.stats,
          createdAt: testRuns.createdAt,
          finishedAt: testRuns.finishedAt,
        })
        .from(testRuns)
        .where(eq(testRuns.projectId, projectId))
        .orderBy(desc(testRuns.createdAt))
        .limit(5),
      this.db.db
        .select({
          id: modelConfigs.id,
          name: modelConfigs.name,
          provider: modelConfigs.provider,
          model: modelConfigs.model,
          baseUrl: modelConfigs.baseUrl,
          enabled: modelConfigs.enabled,
          isDefault: modelConfigs.isDefault,
        })
        .from(modelConfigs)
        .where(eq(modelConfigs.enabled, true))
        .orderBy(desc(modelConfigs.isDefault), desc(modelConfigs.createdAt))
        .limit(1),
    ]);

    const latestModel = latestModelRows[0] ?? null;
    let endpoints = 0;
    let flows = 0;
    if (latestModel) {
      const [endpointCount, flowCount] = await Promise.all([
        this.db.db
          .select({ value: count() })
          .from(apiEndpoints)
          .where(eq(apiEndpoints.modelId, latestModel.id)),
        this.db.db
          .select({ value: count() })
          .from(businessFlows)
          .where(eq(businessFlows.modelId, latestModel.id)),
      ]);
      endpoints = Number(endpointCount[0]?.value ?? 0);
      flows = Number(flowCount[0]?.value ?? 0);
    }

    const defectTotal = defectRows.length;
    const openDefects = defectRows.filter(
      (row) => row.status !== 'closed' && row.status !== 'rejected',
    ).length;
    const openHighDefects = defectRows.filter(
      (row) =>
        row.status !== 'closed' &&
        row.status !== 'rejected' &&
        ['blocker', 'critical', 'high'].includes(row.severity),
    ).length;

    const runsTotal = runRows.length;
    const runsSucceeded = runRows.filter((row) => row.status === 'succeeded').length;
    const runsFailed = runRows.filter((row) => row.status === 'failed').length;
    const runsRunning = runRows.filter((row) => ['queued', 'running'].includes(row.status)).length;

    const taskTotal = taskRows.length;
    const runningTasks = taskRows.filter((row) =>
      ['pending', 'running'].includes(row.status),
    ).length;

    const modelConfig = await this.modelConfigView(project.modelConfigId);
    const defaultModelConfig = defaultModelRows[0] ?? null;

    return {
      project: this.withLocale({ ...project, syncStatus: sync.status }),
      sync,
      counts: {
        members: Number(membersRows[0]?.value ?? 0),
        environments: Number(envsRows[0]?.value ?? 0),
        secrets: Number(secretsRows[0]?.value ?? 0),
        endpoints,
        flows,
        highRiskEndpoints: latestModel?.riskProfile?.high ?? 0,
        testPlans: Number(plansRows[0]?.value ?? 0),
        testCases: Number(casesRows[0]?.value ?? 0),
        suites: Number(suitesRows[0]?.value ?? 0),
        dataSets: Number(dataSetRows[0]?.value ?? 0),
        perfScenarios: Number(perfRows[0]?.value ?? 0),
        uiCases: Number(uiRows[0]?.value ?? 0),
        runs: runsTotal,
        runsSucceeded,
        runsFailed,
        runsRunning,
        defects: defectTotal,
        openDefects,
        openHighDefects,
        generationTasks: taskTotal,
        runningTasks,
      },
      modelConfig,
      defaultModelConfig,
      systemModel: latestModel,
      recentRuns: recentRunRows,
    };
  }

  async update(
    projectId: string,
    input: {
      name?: string;
      description?: string;
      repoUrl?: string;
      repoBranch?: string;
      modelConfigId?: string | null;
      contentLocale?: SupportedLocale | null;
    },
  ) {
    const existing = await this.getById(projectId);
    if (input.modelConfigId) {
      await this.assertModelConfig(input.modelConfigId);
    }
    const repoUrl = input.repoUrl !== undefined ? normalizeGitRepoUrl(input.repoUrl) : undefined;
    let repoBranch =
      input.repoBranch !== undefined ? normalizeGitBranch(input.repoBranch) : undefined;
    if (
      repoUrl === '' ||
      (repoUrl === undefined && repoBranch !== undefined && !existing.repoUrl)
    ) {
      repoBranch = '';
    }
    const repoChanged =
      (repoUrl !== undefined && repoUrl !== existing.repoUrl) ||
      (repoBranch !== undefined && repoBranch !== existing.repoBranch);
    const [updated] = await this.db.db
      .update(projects)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(repoUrl !== undefined ? { repoUrl } : {}),
        ...(repoBranch !== undefined ? { repoBranch } : {}),
        ...(repoChanged ? { gitSyncStatus: 'never', gitSyncError: '', gitSyncAt: null } : {}),
        ...(input.modelConfigId !== undefined ? { modelConfigId: input.modelConfigId } : {}),
        ...(input.contentLocale !== undefined ? { contentLocale: input.contentLocale } : {}),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();
    const syncMap = await this.computeSyncForProjects([updated]);
    const sync = syncMap.get(projectId) ?? emptySyncInfo();
    return this.withLocale({ ...updated, syncStatus: sync.status, sync });
  }
}

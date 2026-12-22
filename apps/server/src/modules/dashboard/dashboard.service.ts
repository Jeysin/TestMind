import { Injectable } from '@nestjs/common';
import type { UserSummary } from '@testmind/shared';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import {
  defects,
  generationTasks,
  modelConfigs,
  perfScenarios,
  projectMembers,
  projects,
  testCases,
  testDataSets,
  testPlans,
  testRuns,
  testSuites,
} from '../../db/schema';
import { type ProjectSyncStatus, ProjectsService } from '../projects/projects.service';

const OPEN_DEFECT_EXCLUDED = ['closed', 'rejected'];
const HIGH_SEVERITIES = ['blocker', 'critical', 'high'];

@Injectable()
export class DashboardService {
  constructor(
    private readonly db: DbService,
    private readonly projectsService: ProjectsService,
  ) {}

  private async accessibleProjects(user: UserSummary) {
    const columns = {
      id: projects.id,
      name: projects.name,
      description: projects.description,
      repoUrl: projects.repoUrl,
      modelConfigId: projects.modelConfigId,
      createdBy: projects.createdBy,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    };
    if (user.role === 'admin') {
      return this.db.db
        .select({ ...columns, role: sql<string>`'owner'` })
        .from(projects)
        .orderBy(desc(projects.createdAt));
    }
    return this.db.db
      .select({ ...columns, role: projectMembers.role })
      .from(projects)
      .innerJoin(
        projectMembers,
        and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, user.id)),
      )
      .orderBy(desc(projects.createdAt));
  }

  async summary(user: UserSummary) {
    const allProjects = await this.accessibleProjects(user);
    const projectIds = allProjects.map((project) => project.id);
    const syncMap = await this.projectsService.computeSyncForProjects(allProjects);

    const sync: Record<ProjectSyncStatus, number> = {
      synced: 0,
      pending: 0,
      syncing: 0,
      failed: 0,
      unlinked: 0,
      unscanned: 0,
    };
    for (const project of allProjects) {
      const status = syncMap.get(project.id)?.status ?? 'unlinked';
      sync[status] += 1;
    }

    const recentProjects = allProjects.slice(0, 6).map((project) => {
      const info = syncMap.get(project.id);
      return {
        ...project,
        syncStatus: info?.status ?? 'unlinked',
        sync: info,
      };
    });

    const [enabledModelRows, defaultModelRows] = await Promise.all([
      this.db.db
        .select({ value: count() })
        .from(modelConfigs)
        .where(eq(modelConfigs.enabled, true)),
      this.db.db
        .select({
          name: modelConfigs.name,
          provider: modelConfigs.provider,
          model: modelConfigs.model,
        })
        .from(modelConfigs)
        .where(and(eq(modelConfigs.enabled, true), eq(modelConfigs.isDefault, true)))
        .limit(1),
    ]);
    const models = {
      enabled: Number(enabledModelRows[0]?.value ?? 0),
      defaultModel: defaultModelRows[0] ?? null,
    };

    const emptyAssets = {
      testPlans: 0,
      testCases: 0,
      apiCases: 0,
      uiCases: 0,
      suites: 0,
      dataSets: 0,
      perfScenarios: 0,
    };
    const emptyRuns = {
      total: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      running: 0,
      passRate: null as number | null,
    };
    const emptyDefects = { total: 0, open: 0, openHigh: 0 };
    const emptyGeneration = { total: 0, active: 0 };

    if (projectIds.length === 0) {
      return {
        projects: { total: 0, sync },
        assets: emptyAssets,
        runs: emptyRuns,
        defects: emptyDefects,
        generation: emptyGeneration,
        models,
        recentProjects,
        recentRuns: [],
      };
    }

    const [
      caseRows,
      planRows,
      suiteRows,
      dataSetRows,
      perfRows,
      runRows,
      defectRows,
      taskRows,
      recentRunRows,
    ] = await Promise.all([
      this.db.db
        .select({ type: testCases.type, value: count() })
        .from(testCases)
        .where(inArray(testCases.projectId, projectIds))
        .groupBy(testCases.type),
      this.db.db
        .select({ value: count() })
        .from(testPlans)
        .where(inArray(testPlans.projectId, projectIds)),
      this.db.db
        .select({ value: count() })
        .from(testSuites)
        .where(inArray(testSuites.projectId, projectIds)),
      this.db.db
        .select({ value: count() })
        .from(testDataSets)
        .where(inArray(testDataSets.projectId, projectIds)),
      this.db.db
        .select({ value: count() })
        .from(perfScenarios)
        .where(inArray(perfScenarios.projectId, projectIds)),
      this.db.db
        .select({ status: testRuns.status, value: count() })
        .from(testRuns)
        .where(inArray(testRuns.projectId, projectIds))
        .groupBy(testRuns.status),
      this.db.db
        .select({
          status: defects.status,
          severity: defects.severity,
          value: count(),
        })
        .from(defects)
        .where(inArray(defects.projectId, projectIds))
        .groupBy(defects.status, defects.severity),
      this.db.db
        .select({ status: generationTasks.status, value: count() })
        .from(generationTasks)
        .where(inArray(generationTasks.projectId, projectIds))
        .groupBy(generationTasks.status),
      this.db.db
        .select({
          id: testRuns.id,
          projectId: testRuns.projectId,
          projectName: projects.name,
          name: testRuns.name,
          type: testRuns.type,
          status: testRuns.status,
          createdAt: testRuns.createdAt,
          finishedAt: testRuns.finishedAt,
        })
        .from(testRuns)
        .innerJoin(projects, eq(projects.id, testRuns.projectId))
        .where(inArray(testRuns.projectId, projectIds))
        .orderBy(desc(testRuns.createdAt), desc(testRuns.id))
        .limit(6),
    ]);

    let testCasesTotal = 0;
    let apiCases = 0;
    let uiCases = 0;
    for (const row of caseRows) {
      const value = Number(row.value ?? 0);
      testCasesTotal += value;
      if (row.type === 'ui_web' || row.type === 'ui_desktop') {
        uiCases += value;
      } else {
        apiCases += value;
      }
    }

    const runs = { ...emptyRuns };
    for (const row of runRows) {
      const value = Number(row.value ?? 0);
      runs.total += value;
      if (row.status === 'succeeded') runs.succeeded += value;
      else if (row.status === 'failed') runs.failed += value;
      else if (row.status === 'cancelled') runs.cancelled += value;
      else if (row.status === 'queued' || row.status === 'running') runs.running += value;
    }
    const finishedRuns = runs.succeeded + runs.failed;
    runs.passRate = finishedRuns > 0 ? runs.succeeded / finishedRuns : null;

    const defectSummary = { ...emptyDefects };
    for (const row of defectRows) {
      const value = Number(row.value ?? 0);
      defectSummary.total += value;
      if (!OPEN_DEFECT_EXCLUDED.includes(row.status)) {
        defectSummary.open += value;
        if (HIGH_SEVERITIES.includes(row.severity)) defectSummary.openHigh += value;
      }
    }

    const generation = { ...emptyGeneration };
    for (const row of taskRows) {
      const value = Number(row.value ?? 0);
      generation.total += value;
      if (row.status === 'pending' || row.status === 'running') generation.active += value;
    }

    return {
      projects: { total: projectIds.length, sync },
      assets: {
        testPlans: Number(planRows[0]?.value ?? 0),
        testCases: testCasesTotal,
        apiCases,
        uiCases,
        suites: Number(suiteRows[0]?.value ?? 0),
        dataSets: Number(dataSetRows[0]?.value ?? 0),
        perfScenarios: Number(perfRows[0]?.value ?? 0),
      },
      runs,
      defects: defectSummary,
      generation,
      models,
      recentProjects,
      recentRuns: recentRunRows,
    };
  }
}

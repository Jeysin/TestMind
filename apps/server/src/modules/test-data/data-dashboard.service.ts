import { Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import {
  dataCleanupJobs,
  dataFixtures,
  dataResources,
  environments,
  fixtureRuns,
  seedRuns,
  testCases,
  testDataSets,
  testPlans,
  testResults,
  testRuns,
  testSuites,
} from '../../db/schema';

@Injectable()
export class DataDashboardService {
  constructor(private readonly db: DbService) {}

  private countBy<T extends string>(items: T[]): Record<string, number> {
    const result: Record<string, number> = {};
    for (const item of items) result[item] = (result[item] ?? 0) + 1;
    return result;
  }

  async getDashboard(projectId: string) {
    const [
      results,
      runs,
      fixtures,
      resources,
      envs,
      fRuns,
      cleanupJobs,
      seeds,
      cases,
      suites,
      plans,
      datasets,
    ] = await Promise.all([
      this.db.db
        .select({
          status: testResults.status,
          blockedReason: testResults.blockedReason,
          executedAt: testResults.executedAt,
        })
        .from(testResults)
        .where(eq(testResults.projectId, projectId))
        .orderBy(desc(testResults.executedAt))
        .limit(1000),
      this.db.db
        .select({
          id: testRuns.id,
          status: testRuns.status,
          stats: testRuns.stats,
          createdAt: testRuns.createdAt,
        })
        .from(testRuns)
        .where(eq(testRuns.projectId, projectId))
        .orderBy(desc(testRuns.createdAt))
        .limit(100),
      this.db.db
        .select({
          id: dataFixtures.id,
          name: dataFixtures.name,
          status: dataFixtures.status,
          source: dataFixtures.source,
        })
        .from(dataFixtures)
        .where(eq(dataFixtures.projectId, projectId)),
      this.db.db
        .select({
          id: dataResources.id,
          name: dataResources.name,
          environmentId: dataResources.environmentId,
          type: dataResources.type,
          enabled: dataResources.enabled,
          lastStatus: dataResources.lastStatus,
          lastError: dataResources.lastError,
          lastCheckedAt: dataResources.lastCheckedAt,
        })
        .from(dataResources)
        .where(eq(dataResources.projectId, projectId)),
      this.db.db
        .select({ id: environments.id, name: environments.name })
        .from(environments)
        .where(eq(environments.projectId, projectId)),
      this.db.db
        .select({
          status: fixtureRuns.status,
          phase: fixtureRuns.phase,
          durationMs: fixtureRuns.durationMs,
          executedAt: fixtureRuns.executedAt,
        })
        .from(fixtureRuns)
        .where(eq(fixtureRuns.projectId, projectId))
        .orderBy(desc(fixtureRuns.executedAt))
        .limit(1000),
      this.db.db
        .select({
          status: dataCleanupJobs.status,
          attempts: dataCleanupJobs.attempts,
          lastError: dataCleanupJobs.lastError,
        })
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.projectId, projectId)),
      this.db.db
        .select({ status: seedRuns.status, affectedRows: seedRuns.affectedRows })
        .from(seedRuns)
        .where(eq(seedRuns.projectId, projectId))
        .limit(1000),
      this.db.db
        .select({ id: testCases.id, fixtureIds: testCases.fixtureIds })
        .from(testCases)
        .where(eq(testCases.projectId, projectId)),
      this.db.db
        .select({ id: testSuites.id, fixtureIds: testSuites.fixtureIds })
        .from(testSuites)
        .where(eq(testSuites.projectId, projectId)),
      this.db.db
        .select({ id: testPlans.id, fixtureIds: testPlans.fixtureIds })
        .from(testPlans)
        .where(eq(testPlans.projectId, projectId)),
      this.db.db
        .select({ id: testDataSets.id })
        .from(testDataSets)
        .where(eq(testDataSets.projectId, projectId)),
    ]);
    const resultCounts = this.countBy(results.map((item) => item.status));
    const blockedReasonCounts: Record<string, number> = {};
    for (const item of results) {
      if (item.status !== 'blocked') continue;
      const code =
        item.blockedReason && typeof item.blockedReason === 'object'
          ? String((item.blockedReason as Record<string, unknown>).code ?? 'unknown')
          : 'unknown';
      blockedReasonCounts[code] = (blockedReasonCounts[code] ?? 0) + 1;
    }
    const envNameById = new Map(envs.map((env) => [env.id, env.name]));
    const fixtureRefCount = new Map<string, number>();
    for (const collection of [cases, suites, plans]) {
      for (const row of collection) {
        for (const id of row.fixtureIds ?? []) {
          fixtureRefCount.set(id, (fixtureRefCount.get(id) ?? 0) + 1);
        }
      }
    }
    const fixtureStatusCounts = this.countBy(fixtures.map((item) => item.status));
    const fixtureRunCounts = this.countBy(fRuns.map((item) => `${item.phase}:${item.status}`));
    const cleanupCounts = this.countBy(cleanupJobs.map((item) => item.status));
    const seedStatusCounts = this.countBy(seeds.map((item) => item.status));
    const alerts = [
      ...resources
        .filter((item) => item.lastStatus === 'error' || item.lastStatus === 'empty')
        .map((item) => ({
          type: 'resource',
          severity: item.lastStatus === 'error' ? 'high' : 'medium',
          id: item.id,
          name: item.name,
          environmentId: item.environmentId,
          environmentName: envNameById.get(item.environmentId) ?? '',
          message:
            item.lastStatus === 'error'
              ? `数据资源最近解析失败：${item.lastError || '未知错误'}`
              : '数据资源最近查询结果为空',
          at: item.lastCheckedAt,
        })),
      ...cleanupJobs
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.status === 'failed')
        .map(({ item, index }) => ({
          type: 'cleanup',
          severity: 'medium',
          id: `cleanup-${index}`,
          name: '数据清理任务失败',
          message: item.lastError || '清理任务重试次数已用完，需要人工处理',
          at: null,
        })),
    ];
    const totalResults = results.length;
    const blocked = resultCounts.blocked ?? 0;
    return {
      generatedAt: new Date().toISOString(),
      readiness: {
        recentResults: totalResults,
        readyPassed: resultCounts.passed ?? 0,
        failed: (resultCounts.failed ?? 0) + (resultCounts.error ?? 0),
        blocked,
        blockedRate: totalResults > 0 ? Number((blocked / totalResults).toFixed(4)) : 0,
        blockedReasonDistribution: blockedReasonCounts,
      },
      recentRuns: runs.map((run) => ({
        id: run.id,
        status: run.status,
        blocked: Number((run.stats as Record<string, unknown> | null)?.blocked ?? 0),
        completed: Number((run.stats as Record<string, unknown> | null)?.completed ?? 0),
        createdAt: run.createdAt,
      })),
      fixtureRuns: {
        total: fRuns.length,
        byPhaseAndStatus: fixtureRunCounts,
        teardownFailed: fRuns.filter(
          (item) => item.phase === 'teardown' && item.status !== 'passed',
        ).length,
        avgDurationMs:
          fRuns.length > 0
            ? Math.round(
                fRuns.reduce((sum, item) => sum + (item.durationMs ?? 0), 0) / fRuns.length,
              )
            : 0,
      },
      fixtureStatus: fixtureStatusCounts,
      fixtureReferences: fixtures
        .map((fixture) => ({
          id: fixture.id,
          name: fixture.name,
          source: fixture.source,
          status: fixture.status,
          references: fixtureRefCount.get(fixture.id) ?? 0,
        }))
        .sort((a, b) => b.references - a.references)
        .slice(0, 10),
      resources: {
        total: resources.length,
        enabled: resources.filter((item) => item.enabled).length,
        unhealthy: resources.filter(
          (item) => item.lastStatus === 'error' || item.lastStatus === 'empty',
        ).length,
        byEnvironment: resources.reduce<Record<string, number>>((acc, item) => {
          const name = envNameById.get(item.environmentId) ?? item.environmentId;
          acc[name] = (acc[name] ?? 0) + 1;
          return acc;
        }, {}),
      },
      cleanup: {
        byStatus: cleanupCounts,
        failed: cleanupCounts.failed ?? 0,
      },
      seeds: {
        byStatus: seedStatusCounts,
        totalAffectedRows: seeds.reduce((sum, item) => sum + (item.affectedRows ?? 0), 0),
      },
      assets: {
        datasets: datasets.length,
        fixtures: fixtures.length,
        resources: resources.length,
      },
      alerts,
    };
  }
}

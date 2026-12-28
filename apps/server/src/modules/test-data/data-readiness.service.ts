import { Injectable } from '@nestjs/common';
import {
  type CaseReadinessInput,
  evaluateCaseReadiness,
  normalizeCaseVariables,
  normalizeDataPolicy,
  normalizeDataRequirements,
  normalizeIsolationFields,
  type ReadinessSourceSnapshot,
  type RequirementEvaluation,
} from '@testmind/core';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import {
  dataFixtures,
  dataResources,
  dependencyDoubles,
  environments,
  secrets,
  testCases,
  testDataSets,
  testPlanCases,
  testPlans,
  testSuites,
} from '../../db/schema';

type CaseRow = typeof testCases.$inferSelect;
type EnvironmentRow = typeof environments.$inferSelect;
type DataSetRow = typeof testDataSets.$inferSelect;
type FixtureRow = typeof dataFixtures.$inferSelect;

export interface PreflightInput {
  caseIds?: string[];
  suiteId?: string;
  planId?: string;
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
}

export interface RequirementSuggestion {
  action:
    | 'bind_env'
    | 'bind_dataset'
    | 'bind_resource'
    | 'attach_fixture'
    | 'generate_fixture'
    | 'select_dataset'
    | 'edit_case';
  label: string;
  key?: string;
  resourceName?: string;
  fixtureId?: string;
  fixtureName?: string;
  datasetId?: string;
  datasetName?: string;
}

export interface RequirementPreflightView extends RequirementEvaluation {
  description: string;
  suggestions: RequirementSuggestion[];
}

export interface CasePreflightView {
  caseId: string;
  name: string;
  type: string;
  scenario: string;
  readiness: 'ready' | 'needs_binding' | 'blocked';
  requirements: RequirementPreflightView[];
  warnings: string[];
  fixtureIds: string[];
}

export interface PreflightResult {
  summary: {
    total: number;
    ready: number;
    needsBinding: number;
    blocked: number;
    canProceed: boolean;
  };
  environmentId: string | null;
  environmentPolicy: 'allow' | 'read_only';
  dataSetId: string | null;
  fixtureIds: string[];
  cases: CasePreflightView[];
  blockers: Array<{ caseId: string; variable: string; code?: string; message?: string }>;
}

@Injectable()
export class DataReadinessService {
  constructor(private readonly db: DbService) {}

  private async getEnvironment(projectId: string, environmentId?: string): Promise<EnvironmentRow> {
    const conditions = [eq(environments.projectId, projectId)];
    if (environmentId) conditions.push(eq(environments.id, environmentId));
    const [environment] = await this.db.db
      .select()
      .from(environments)
      .where(and(...conditions))
      .orderBy(asc(environments.createdAt))
      .limit(1);
    if (!environment) {
      if (environmentId) throw notFound('Environment not found');
      throw validationError(undefined, '尚未配置环境，请先创建环境');
    }
    return environment;
  }

  private async loadCases(
    projectId: string,
    input: PreflightInput,
    suite?: typeof testSuites.$inferSelect | null,
    plan?: typeof testPlans.$inferSelect | null,
  ): Promise<CaseRow[]> {
    let orderedIds: string[] = [];
    if (plan) {
      const linked = await this.db.db
        .select({ id: testCases.id })
        .from(testPlanCases)
        .innerJoin(testCases, eq(testPlanCases.caseId, testCases.id))
        .where(
          and(
            eq(testPlanCases.planId, plan.id),
            eq(testCases.projectId, projectId),
            eq(testCases.status, 'approved'),
          ),
        )
        .orderBy(asc(testCases.createdAt), asc(testCases.id));
      orderedIds = linked.map((row) => row.id);
    } else {
      const requested =
        input.caseIds && input.caseIds.length > 0 ? input.caseIds : (suite?.caseIds ?? []);
      orderedIds = [...new Set(requested)];
    }
    if (orderedIds.length === 0) return [];
    const rows = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, orderedIds)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return orderedIds
      .map((id) => byId.get(id))
      .filter((row): row is CaseRow => Boolean(row) && row?.status !== 'archived');
  }

  private datasetFieldInfo(dataset: DataSetRow | null | undefined): {
    hasDataset: boolean;
    datasetFields: string[];
    datasetPartialFields: string[];
  } {
    if (!dataset || !Array.isArray(dataset.rows) || dataset.rows.length === 0) {
      return { hasDataset: false, datasetFields: [], datasetPartialFields: [] };
    }
    const rowKeySets = dataset.rows.map(
      (row) =>
        new Set(
          Object.entries(row ?? {})
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key]) => key),
        ),
    );
    const union = new Set<string>();
    for (const keys of rowKeySets) for (const key of keys) union.add(key);
    const intersection = new Set<string>();
    for (const key of union) {
      if (rowKeySets.every((keys) => keys.has(key))) intersection.add(key);
    }
    return {
      hasDataset: true,
      datasetFields: [...intersection],
      datasetPartialFields: [...union].filter((key) => !intersection.has(key)),
    };
  }

  async preflight(projectId: string, input: PreflightInput): Promise<PreflightResult> {
    const [suite, plan, environment] = await Promise.all([
      input.suiteId ? this.loadSuite(projectId, input.suiteId) : Promise.resolve(null),
      input.planId ? this.loadPlan(projectId, input.planId) : Promise.resolve(null),
      this.getEnvironment(projectId, input.environmentId),
    ]);
    if (input.suiteId && !suite) throw notFound('Test suite not found');
    if (input.planId && !plan) throw notFound('Test plan not found');

    const cases = await this.loadCases(projectId, input, suite, plan);
    if (cases.length === 0) {
      throw validationError(undefined, '没有可预检的用例');
    }

    const dataSetId = input.dataSetId ?? plan?.defaultDataSetId ?? suite?.defaultDataSetId ?? null;
    let dataset: DataSetRow | null = null;
    if (dataSetId) {
      const [row] = await this.db.db
        .select()
        .from(testDataSets)
        .where(and(eq(testDataSets.id, dataSetId), eq(testDataSets.projectId, projectId)))
        .limit(1);
      if (!row) throw notFound('Test data set not found');
      dataset = row;
    }

    let runFixtureIds: string[];
    if (input.fixtureIds !== undefined) {
      runFixtureIds = [...new Set(input.fixtureIds)];
    } else if (plan && (plan.fixtureIds ?? []).length > 0) {
      runFixtureIds = [...new Set(plan.fixtureIds ?? [])];
    } else {
      runFixtureIds = [...new Set(suite?.fixtureIds ?? [])];
    }

    const [fixtureRows, resourceRows, datasetList, secretRows, doubleRows] = await Promise.all([
      this.db.db.select().from(dataFixtures).where(eq(dataFixtures.projectId, projectId)),
      this.db.db
        .select()
        .from(dataResources)
        .where(
          and(
            eq(dataResources.projectId, projectId),
            eq(dataResources.environmentId, environment.id),
          ),
        ),
      this.db.db
        .select({ id: testDataSets.id, name: testDataSets.name, rows: testDataSets.rows })
        .from(testDataSets)
        .where(eq(testDataSets.projectId, projectId)),
      this.db.db
        .select({ key: secrets.key })
        .from(secrets)
        .where(
          and(
            eq(secrets.projectId, projectId),
            or(isNull(secrets.environmentId), eq(secrets.environmentId, environment.id)),
          ),
        ),
      this.db.db
        .select({
          id: dependencyDoubles.id,
          slug: dependencyDoubles.slug,
          status: dependencyDoubles.status,
        })
        .from(dependencyDoubles)
        .where(eq(dependencyDoubles.projectId, projectId)),
    ]);
    const linkedDoubleIds = new Set(
      normalizeIsolationFields(environment as Parameters<typeof normalizeIsolationFields>[0])
        .doubles,
    );
    const doubles: Record<string, { status: string }> = {};
    for (const row of doubleRows) {
      if (linkedDoubleIds.size > 0 && !linkedDoubleIds.has(row.id)) continue;
      doubles[row.id] = { status: row.status };
      doubles[row.slug] = { status: row.status };
    }
    const fixtureById = new Map<string, FixtureRow>(fixtureRows.map((row) => [row.id, row]));
    const policy = normalizeDataPolicy(environment.dataPolicy);
    const envKeys = [
      ...new Set([
        ...Object.keys(environment.variables ?? {}),
        ...secretRows.map((row) => row.key),
      ]),
    ];
    const fields = this.datasetFieldInfo(dataset);
    const resources: Record<string, { enabled: boolean; lastStatus?: string }> = {};
    for (const resource of resourceRows) {
      resources[resource.name] = {
        enabled: resource.enabled,
        ...(resource.lastStatus ? { lastStatus: resource.lastStatus } : {}),
      };
    }

    const runFixtureMap: Record<string, { status: string; provides: string[] }> = {};
    const priorRuntimeVars = new Set<string>();
    for (const fixtureId of runFixtureIds) {
      const row = fixtureById.get(fixtureId);
      if (!row) continue;
      runFixtureMap[fixtureId] = { status: row.status, provides: row.provides ?? [] };
      if (row.status === 'approved') {
        for (const provide of row.provides ?? []) priorRuntimeVars.add(provide);
      }
    }

    const caseViews: CasePreflightView[] = [];
    const blockers: PreflightResult['blockers'] = [];
    for (const row of cases) {
      const caseFixtureIds = [...new Set(row.fixtureIds ?? [])];
      const effectiveFixtureIds = [...runFixtureIds, ...caseFixtureIds];
      const caseFixtureMap: Record<string, { status: string; provides: string[] }> = {
        ...runFixtureMap,
      };
      for (const fixtureId of caseFixtureIds) {
        const fixture = fixtureById.get(fixtureId);
        if (fixture) {
          caseFixtureMap[fixtureId] = { status: fixture.status, provides: fixture.provides ?? [] };
        }
      }
      const sources: ReadinessSourceSnapshot = {
        policy: policy.provisioningMode,
        envKeys,
        hasDataset: fields.hasDataset,
        datasetFields: fields.datasetFields,
        datasetPartialFields: fields.datasetPartialFields,
        resources,
        fixtures: caseFixtureMap,
        doubles,
      };
      const caseInput: CaseReadinessInput = {
        id: row.id,
        name: row.name,
        type: row.type,
        scenario: row.scenario,
        method: row.method,
        path: row.path,
        request: row.request ?? {},
        variables: normalizeCaseVariables(row.variables),
        dataRequirements: normalizeDataRequirements(row.dataRequirements),
        extractions: (row.extractions ?? []) as Array<{ name?: string }>,
        fixtureIds: caseFixtureIds,
      };
      const evaluated = evaluateCaseReadiness(caseInput, sources, [...priorRuntimeVars]);
      const requirements: RequirementPreflightView[] = evaluated.requirements.map(
        (requirement) => ({
          ...requirement,
          description: requirement.description ?? '',
          suggestions: this.buildSuggestions(
            requirement,
            {
              envKeys,
              resources,
              dataset,
              datasetList,
              datasetFields: fields.datasetFields,
              fixtures: fixtureById,
              effectiveFixtureIds,
              policy: policy.provisioningMode,
              caseType: row.type,
            },
            caseFixtureIds,
          ),
        }),
      );
      let readiness = evaluated.readiness;
      const warnings = [...evaluated.warnings];
      if (
        policy.provisioningMode === 'read_only' &&
        (effectiveFixtureIds.length > 0 ||
          requirements.some((item) => item.provider?.type === 'fixture'))
      ) {
        readiness = 'blocked';
        if (!requirements.some((item) => item.code === 'read_only_environment')) {
          requirements.push({
            variable: 'fixture',
            description: '前置造数夹具',
            required: true,
            status: 'source_missing',
            code: 'read_only_environment',
            message: '只读环境禁止执行前置造数夹具',
            suggestions: [{ action: 'edit_case', label: '移除夹具或切换到允许造数的环境' }],
          });
        }
        warnings.push('当前环境为只读模式，前置造数夹具无法执行');
      }
      const caseBlockers = requirements
        .filter(
          (item) =>
            item.required &&
            (item.status === 'unbound' ||
              item.status === 'source_missing' ||
              item.status === 'source_error'),
        )
        .map((item) => ({
          caseId: row.id,
          variable: item.variable,
          ...(item.code ? { code: item.code } : {}),
          ...(item.message ? { message: item.message } : {}),
        }));
      blockers.push(...caseBlockers);
      caseViews.push({
        caseId: row.id,
        name: row.name,
        type: row.type,
        scenario: row.scenario,
        readiness,
        requirements,
        warnings,
        fixtureIds: caseFixtureIds,
      });
      for (const provide of evaluated.provides) priorRuntimeVars.add(provide);
    }

    const ready = caseViews.filter((item) => item.readiness === 'ready').length;
    const needsBinding = caseViews.filter((item) => item.readiness === 'needs_binding').length;
    const blocked = caseViews.filter((item) => item.readiness === 'blocked').length;
    return {
      summary: {
        total: caseViews.length,
        ready,
        needsBinding,
        blocked,
        canProceed: caseViews.length > 0,
      },
      environmentId: environment.id,
      environmentPolicy: policy.provisioningMode,
      dataSetId,
      fixtureIds: runFixtureIds,
      cases: caseViews,
      blockers,
    };
  }

  private buildSuggestions(
    requirement: RequirementEvaluation,
    ctx: {
      envKeys: string[];
      resources: Record<string, { enabled: boolean; lastStatus?: string }>;
      dataset: DataSetRow | null;
      datasetList: Array<{ id: string; name: string; rows: Array<Record<string, unknown>> }>;
      datasetFields: string[];
      fixtures: Map<string, FixtureRow>;
      effectiveFixtureIds: string[];
      policy: 'allow' | 'read_only';
      caseType: string;
    },
    caseFixtureIds: string[],
  ): RequirementSuggestion[] {
    if (requirement.status === 'resolved_static' || requirement.status === 'resolvable_runtime') {
      return [];
    }
    const suggestions: RequirementSuggestion[] = [];
    const variable = requirement.variable;
    if (ctx.envKeys.includes(variable)) {
      suggestions.push({
        action: 'bind_env',
        label: `绑定环境变量 ${variable}`,
        key: variable,
      });
    }
    if (ctx.resources[variable]?.enabled) {
      suggestions.push({
        action: 'bind_resource',
        label: `绑定数据资源 ${variable}`,
        resourceName: variable,
      });
    }
    if (ctx.dataset && ctx.datasetFields.includes(variable)) {
      suggestions.push({
        action: 'bind_dataset',
        label: `绑定数据集字段 ${variable}`,
        key: variable,
        datasetId: ctx.dataset.id,
        datasetName: ctx.dataset.name,
      });
    } else if (!ctx.dataset) {
      const matched = ctx.datasetList.find((item) =>
        (item.rows ?? []).some(
          (row) =>
            row &&
            typeof row === 'object' &&
            Object.hasOwn(row, variable) &&
            row[variable] !== null &&
            row[variable] !== undefined,
        ),
      );
      if (matched) {
        suggestions.push({
          action: 'select_dataset',
          label: `选择数据集 ${matched.name}`,
          datasetId: matched.id,
          datasetName: matched.name,
        });
      }
    }
    const fixtureMatches = [...ctx.fixtures.values()].find(
      (fixture) =>
        fixture.status === 'approved' &&
        (fixture.provides ?? []).includes(variable) &&
        !ctx.effectiveFixtureIds.includes(fixture.id),
    );
    if (fixtureMatches) {
      suggestions.push({
        action: 'attach_fixture',
        label: `绑定数据夹具 ${fixtureMatches.name}`,
        fixtureId: fixtureMatches.id,
        fixtureName: fixtureMatches.name,
      });
    }
    if (ctx.policy === 'allow' && ctx.caseType === 'api') {
      suggestions.push({
        action: 'generate_fixture',
        label: 'AI 生成前置造数步骤',
      });
    }
    if (caseFixtureIds.length === 0 && requirement.provider?.type === 'fixture') {
      suggestions.push({
        action: 'edit_case',
        label: '检查用例夹具绑定',
      });
    }
    if (suggestions.length === 0) {
      suggestions.push({
        action: 'edit_case',
        label: '在用例测试数据面板配置数据来源',
      });
    }
    return suggestions;
  }

  private async loadSuite(projectId: string, suiteId: string) {
    const [suite] = await this.db.db
      .select()
      .from(testSuites)
      .where(and(eq(testSuites.id, suiteId), eq(testSuites.projectId, projectId)))
      .limit(1);
    return suite ?? null;
  }

  private async loadPlan(projectId: string, planId: string) {
    const [plan] = await this.db.db
      .select()
      .from(testPlans)
      .where(and(eq(testPlans.id, planId), eq(testPlans.projectId, projectId)))
      .limit(1);
    return plan ?? null;
  }

  async getCaseReadiness(
    projectId: string,
    caseId: string,
    environmentId?: string,
    dataSetId?: string,
  ) {
    const [caseRow] = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.id, caseId), eq(testCases.projectId, projectId)))
      .limit(1);
    if (!caseRow) throw notFound('Test case not found');
    const result = await this.preflight(projectId, {
      caseIds: [caseId],
      ...(environmentId ? { environmentId } : {}),
      ...(dataSetId ? { dataSetId } : {}),
    });
    const view = result.cases[0];
    return {
      caseId,
      name: caseRow.name,
      readiness: view?.readiness ?? 'blocked',
      requirements: view?.requirements ?? [],
      warnings: view?.warnings ?? [],
      environmentId: result.environmentId,
      environmentPolicy: result.environmentPolicy,
      dataSetId: result.dataSetId,
    };
  }
}

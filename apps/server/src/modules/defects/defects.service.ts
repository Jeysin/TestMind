import { Injectable } from '@nestjs/common';
import { ERROR_CODES, uuidv7 } from '@testmind/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AppError, conflict, notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import {
  defectActivities,
  defectLinks,
  defects,
  environments,
  projectMembers,
  testCases,
  testResults,
  testRuns,
  users,
} from '../../db/schema';
import { RunsService } from '../runs/runs.service';
import {
  allowedTransitions,
  canTransition,
  computeRegressionHint,
  DEFECT_PRIORITIES,
  DEFECT_SEVERITIES,
  DEFECT_STATUSES,
  type DefectPriority,
  type DefectSeverity,
  type DefectStatus,
  evaluateRegressionOutcome,
  isDefectOpen,
  isDefectPriority,
  isDefectSeverity,
  isDefectStatus,
  type RegressionOutcome,
} from './defect-state';

type DefectRow = typeof defects.$inferSelect;
type DefectLinkRow = typeof defectLinks.$inferSelect;

const TARGET_TYPE_LABELS: Record<string, string> = {
  case: '用例',
  run: '运行',
  result: '结果',
  artifact: '证据',
};

export interface DefectCreateInput {
  title: string;
  description?: string;
  severity?: DefectSeverity;
  priority?: DefectPriority;
  assigneeId?: string | null;
  environmentId?: string | null;
  foundVersion?: string;
  fixedVersion?: string;
  caseId?: string | null;
  runId?: string | null;
  resultId?: string | null;
  tags?: string[];
}

export interface DefectFromResultInput {
  resultId: string;
  title?: string;
  description?: string;
  severity?: DefectSeverity;
  priority?: DefectPriority;
  assigneeId?: string | null;
  environmentId?: string | null;
  foundVersion?: string;
  fixedVersion?: string;
  tags?: string[];
}

export interface DefectUpdateInput {
  title?: string;
  description?: string;
  severity?: DefectSeverity;
  priority?: DefectPriority;
  assigneeId?: string | null;
  environmentId?: string | null;
  foundVersion?: string;
  fixedVersion?: string;
  tags?: string[];
}

export interface DefectFilters {
  status?: string;
  severity?: string;
  priority?: string;
  assigneeId?: string;
  environmentId?: string;
  q?: string;
  caseId?: string;
  runId?: string;
}

interface InsertLinkInput {
  targetType: 'case' | 'run' | 'result' | 'artifact';
  targetId: string;
  label?: string;
  metadata?: Record<string, unknown>;
}

interface InsertDefectParams {
  title: string;
  description: string;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId: string | null;
  environmentId: string | null;
  foundVersion: string;
  fixedVersion: string;
  caseId: string | null;
  caseVersion: number | null;
  runId: string | null;
  resultId: string | null;
  evidence: Record<string, unknown>;
  tags: string[];
  links: InsertLinkInput[];
  source: 'manual' | 'result';
  creationComment?: string;
}

function summarizeRun(run: typeof testRuns.$inferSelect) {
  return {
    id: run.id,
    name: run.name,
    status: run.status,
    trigger: run.trigger,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    stats: run.stats,
  };
}

@Injectable()
export class DefectsService {
  constructor(
    private readonly db: DbService,
    private readonly runs: RunsService,
  ) {}

  // ---------- Lookup / validation helpers ----------

  private async getDefectRow(projectId: string, defectId: string): Promise<DefectRow> {
    const [row] = await this.db.db
      .select()
      .from(defects)
      .where(and(eq(defects.id, defectId), eq(defects.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Defect not found');
    }
    return row;
  }

  private async assertAssignee(projectId: string, userId: string | null | undefined) {
    if (!userId) return;
    const [user] = await this.db.db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) {
      throw validationError(undefined, 'Assignee user not found');
    }
    if (user.role !== 'admin') {
      const [member] = await this.db.db
        .select({ id: projectMembers.id })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
        .limit(1);
      if (!member) {
        throw validationError(undefined, 'Assignee must be a member of this project');
      }
    }
  }

  private async assertEnvironment(projectId: string, environmentId: string | null | undefined) {
    if (!environmentId) return;
    const [env] = await this.db.db
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!env) {
      throw validationError(undefined, 'Environment not found in this project');
    }
  }

  private async assertCaseRow(projectId: string, caseId: string) {
    const [row] = await this.db.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.id, caseId), eq(testCases.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test case not found');
    }
    return row;
  }

  private async assertRunRow(projectId: string, runId: string) {
    const [row] = await this.db.db
      .select()
      .from(testRuns)
      .where(and(eq(testRuns.id, runId), eq(testRuns.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test run not found');
    }
    return row;
  }

  private async assertResultRow(projectId: string, resultId: string) {
    const [row] = await this.db.db
      .select()
      .from(testResults)
      .where(and(eq(testResults.id, resultId), eq(testResults.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Test result not found');
    }
    return row;
  }

  private assertResultNotBlocked(result: { status: string }) {
    if (result.status === 'blocked') {
      throw new AppError(
        ERROR_CODES.DEFECT_FROM_BLOCKED_RESULT,
        '测试数据未就绪（blocked）不是产品缺陷，请先处理阻塞原因后再创建缺陷',
        400,
      );
    }
  }

  private async buildEvidenceFromResult(projectId: string, resultId: string) {
    const result = await this.assertResultRow(projectId, resultId);
    const [run] = await this.db.db
      .select()
      .from(testRuns)
      .where(eq(testRuns.id, result.runId))
      .limit(1);
    let caseRow: typeof testCases.$inferSelect | null = null;
    if (result.caseId) {
      const [found] = await this.db.db
        .select()
        .from(testCases)
        .where(and(eq(testCases.id, result.caseId), eq(testCases.projectId, projectId)))
        .limit(1);
      caseRow = found ?? null;
    }
    const assertions = (result.assertionResults ?? []) as Array<Record<string, unknown>>;
    const failedAssertions = assertions.filter((item) => item.passed === false);
    const evidence: Record<string, unknown> = {
      resultId: result.id,
      runId: result.runId,
      runName: run?.name ?? null,
      runStatus: run?.status ?? null,
      caseId: result.caseId,
      caseVersion: result.caseVersion,
      caseName: caseRow?.name ?? null,
      method: caseRow?.method ?? null,
      path: caseRow?.path ?? null,
      scenario: caseRow?.scenario ?? null,
      iteration: result.iteration,
      status: result.status,
      durationMs: result.durationMs,
      error: result.error,
      request: result.requestSnapshot,
      response: result.responseSnapshot,
      assertions,
      failedAssertions,
      artifacts: result.artifacts,
      executedAt: result.executedAt,
    };
    return { result, run: run ?? null, caseRow, assertions, failedAssertions, evidence };
  }

  private buildResultLinks(
    caseId: string | null,
    runId: string | null,
    resultId: string | null,
    artifacts: Record<string, unknown>,
    caseVersion: number | null,
  ): InsertLinkInput[] {
    const links: InsertLinkInput[] = [];
    if (caseId) {
      links.push({
        targetType: 'case',
        targetId: caseId,
        metadata: { caseVersion },
      });
    }
    if (runId) {
      links.push({ targetType: 'run', targetId: runId });
    }
    if (resultId) {
      links.push({ targetType: 'result', targetId: resultId });
    }
    const snapshotKey =
      artifacts && typeof artifacts.snapshotKey === 'string' ? artifacts.snapshotKey : null;
    if (snapshotKey) {
      links.push({
        targetType: 'artifact',
        targetId: snapshotKey,
        label: '运行快照',
        metadata: { contentType: 'application/json' },
      });
    }
    return links;
  }

  private async insertDefect(
    projectId: string,
    actorId: string,
    params: InsertDefectParams,
  ): Promise<DefectRow> {
    return this.db.db.transaction(async (tx) => {
      const [maxRow] = await tx
        .select({ value: sql<number>`coalesce(max(${defects.number}), 0)` })
        .from(defects)
        .where(eq(defects.projectId, projectId));
      const number = Number(maxRow?.value ?? 0) + 1;
      const defectId = uuidv7();
      const [created] = await tx
        .insert(defects)
        .values({
          id: defectId,
          projectId,
          number,
          code: `BUG-${number}`,
          title: params.title,
          description: params.description,
          status: 'new',
          severity: params.severity,
          priority: params.priority,
          assigneeId: params.assigneeId,
          reporterId: actorId,
          environmentId: params.environmentId,
          foundVersion: params.foundVersion,
          fixedVersion: params.fixedVersion,
          caseId: params.caseId,
          caseVersion: params.caseVersion,
          runId: params.runId,
          resultId: params.resultId,
          evidence: params.evidence,
          tags: params.tags,
        })
        .returning();
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: 'created',
        actorId,
        content: params.creationComment ?? '创建缺陷',
        metadata: {
          source: params.source,
          ...(params.resultId ? { resultId: params.resultId } : {}),
          ...(params.runId ? { runId: params.runId } : {}),
          ...(params.caseId
            ? { caseId: params.caseId, caseVersion: params.caseVersion ?? null }
            : {}),
        },
      });
      const uniqueLinks = new Map<string, InsertLinkInput>();
      for (const link of params.links) {
        const key = `${link.targetType}:${link.targetId}`;
        if (!uniqueLinks.has(key)) uniqueLinks.set(key, link);
      }
      if (uniqueLinks.size > 0) {
        await tx
          .insert(defectLinks)
          .values(
            [...uniqueLinks.values()].map((link) => ({
              id: uuidv7(),
              defectId,
              projectId,
              targetType: link.targetType,
              targetId: link.targetId,
              label: link.label ?? '',
              metadata: link.metadata ?? {},
              createdBy: actorId,
            })),
          )
          .onConflictDoNothing();
      }
      return created;
    });
  }

  // ---------- Create / update / delete ----------

  async createDefect(projectId: string, actorId: string, input: DefectCreateInput) {
    await this.assertAssignee(projectId, input.assigneeId);
    await this.assertEnvironment(projectId, input.environmentId);

    let caseId = input.caseId ?? null;
    let caseVersion: number | null = null;
    let runId = input.runId ?? null;
    const resultId = input.resultId ?? null;
    let environmentId = input.environmentId ?? null;
    let evidence: Record<string, unknown> = {};
    let links: InsertLinkInput[] = [];

    if (resultId) {
      const built = await this.buildEvidenceFromResult(projectId, resultId);
      this.assertResultNotBlocked(built.result);
      evidence = built.evidence;
      caseId = caseId ?? built.result.caseId;
      runId = runId ?? built.result.runId;
      caseVersion = built.result.caseVersion;
      environmentId = environmentId ?? built.run?.environmentId ?? null;
      links = this.buildResultLinks(caseId, runId, resultId, built.result.artifacts, caseVersion);
    } else if (caseId) {
      const caseRow = await this.assertCaseRow(projectId, caseId);
      caseVersion = caseRow.version;
      links.push({ targetType: 'case', targetId: caseId, metadata: { caseVersion } });
    }
    if (runId && !links.some((link) => link.targetType === 'run')) {
      await this.assertRunRow(projectId, runId);
      links.push({ targetType: 'run', targetId: runId });
    }
    if (resultId && !links.some((link) => link.targetType === 'result')) {
      await this.assertResultRow(projectId, resultId);
      links.push({ targetType: 'result', targetId: resultId });
    }

    return this.insertDefect(projectId, actorId, {
      title: input.title.trim(),
      description: input.description ?? '',
      severity: input.severity ?? 'major',
      priority: input.priority ?? 'medium',
      assigneeId: input.assigneeId ?? null,
      environmentId,
      foundVersion: input.foundVersion ?? '',
      fixedVersion: input.fixedVersion ?? '',
      caseId,
      caseVersion,
      runId,
      resultId,
      evidence,
      tags: input.tags ?? [],
      links,
      source: resultId ? 'result' : 'manual',
    });
  }

  async createDefectFromResult(projectId: string, actorId: string, input: DefectFromResultInput) {
    await this.assertAssignee(projectId, input.assigneeId);
    const built = await this.buildEvidenceFromResult(projectId, input.resultId);
    const { result, run, caseRow, failedAssertions, evidence } = built;
    this.assertResultNotBlocked(result);

    const [openDefect] = await this.db.db
      .select({ id: defects.id, code: defects.code })
      .from(defects)
      .where(
        and(
          eq(defects.projectId, projectId),
          eq(defects.resultId, result.id),
          notInArray(defects.status, ['closed', 'rejected']),
        ),
      )
      .limit(1);
    if (openDefect) {
      throw conflict(`An open defect (${openDefect.code}) already exists for this test result`);
    }

    await this.assertEnvironment(projectId, input.environmentId ?? undefined);
    const subject =
      caseRow?.method && caseRow.path
        ? `${caseRow.method} ${caseRow.path}`
        : (caseRow?.name ?? '测试结果');
    let detail = '执行失败';
    const firstFailed = failedAssertions[0] as { message?: string } | undefined;
    if (firstFailed?.message) {
      detail = firstFailed.message;
    } else if (result.error) {
      detail = result.error;
    }
    const title = (input.title?.trim() || `[${subject}] ${detail}`).slice(0, 300);
    const severity: DefectSeverity =
      input.severity ?? (result.status === 'error' ? 'critical' : 'major');
    const caseId = result.caseId;
    const environmentId = input.environmentId ?? run?.environmentId ?? null;
    const links = this.buildResultLinks(
      caseId,
      result.runId,
      result.id,
      result.artifacts,
      result.caseVersion,
    );

    return this.insertDefect(projectId, actorId, {
      title,
      description: input.description ?? '',
      severity,
      priority: input.priority ?? 'medium',
      assigneeId: input.assigneeId ?? null,
      environmentId,
      foundVersion: input.foundVersion ?? '',
      fixedVersion: input.fixedVersion ?? '',
      caseId,
      caseVersion: result.caseVersion,
      runId: result.runId,
      resultId: result.id,
      evidence,
      tags: input.tags ?? [],
      links,
      source: 'result',
      creationComment: `从失败结果创建缺陷（用例版本 v${result.caseVersion}）`,
    });
  }

  async updateDefect(
    projectId: string,
    defectId: string,
    actorId: string,
    input: DefectUpdateInput,
  ) {
    const existing = await this.getDefectRow(projectId, defectId);
    if (input.assigneeId !== undefined) {
      await this.assertAssignee(projectId, input.assigneeId);
    }
    if (input.environmentId !== undefined) {
      await this.assertEnvironment(projectId, input.environmentId);
    }

    const changedFields: string[] = [];
    const updates: Partial<typeof defects.$inferInsert> = {};
    const compareField = <K extends keyof DefectUpdateInput>(key: K) => {
      const next = input[key];
      if (next === undefined) return;
      const current = existing[key as keyof DefectRow];
      if (key === 'tags') {
        if (JSON.stringify(next) !== JSON.stringify(current)) {
          updates.tags = next as string[];
          changedFields.push('tags');
        }
        return;
      }
      if (next !== current) {
        (updates as Record<string, unknown>)[key as string] = next;
        changedFields.push(key as string);
      }
    };
    compareField('title');
    compareField('description');
    compareField('severity');
    compareField('priority');
    compareField('assigneeId');
    compareField('environmentId');
    compareField('foundVersion');
    compareField('fixedVersion');
    compareField('tags');

    if (changedFields.length === 0) {
      return existing;
    }
    updates.updatedAt = new Date();
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(defects)
        .set(updates)
        .where(eq(defects.id, defectId))
        .returning();
      const assigneeChanged = changedFields.includes('assigneeId');
      const otherFields = changedFields.filter((field) => field !== 'assigneeId');
      if (assigneeChanged) {
        await tx.insert(defectActivities).values({
          id: uuidv7(),
          defectId,
          projectId,
          type: 'assigned',
          actorId,
          content: input.assigneeId ? '指派了缺陷负责人' : '取消了指派',
          metadata: { from: existing.assigneeId, to: input.assigneeId ?? null },
        });
      }
      if (otherFields.length > 0) {
        await tx.insert(defectActivities).values({
          id: uuidv7(),
          defectId,
          projectId,
          type: 'edited',
          actorId,
          content: `更新了 ${otherFields.join(', ')}`,
          metadata: { fields: otherFields },
        });
      }
      return updated;
    });
  }

  async deleteDefect(projectId: string, defectId: string) {
    await this.getDefectRow(projectId, defectId);
    await this.db.db.delete(defects).where(eq(defects.id, defectId));
  }

  // ---------- Status transitions / comments / activities ----------

  async transitionDefect(
    projectId: string,
    defectId: string,
    actorId: string,
    input: { status: DefectStatus; comment?: string; fixedVersion?: string },
  ) {
    const existing = await this.getDefectRow(projectId, defectId);
    if (existing.status === input.status) {
      return existing;
    }
    if (!canTransition(existing.status, input.status)) {
      throw conflict(
        `Cannot transition defect from ${existing.status} to ${input.status}. Allowed: ${allowedTransitions(existing.status).join(', ') || 'none'}`,
      );
    }
    const now = new Date();
    const updates: Partial<typeof defects.$inferInsert> = {
      status: input.status,
      updatedAt: now,
    };
    if (input.status === 'closed') {
      updates.closedAt = now;
    } else if (existing.closedAt) {
      updates.closedAt = null;
    }
    if (input.status === 'reopened') {
      updates.reopenCount = existing.reopenCount + 1;
      updates.closedAt = null;
    }
    if (input.status === 'fixed' && input.fixedVersion) {
      updates.fixedVersion = input.fixedVersion;
    }
    const content = input.comment?.trim() || `状态变更：${existing.status} → ${input.status}`;
    return this.db.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(defects)
        .set(updates)
        .where(eq(defects.id, defectId))
        .returning();
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: input.status === 'reopened' ? 'reopened' : 'status_changed',
        actorId,
        content,
        metadata: {
          from: existing.status,
          to: input.status,
          ...(input.fixedVersion ? { fixedVersion: input.fixedVersion } : {}),
        },
      });
      return updated;
    });
  }

  async addComment(projectId: string, defectId: string, actorId: string, content: string) {
    await this.getDefectRow(projectId, defectId);
    const activityId = uuidv7();
    const [activity] = await this.db.db
      .insert(defectActivities)
      .values({
        id: activityId,
        defectId,
        projectId,
        type: 'comment',
        actorId,
        content: content.trim(),
        metadata: {},
      })
      .returning();
    await this.db.db.update(defects).set({ updatedAt: new Date() }).where(eq(defects.id, defectId));
    return activity;
  }

  async listActivities(projectId: string, defectId: string) {
    await this.getDefectRow(projectId, defectId);
    return this.db.db
      .select({
        ...getTableColumns(defectActivities),
        actorName: users.name,
        actorEmail: users.email,
      })
      .from(defectActivities)
      .leftJoin(users, eq(defectActivities.actorId, users.id))
      .where(
        and(eq(defectActivities.defectId, defectId), eq(defectActivities.projectId, projectId)),
      )
      .orderBy(asc(defectActivities.createdAt), asc(defectActivities.id));
  }

  // ---------- Links ----------

  async addLink(
    projectId: string,
    defectId: string,
    actorId: string,
    input: { targetType: 'case' | 'run' | 'result' | 'artifact'; targetId: string; label?: string },
  ) {
    const defect = await this.getDefectRow(projectId, defectId);
    let label = input.label?.trim() ?? '';
    let metadata: Record<string, unknown> = {};
    const defectUpdates: Partial<typeof defects.$inferInsert> = {};

    if (input.targetType === 'case') {
      const caseRow = await this.assertCaseRow(projectId, input.targetId);
      label = label || `${caseRow.method} ${caseRow.path} · ${caseRow.name}`;
      metadata = { caseVersion: caseRow.version, name: caseRow.name };
      if (!defect.caseId) {
        defectUpdates.caseId = caseRow.id;
        defectUpdates.caseVersion = caseRow.version;
      }
    } else if (input.targetType === 'run') {
      const runRow = await this.assertRunRow(projectId, input.targetId);
      label = label || runRow.name;
      metadata = { status: runRow.status, trigger: runRow.trigger };
      if (!defect.runId) {
        defectUpdates.runId = runRow.id;
      }
    } else if (input.targetType === 'result') {
      const resultRow = await this.assertResultRow(projectId, input.targetId);
      label = label || `${resultRow.status} · ${resultRow.id.slice(0, 8)}`;
      metadata = {
        caseId: resultRow.caseId,
        caseVersion: resultRow.caseVersion,
        status: resultRow.status,
      };
      if (!defect.resultId) {
        defectUpdates.resultId = resultRow.id;
        defectUpdates.caseVersion = resultRow.caseVersion;
        if (!defect.caseId && resultRow.caseId) {
          defectUpdates.caseId = resultRow.caseId;
        }
      }
    } else {
      label = label || '证据文件';
    }

    const [existing] = await this.db.db
      .select()
      .from(defectLinks)
      .where(
        and(
          eq(defectLinks.defectId, defectId),
          eq(defectLinks.targetType, input.targetType),
          eq(defectLinks.targetId, input.targetId),
        ),
      )
      .limit(1);
    if (existing) {
      return existing;
    }

    return this.db.db.transaction(async (tx) => {
      const [link] = await tx
        .insert(defectLinks)
        .values({
          id: uuidv7(),
          defectId,
          projectId,
          targetType: input.targetType,
          targetId: input.targetId,
          label,
          metadata,
          createdBy: actorId,
        })
        .returning();
      await tx
        .update(defects)
        .set({
          ...defectUpdates,
          updatedAt: new Date(),
        })
        .where(eq(defects.id, defectId));
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: 'linked',
        actorId,
        content: `关联${TARGET_TYPE_LABELS[input.targetType] ?? input.targetType}：${label}`,
        metadata: { targetType: input.targetType, targetId: input.targetId, label },
      });
      return link;
    });
  }

  async removeLink(projectId: string, defectId: string, linkId: string, actorId: string) {
    await this.getDefectRow(projectId, defectId);
    const [link] = await this.db.db
      .select()
      .from(defectLinks)
      .where(
        and(
          eq(defectLinks.id, linkId),
          eq(defectLinks.defectId, defectId),
          eq(defectLinks.projectId, projectId),
        ),
      )
      .limit(1);
    if (!link) {
      throw notFound('Defect link not found');
    }
    await this.db.db.transaction(async (tx) => {
      await tx.delete(defectLinks).where(eq(defectLinks.id, linkId));
      await tx.update(defects).set({ updatedAt: new Date() }).where(eq(defects.id, defectId));
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: 'unlinked',
        actorId,
        content: `解除关联${TARGET_TYPE_LABELS[link.targetType] ?? link.targetType}：${link.label || link.targetId}`,
        metadata: { targetType: link.targetType, targetId: link.targetId },
      });
    });
    return { ok: true };
  }

  // ---------- Query / detail / stats ----------

  async listDefects(
    projectId: string,
    filters: DefectFilters,
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(defects.projectId, projectId)];
    if (filters.status) {
      const values = filters.status
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const valid = values.filter(isDefectStatus);
      if (valid.length === 0) {
        throw validationError(undefined, `Unsupported defect status: ${filters.status}`);
      }
      conditions.push(inArray(defects.status, valid));
    }
    if (filters.severity) {
      const values = filters.severity
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const valid = values.filter(isDefectSeverity);
      if (valid.length === 0) {
        throw validationError(undefined, `Unsupported defect severity: ${filters.severity}`);
      }
      conditions.push(inArray(defects.severity, valid));
    }
    if (filters.priority) {
      const values = filters.priority
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const valid = values.filter(isDefectPriority);
      if (valid.length === 0) {
        throw validationError(undefined, `Unsupported defect priority: ${filters.priority}`);
      }
      conditions.push(inArray(defects.priority, valid));
    }
    if (filters.assigneeId) {
      if (filters.assigneeId === 'none' || filters.assigneeId === 'unassigned') {
        conditions.push(isNull(defects.assigneeId));
      } else {
        conditions.push(eq(defects.assigneeId, filters.assigneeId));
      }
    }
    if (filters.environmentId) conditions.push(eq(defects.environmentId, filters.environmentId));
    if (filters.caseId) conditions.push(eq(defects.caseId, filters.caseId));
    if (filters.runId) conditions.push(eq(defects.runId, filters.runId));
    if (filters.q) {
      const pattern = `%${filters.q.replace(/[%_]/g, (char) => `\\${char}`)}%`;
      const search = or(
        ilike(defects.title, pattern),
        ilike(defects.description, pattern),
        ilike(defects.code, pattern),
      );
      if (search) conditions.push(search);
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(defects).where(where);
    const assigneeUser = alias(users, 'assignee_user');
    const reporterUser = alias(users, 'reporter_user');
    const items = await this.db.db
      .select({
        ...getTableColumns(defects),
        assigneeName: assigneeUser.name,
        assigneeEmail: assigneeUser.email,
        reporterName: reporterUser.name,
        reporterEmail: reporterUser.email,
        environmentName: environments.name,
        caseName: testCases.name,
        caseMethod: testCases.method,
        casePath: testCases.path,
        caseCurrentVersion: testCases.version,
      })
      .from(defects)
      .leftJoin(assigneeUser, eq(defects.assigneeId, assigneeUser.id))
      .leftJoin(reporterUser, eq(defects.reporterId, reporterUser.id))
      .leftJoin(environments, eq(defects.environmentId, environments.id))
      .leftJoin(testCases, eq(defects.caseId, testCases.id))
      .where(where)
      .orderBy(desc(defects.updatedAt), desc(defects.id))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async getDefectStats(projectId: string) {
    const rows = await this.db.db
      .select({
        status: defects.status,
        severity: defects.severity,
        priority: defects.priority,
        assigneeId: defects.assigneeId,
        reopenCount: defects.reopenCount,
      })
      .from(defects)
      .where(eq(defects.projectId, projectId));
    const byStatus: Record<string, number> = Object.fromEntries(
      DEFECT_STATUSES.map((status) => [status, 0]),
    );
    const bySeverity: Record<string, number> = Object.fromEntries(
      DEFECT_SEVERITIES.map((severity) => [severity, 0]),
    );
    const byPriority: Record<string, number> = Object.fromEntries(
      DEFECT_PRIORITIES.map((priority) => [priority, 0]),
    );
    let open = 0;
    let closed = 0;
    let rejected = 0;
    let unassigned = 0;
    let reopened = 0;
    for (const row of rows) {
      byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
      bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + 1;
      byPriority[row.priority] = (byPriority[row.priority] ?? 0) + 1;
      if (isDefectOpen(row.status)) {
        open += 1;
        if (!row.assigneeId) unassigned += 1;
      }
      if (row.status === 'closed') closed += 1;
      if (row.status === 'rejected') rejected += 1;
      if (row.reopenCount > 0) reopened += 1;
    }
    return {
      total: rows.length,
      open,
      closed,
      rejected,
      unassigned,
      reopened,
      byStatus,
      bySeverity,
      byPriority,
    };
  }

  private async enrichLinks(projectId: string, links: DefectLinkRow[]) {
    const caseIds = links.filter((link) => link.targetType === 'case').map((link) => link.targetId);
    const runIds = links.filter((link) => link.targetType === 'run').map((link) => link.targetId);
    const resultIds = links
      .filter((link) => link.targetType === 'result')
      .map((link) => link.targetId);

    const [caseRows, runRows, resultRows] = await Promise.all([
      caseIds.length > 0
        ? this.db.db
            .select({
              id: testCases.id,
              name: testCases.name,
              method: testCases.method,
              path: testCases.path,
              scenario: testCases.scenario,
              version: testCases.version,
              status: testCases.status,
              lastRunStatus: testCases.lastRunStatus,
            })
            .from(testCases)
            .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, caseIds)))
        : Promise.resolve([]),
      runIds.length > 0
        ? this.db.db
            .select({
              id: testRuns.id,
              name: testRuns.name,
              status: testRuns.status,
              trigger: testRuns.trigger,
              finishedAt: testRuns.finishedAt,
            })
            .from(testRuns)
            .where(and(eq(testRuns.projectId, projectId), inArray(testRuns.id, runIds)))
        : Promise.resolve([]),
      resultIds.length > 0
        ? this.db.db
            .select({
              id: testResults.id,
              status: testResults.status,
              caseId: testResults.caseId,
              caseVersion: testResults.caseVersion,
              executedAt: testResults.executedAt,
              error: testResults.error,
            })
            .from(testResults)
            .where(and(eq(testResults.projectId, projectId), inArray(testResults.id, resultIds)))
        : Promise.resolve([]),
    ]);
    const caseMap = new Map(caseRows.map((row) => [row.id, row]));
    const runMap = new Map(runRows.map((row) => [row.id, row]));
    const resultMap = new Map(resultRows.map((row) => [row.id, row]));
    return links.map((link) => {
      let target: Record<string, unknown> | null = null;
      if (link.targetType === 'case') {
        const row = caseMap.get(link.targetId);
        target = row ? { ...row, exists: true } : { exists: false };
      } else if (link.targetType === 'run') {
        const row = runMap.get(link.targetId);
        target = row ? { ...row, exists: true } : { exists: false };
      } else if (link.targetType === 'result') {
        const row = resultMap.get(link.targetId);
        target = row ? { ...row, exists: true } : { exists: false };
      } else {
        target = { exists: true };
      }
      return { ...link, target };
    });
  }

  async getDefectDetail(projectId: string, defectId: string) {
    let row = await this.getDefectRow(projectId, defectId);

    // Lazy evaluation: if a regression run finished after the trigger timed out, finalize it now.
    if (row.regressionRunId && row.lastRegressionRunId !== row.regressionRunId) {
      const [regRun] = await this.db.db
        .select({ status: testRuns.status })
        .from(testRuns)
        .where(eq(testRuns.id, row.regressionRunId))
        .limit(1);
      if (regRun && ['succeeded', 'failed', 'cancelled', 'blocked'].includes(regRun.status)) {
        await this.evaluateRegression(projectId, defectId, row.regressionRunId, null);
        row = await this.getDefectRow(projectId, defectId);
      }
    }

    const [assignee, reporter] = await Promise.all([
      row.assigneeId
        ? this.db.db
            .select({ name: users.name, email: users.email })
            .from(users)
            .where(eq(users.id, row.assigneeId))
            .limit(1)
            .then((rows) => rows[0] ?? null)
        : Promise.resolve(null),
      row.reporterId
        ? this.db.db
            .select({ name: users.name, email: users.email })
            .from(users)
            .where(eq(users.id, row.reporterId))
            .limit(1)
            .then((rows) => rows[0] ?? null)
        : Promise.resolve(null),
    ]);
    const [environment] = row.environmentId
      ? await this.db.db
          .select({ name: environments.name, baseUrl: environments.baseUrl })
          .from(environments)
          .where(eq(environments.id, row.environmentId))
          .limit(1)
      : [];
    const [caseRow] = row.caseId
      ? await this.db.db.select().from(testCases).where(eq(testCases.id, row.caseId)).limit(1)
      : [];
    const runIds = [row.runId, row.regressionRunId].filter((id): id is string => Boolean(id));
    const runRows =
      runIds.length > 0
        ? await this.db.db
            .select()
            .from(testRuns)
            .where(and(eq(testRuns.projectId, projectId), inArray(testRuns.id, runIds)))
        : [];
    const runMap = new Map(runRows.map((run) => [run.id, run]));

    const links = await this.db.db
      .select()
      .from(defectLinks)
      .where(and(eq(defectLinks.defectId, defectId), eq(defectLinks.projectId, projectId)))
      .orderBy(asc(defectLinks.createdAt), asc(defectLinks.id));
    const enrichedLinks = await this.enrichLinks(projectId, links);

    // Related cases: primary case + linked cases
    const caseVersionMap = new Map<string, number | null>();
    if (row.caseId) caseVersionMap.set(row.caseId, row.caseVersion ?? null);
    for (const link of links) {
      if (link.targetType === 'case' && !caseVersionMap.has(link.targetId)) {
        const meta = (link.metadata ?? {}) as { caseVersion?: number };
        caseVersionMap.set(
          link.targetId,
          typeof meta.caseVersion === 'number' ? meta.caseVersion : null,
        );
      }
    }
    const relatedCaseIds = [...caseVersionMap.keys()];
    const relatedCaseRows =
      relatedCaseIds.length > 0
        ? await this.db.db
            .select()
            .from(testCases)
            .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, relatedCaseIds)))
        : [];
    const relatedCaseMap = new Map(relatedCaseRows.map((item) => [item.id, item]));
    const relatedCases = [];
    for (const caseId of relatedCaseIds) {
      const caseInfo = relatedCaseMap.get(caseId) ?? null;
      const recent = await this.db.db
        .select({
          id: testResults.id,
          runId: testResults.runId,
          runName: testRuns.name,
          runTrigger: testRuns.trigger,
          status: testResults.status,
          durationMs: testResults.durationMs,
          caseVersion: testResults.caseVersion,
          iteration: testResults.iteration,
          error: testResults.error,
          assertionResults: testResults.assertionResults,
          executedAt: testResults.executedAt,
        })
        .from(testResults)
        .leftJoin(testRuns, eq(testResults.runId, testRuns.id))
        .where(and(eq(testResults.caseId, caseId), eq(testResults.projectId, projectId)))
        .orderBy(desc(testResults.executedAt), desc(testResults.id))
        .limit(5);
      const defectCaseVersion = caseVersionMap.get(caseId) ?? null;
      relatedCases.push({
        caseId,
        exists: Boolean(caseInfo),
        name: caseInfo?.name ?? null,
        method: caseInfo?.method ?? null,
        path: caseInfo?.path ?? null,
        scenario: caseInfo?.scenario ?? null,
        currentVersion: caseInfo?.version ?? null,
        status: caseInfo?.status ?? null,
        lastRunStatus: caseInfo?.lastRunStatus ?? null,
        lastVerifiedAt: caseInfo?.lastVerifiedAt ?? null,
        stabilityScore: caseInfo?.stabilityScore ?? null,
        runCount: caseInfo?.runCount ?? null,
        passCount: caseInfo?.passCount ?? null,
        defectCaseVersion,
        versionChanged:
          defectCaseVersion !== null && caseInfo !== null && caseInfo.version !== defectCaseVersion,
        latestResult: recent[0] ?? null,
        recentResults: recent,
      });
    }

    const relatedRunIds = new Set<string>();
    if (row.runId) relatedRunIds.add(row.runId);
    if (row.regressionRunId) relatedRunIds.add(row.regressionRunId);
    for (const link of links) {
      if (link.targetType === 'run') relatedRunIds.add(link.targetId);
    }
    const extraRunIds = [...relatedRunIds].filter((id) => !runMap.has(id));
    if (extraRunIds.length > 0) {
      const extraRuns = await this.db.db
        .select()
        .from(testRuns)
        .where(and(eq(testRuns.projectId, projectId), inArray(testRuns.id, extraRunIds)));
      for (const run of extraRuns) runMap.set(run.id, run);
    }
    const relatedRuns = [...relatedRunIds]
      .map((id) => runMap.get(id))
      .filter((run): run is typeof testRuns.$inferSelect => Boolean(run))
      .map((run) => ({ ...summarizeRun(run), isRegression: run.id === row.regressionRunId }));

    const activities = await this.listActivities(projectId, defectId);

    return {
      ...row,
      assigneeName: assignee?.name ?? null,
      assigneeEmail: assignee?.email ?? null,
      reporterName: reporter?.name ?? null,
      reporterEmail: reporter?.email ?? null,
      environmentName: environment?.name ?? null,
      case: caseRow
        ? {
            id: caseRow.id,
            name: caseRow.name,
            method: caseRow.method,
            path: caseRow.path,
            scenario: caseRow.scenario,
            version: caseRow.version,
            status: caseRow.status,
          }
        : null,
      run:
        row.runId && runMap.get(row.runId)
          ? summarizeRun(runMap.get(row.runId) as typeof testRuns.$inferSelect)
          : null,
      regressionRun:
        row.regressionRunId && runMap.get(row.regressionRunId)
          ? summarizeRun(runMap.get(row.regressionRunId) as typeof testRuns.$inferSelect)
          : null,
      links: enrichedLinks,
      relatedCases,
      relatedRuns,
      activities,
      regressionHint: computeRegressionHint(row),
      canClose: row.status === 'verified',
      allowedTransitions: allowedTransitions(row.status),
    };
  }

  // ---------- Regression loop ----------

  async triggerRegression(
    projectId: string,
    defectId: string,
    actorId: string,
    options: { environmentId?: string; dataSetId?: string; timeoutMs?: number } = {},
  ) {
    const defect = await this.getDefectRow(projectId, defectId);
    const links = await this.db.db
      .select({ targetId: defectLinks.targetId })
      .from(defectLinks)
      .where(
        and(
          eq(defectLinks.defectId, defectId),
          eq(defectLinks.projectId, projectId),
          eq(defectLinks.targetType, 'case'),
        ),
      );
    const caseIds = [
      ...new Set([
        ...(defect.caseId ? [defect.caseId] : []),
        ...links.map((link) => link.targetId),
      ]),
    ];
    if (caseIds.length === 0) {
      throw validationError(
        undefined,
        'No associated test cases to rerun. Link a test case first.',
      );
    }
    const cases = await this.db.db
      .select({ id: testCases.id, status: testCases.status })
      .from(testCases)
      .where(and(eq(testCases.projectId, projectId), inArray(testCases.id, caseIds)));
    const runnable = cases.filter((item) => item.status !== 'archived').map((item) => item.id);
    if (runnable.length === 0) {
      throw validationError(undefined, 'Associated test cases are archived or deleted');
    }
    const originRun =
      defect.runId && !options.environmentId
        ? await this.db.db
            .select()
            .from(testRuns)
            .where(eq(testRuns.id, defect.runId))
            .limit(1)
            .then((rows) => rows[0] ?? null)
        : null;
    const environmentId =
      options.environmentId ?? defect.environmentId ?? originRun?.environmentId ?? undefined;
    const dataSetId = options.dataSetId ?? originRun?.dataSetId ?? undefined;

    const run = await this.runs.createRun(projectId, actorId, {
      caseIds: runnable,
      ...(environmentId ? { environmentId } : {}),
      ...(dataSetId ? { dataSetId } : {}),
      name: `缺陷 ${defect.code} 回归验证`,
      trigger: 'defect_regression',
    });

    await this.db.db.transaction(async (tx) => {
      await tx
        .update(defects)
        .set({ regressionRunId: run.id, updatedAt: new Date() })
        .where(eq(defects.id, defectId));
      await tx
        .insert(defectLinks)
        .values({
          id: uuidv7(),
          defectId,
          projectId,
          targetType: 'run',
          targetId: run.id,
          label: `回归运行：${run.name}`,
          metadata: { regression: true },
          createdBy: actorId,
        })
        .onConflictDoNothing();
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: 'regression_run',
        actorId,
        content: `触发回归验证：${run.name}`,
        metadata: { runId: run.id, caseIds: runnable },
      });
    });

    const timeoutMs = options.timeoutMs ?? 120000;
    const startedAt = Date.now();
    let finishedRun = run;
    for (;;) {
      const current = await this.runs.getRun(projectId, run.id);
      if (['succeeded', 'failed', 'cancelled', 'blocked'].includes(current.status)) {
        finishedRun = current;
        break;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        finishedRun = current;
        break;
      }
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 200));
    }

    let outcome: RegressionOutcome | 'pending' = 'pending';
    if (['succeeded', 'failed', 'cancelled', 'blocked'].includes(finishedRun.status)) {
      const evaluated = await this.evaluateRegression(projectId, defectId, run.id, actorId);
      outcome = evaluated.outcome;
    }
    const detail = await this.getDefectDetail(projectId, defectId);
    return {
      run: finishedRun,
      outcome,
      hint: detail.regressionHint,
      defect: detail,
    };
  }

  private async evaluateRegression(
    projectId: string,
    defectId: string,
    runId: string,
    actorId: string | null,
  ) {
    const defect = await this.getDefectRow(projectId, defectId);
    if (defect.lastRegressionRunId === runId) {
      return {
        outcome: (defect.lastRegressionStatus ?? 'unknown') as RegressionOutcome,
        defect,
        failedResultIds: [] as string[],
        resultIds: [] as string[],
      };
    }
    const [run] = await this.db.db
      .select()
      .from(testRuns)
      .where(and(eq(testRuns.id, runId), eq(testRuns.projectId, projectId)))
      .limit(1);
    if (!run) {
      throw notFound('Test run not found');
    }
    if (['queued', 'running'].includes(run.status)) {
      return {
        outcome: 'unknown' as RegressionOutcome,
        defect,
        failedResultIds: [] as string[],
        resultIds: [] as string[],
      };
    }
    const links = await this.db.db
      .select({ targetId: defectLinks.targetId })
      .from(defectLinks)
      .where(
        and(
          eq(defectLinks.defectId, defectId),
          eq(defectLinks.projectId, projectId),
          eq(defectLinks.targetType, 'case'),
        ),
      );
    const caseIds = [
      ...new Set([
        ...(defect.caseId ? [defect.caseId] : []),
        ...links.map((link) => link.targetId),
      ]),
    ];
    let results: Array<{ id: string; caseId: string | null; status: string }> = [];
    if (caseIds.length > 0) {
      results = await this.db.db
        .select({ id: testResults.id, caseId: testResults.caseId, status: testResults.status })
        .from(testResults)
        .where(
          and(
            eq(testResults.runId, runId),
            eq(testResults.projectId, projectId),
            inArray(testResults.caseId, caseIds),
          ),
        )
        .orderBy(asc(testResults.executedAt), asc(testResults.id));
    }
    if (results.length === 0) {
      results = await this.db.db
        .select({ id: testResults.id, caseId: testResults.caseId, status: testResults.status })
        .from(testResults)
        .where(and(eq(testResults.runId, runId), eq(testResults.projectId, projectId)))
        .orderBy(asc(testResults.executedAt), asc(testResults.id));
    }
    const outcome = evaluateRegressionOutcome(run.status, results);
    const failedResultIds = results
      .filter((item) => item.status === 'failed' || item.status === 'error')
      .map((item) => item.id);
    const firstResultId = failedResultIds[0] ?? results[0]?.id ?? null;
    const now = new Date();
    const updates: Partial<typeof defects.$inferInsert> = {
      lastRegressionRunId: runId,
      lastRegressionStatus: outcome,
      lastRegressionAt: now,
      lastRegressionResultId: firstResultId,
      updatedAt: now,
    };
    const metadata: Record<string, unknown> = {
      runId,
      outcome,
      resultIds: results.map((item) => item.id),
      failedResultIds,
    };
    let activityType = 'regression_evaluated';
    let activityContent = '';

    if (outcome === 'passed') {
      activityType = 'regression_passed';
      let suffix = '';
      if (defect.status === 'fixed' || defect.status === 'reopened') {
        updates.status = 'verified';
        suffix = '，缺陷已验证，可关闭';
        metadata.fromStatus = defect.status;
        metadata.toStatus = 'verified';
      }
      activityContent = `回归验证「${run.name}」通过${suffix}`;
    } else if (outcome === 'failed') {
      activityType = 'regression_failed';
      let suffix = '';
      if (['fixed', 'verified', 'closed'].includes(defect.status)) {
        updates.status = 'reopened';
        updates.reopenCount = defect.reopenCount + 1;
        updates.closedAt = null;
        suffix = '，缺陷可能复发，已重新打开';
        metadata.fromStatus = defect.status;
        metadata.toStatus = 'reopened';
        metadata.reopenCount = defect.reopenCount + 1;
      }
      activityContent = `回归验证「${run.name}」失败${suffix}`;
    } else if (outcome === 'cancelled') {
      activityType = 'regression_cancelled';
      activityContent = `回归验证「${run.name}」已取消`;
    } else {
      activityType = 'regression_evaluated';
      activityContent = `回归验证「${run.name}」未产生可评估结果`;
    }

    const updated = await this.db.db.transaction(async (tx) => {
      const [row] = await tx
        .update(defects)
        .set(updates)
        .where(eq(defects.id, defectId))
        .returning();
      await tx.insert(defectActivities).values({
        id: uuidv7(),
        defectId,
        projectId,
        type: activityType,
        actorId,
        content: activityContent,
        metadata,
      });
      return row;
    });
    return {
      outcome,
      defect: updated,
      failedResultIds,
      resultIds: results.map((item) => item.id),
    };
  }
}

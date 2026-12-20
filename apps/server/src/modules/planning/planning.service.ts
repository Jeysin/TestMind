import { Injectable } from '@nestjs/common';
import {
  ITERATION_STATUSES,
  type IterationStatus,
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_STATUSES,
  type RequirementPriority,
  type RequirementStatus,
  uuidv7,
} from '@testmind/shared';
import { and, count, desc, eq } from 'drizzle-orm';
import { notFound } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { iterations, requirements } from '../../db/schema';

@Injectable()
export class PlanningService {
  constructor(private readonly db: DbService) {}

  async listIterations(projectId: string) {
    return this.db.db
      .select()
      .from(iterations)
      .where(eq(iterations.projectId, projectId))
      .orderBy(desc(iterations.createdAt));
  }

  async createIteration(
    projectId: string,
    input: {
      name: string;
      goal?: string;
      status?: IterationStatus;
      startAt?: string | null;
      endAt?: string | null;
    },
  ) {
    const [created] = await this.db.db
      .insert(iterations)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name,
        goal: input.goal ?? '',
        status: input.status ?? 'planned',
        startAt: input.startAt ?? null,
        endAt: input.endAt ?? null,
      })
      .returning();
    return created;
  }

  async updateIteration(
    projectId: string,
    iterationId: string,
    input: {
      name?: string;
      goal?: string;
      status?: IterationStatus;
      startAt?: string | null;
      endAt?: string | null;
    },
  ) {
    const [existing] = await this.db.db
      .select({ id: iterations.id })
      .from(iterations)
      .where(and(eq(iterations.id, iterationId), eq(iterations.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Iteration not found');
    }
    const [updated] = await this.db.db
      .update(iterations)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.goal !== undefined ? { goal: input.goal } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.startAt !== undefined ? { startAt: input.startAt } : {}),
        ...(input.endAt !== undefined ? { endAt: input.endAt } : {}),
        updatedAt: new Date(),
      })
      .where(eq(iterations.id, iterationId))
      .returning();
    return updated;
  }

  async removeIteration(projectId: string, iterationId: string) {
    const [existing] = await this.db.db
      .select({ id: iterations.id })
      .from(iterations)
      .where(and(eq(iterations.id, iterationId), eq(iterations.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Iteration not found');
    }
    await this.db.db.delete(iterations).where(eq(iterations.id, iterationId));
  }

  async listRequirements(
    projectId: string,
    filters: { status?: RequirementStatus; priority?: RequirementPriority; iterationId?: string },
    page: number,
    pageSize: number,
    offset: number,
  ) {
    const conditions = [eq(requirements.projectId, projectId)];
    if (filters.status) {
      conditions.push(eq(requirements.status, filters.status));
    }
    if (filters.priority) {
      conditions.push(eq(requirements.priority, filters.priority));
    }
    if (filters.iterationId) {
      conditions.push(eq(requirements.iterationId, filters.iterationId));
    }
    const where = and(...conditions);
    const [totalRow] = await this.db.db.select({ value: count() }).from(requirements).where(where);
    const items = await this.db.db
      .select()
      .from(requirements)
      .where(where)
      .orderBy(desc(requirements.createdAt))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }

  async createRequirement(
    projectId: string,
    input: {
      title: string;
      description?: string;
      priority?: RequirementPriority;
      status?: RequirementStatus;
      iterationId?: string | null;
      linkedCaseIds?: string[];
    },
  ) {
    if (input.iterationId) {
      await this.assertIteration(projectId, input.iterationId);
    }
    const [created] = await this.db.db
      .insert(requirements)
      .values({
        id: uuidv7(),
        projectId,
        iterationId: input.iterationId ?? null,
        title: input.title,
        description: input.description ?? '',
        priority: input.priority ?? 'medium',
        status: input.status ?? 'open',
        linkedCaseIds: input.linkedCaseIds ?? [],
      })
      .returning();
    return created;
  }

  async updateRequirement(
    projectId: string,
    requirementId: string,
    input: {
      title?: string;
      description?: string;
      priority?: RequirementPriority;
      status?: RequirementStatus;
      iterationId?: string | null;
      linkedCaseIds?: string[];
    },
  ) {
    const [existing] = await this.db.db
      .select({ id: requirements.id })
      .from(requirements)
      .where(and(eq(requirements.id, requirementId), eq(requirements.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Requirement not found');
    }
    if (input.iterationId) {
      await this.assertIteration(projectId, input.iterationId);
    }
    const [updated] = await this.db.db
      .update(requirements)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.iterationId !== undefined ? { iterationId: input.iterationId } : {}),
        ...(input.linkedCaseIds !== undefined ? { linkedCaseIds: input.linkedCaseIds } : {}),
        updatedAt: new Date(),
      })
      .where(eq(requirements.id, requirementId))
      .returning();
    return updated;
  }

  async removeRequirement(projectId: string, requirementId: string) {
    const [existing] = await this.db.db
      .select({ id: requirements.id })
      .from(requirements)
      .where(and(eq(requirements.id, requirementId), eq(requirements.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Requirement not found');
    }
    await this.db.db.delete(requirements).where(eq(requirements.id, requirementId));
  }

  private async assertIteration(projectId: string, iterationId: string) {
    const [row] = await this.db.db
      .select({ id: iterations.id })
      .from(iterations)
      .where(and(eq(iterations.id, iterationId), eq(iterations.projectId, projectId)))
      .limit(1);
    if (!row) {
      throw notFound('Iteration not found in this project');
    }
  }
}

export const PLANNING_ENUMS = {
  iterationStatuses: ITERATION_STATUSES,
  requirementPriorities: REQUIREMENT_PRIORITIES,
  requirementStatuses: REQUIREMENT_STATUSES,
};

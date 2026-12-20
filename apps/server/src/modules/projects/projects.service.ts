import { Injectable } from '@nestjs/common';
import { type UserSummary, uuidv7 } from '@testmind/shared';
import { and, count, desc, eq, notInArray } from 'drizzle-orm';
import { conflict, notFound } from '../../common/errors';
import { DbService } from '../../db/db.service';
import {
  defects,
  environments,
  iterations,
  modelConfigs,
  projectMembers,
  projects,
  requirements,
  secrets,
} from '../../db/schema';

@Injectable()
export class ProjectsService {
  constructor(private readonly db: DbService) {}

  async listForUser(user: UserSummary, page: number, pageSize: number, offset: number) {
    if (user.role === 'admin') {
      const [totalRow] = await this.db.db.select({ value: count() }).from(projects);
      const rows = await this.db.db
        .select()
        .from(projects)
        .orderBy(desc(projects.createdAt))
        .limit(pageSize)
        .offset(offset);
      return {
        items: rows.map((row) => ({ ...row, role: 'owner' as const })),
        total: Number(totalRow?.value ?? 0),
      };
    }

    const membershipFilter = and(
      eq(projectMembers.projectId, projects.id),
      eq(projectMembers.userId, user.id),
    );
    const [totalRow] = await this.db.db
      .select({ value: count() })
      .from(projects)
      .innerJoin(projectMembers, membershipFilter);
    const rows = await this.db.db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        status: projects.status,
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
    return { items: rows, total: Number(totalRow?.value ?? 0) };
  }

  async create(user: UserSummary, input: { name: string; description?: string }) {
    const projectId = uuidv7();
    const [project] = await this.db.db
      .insert(projects)
      .values({
        id: projectId,
        name: input.name,
        description: input.description ?? '',
        createdBy: user.id,
      })
      .returning();
    await this.db.db.insert(projectMembers).values({
      id: uuidv7(),
      projectId,
      userId: user.id,
      role: 'owner',
    });
    return { ...project, role: 'owner' as const };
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

  async overview(projectId: string) {
    const project = await this.getById(projectId);
    const [members] = await this.db.db
      .select({ value: count() })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    const [envs] = await this.db.db
      .select({ value: count() })
      .from(environments)
      .where(eq(environments.projectId, projectId));
    const [secretsCount] = await this.db.db
      .select({ value: count() })
      .from(secrets)
      .where(eq(secrets.projectId, projectId));
    const [iterationsCount] = await this.db.db
      .select({ value: count() })
      .from(iterations)
      .where(eq(iterations.projectId, projectId));
    const [requirementsCount] = await this.db.db
      .select({ value: count() })
      .from(requirements)
      .where(eq(requirements.projectId, projectId));
    const [modelsCount] = await this.db.db
      .select({ value: count() })
      .from(modelConfigs)
      .where(eq(modelConfigs.projectId, projectId));
    const [defectsCount] = await this.db.db
      .select({ value: count() })
      .from(defects)
      .where(eq(defects.projectId, projectId));
    const [openDefectsCount] = await this.db.db
      .select({ value: count() })
      .from(defects)
      .where(
        and(eq(defects.projectId, projectId), notInArray(defects.status, ['closed', 'rejected'])),
      );

    return {
      project,
      counts: {
        members: Number(members?.value ?? 0),
        environments: Number(envs?.value ?? 0),
        secrets: Number(secretsCount?.value ?? 0),
        iterations: Number(iterationsCount?.value ?? 0),
        requirements: Number(requirementsCount?.value ?? 0),
        modelConfigs: Number(modelsCount?.value ?? 0),
        defects: Number(defectsCount?.value ?? 0),
        openDefects: Number(openDefectsCount?.value ?? 0),
      },
    };
  }

  async update(projectId: string, input: { name?: string; description?: string }) {
    await this.getById(projectId);
    const [updated] = await this.db.db
      .update(projects)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning();
    return updated;
  }

  async setStatus(projectId: string, status: 'active' | 'archived') {
    await this.getById(projectId);
    if (status === 'archived') {
      const [owner] = await this.db.db
        .select({ value: count() })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')));
      if (Number(owner?.value ?? 0) === 0) {
        throw conflict('Project must keep at least one owner');
      }
    }
    const [updated] = await this.db.db
      .update(projects)
      .set({ status, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();
    return updated;
  }
}

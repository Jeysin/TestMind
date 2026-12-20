import { Injectable } from '@nestjs/common';
import { type ProjectRole, uuidv7 } from '@testmind/shared';
import { and, count, eq } from 'drizzle-orm';
import { conflict, forbidden, notFound } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { projectMembers, users } from '../../db/schema';

@Injectable()
export class MembersService {
  constructor(private readonly db: DbService) {}

  async list(projectId: string) {
    return this.db.db
      .select({
        id: projectMembers.id,
        userId: projectMembers.userId,
        email: users.email,
        name: users.name,
        role: projectMembers.role,
        createdAt: projectMembers.createdAt,
      })
      .from(projectMembers)
      .innerJoin(users, eq(projectMembers.userId, users.id))
      .where(eq(projectMembers.projectId, projectId));
  }

  async add(
    projectId: string,
    input: { email: string; role: ProjectRole },
    actorRole: ProjectRole,
  ) {
    if (input.role === 'owner' && actorRole !== 'owner') {
      throw forbidden('Only an owner can assign the owner role');
    }
    const [user] = await this.db.db
      .select()
      .from(users)
      .where(eq(users.email, input.email.toLowerCase()))
      .limit(1);
    if (!user) {
      throw notFound('User not found. The user must sign in or be created first.');
    }
    const [existing] = await this.db.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
      .limit(1);
    if (existing) {
      throw conflict('User is already a member of this project');
    }
    const [created] = await this.db.db
      .insert(projectMembers)
      .values({ id: uuidv7(), projectId, userId: user.id, role: input.role })
      .returning();
    return {
      id: created.id,
      userId: user.id,
      email: user.email,
      name: user.name,
      role: created.role,
      createdAt: created.createdAt,
    };
  }

  async updateRole(projectId: string, memberId: string, role: ProjectRole, actorRole: ProjectRole) {
    const [member] = await this.db.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.id, memberId), eq(projectMembers.projectId, projectId)))
      .limit(1);
    if (!member) {
      throw notFound('Member not found');
    }
    if ((member.role === 'owner' || role === 'owner') && actorRole !== 'owner') {
      throw forbidden('Only an owner can change owner roles');
    }
    if (member.role === 'owner' && role !== 'owner') {
      await this.assertNotLastOwner(projectId);
    }
    const [updated] = await this.db.db
      .update(projectMembers)
      .set({ role })
      .where(eq(projectMembers.id, memberId))
      .returning();
    return updated;
  }

  async remove(projectId: string, memberId: string, actorRole: ProjectRole) {
    const [member] = await this.db.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.id, memberId), eq(projectMembers.projectId, projectId)))
      .limit(1);
    if (!member) {
      throw notFound('Member not found');
    }
    if (member.role === 'owner') {
      if (actorRole !== 'owner') {
        throw forbidden('Only an owner can remove an owner');
      }
      await this.assertNotLastOwner(projectId);
    }
    await this.db.db.delete(projectMembers).where(eq(projectMembers.id, memberId));
  }

  private async assertNotLastOwner(projectId: string) {
    const [ownerCount] = await this.db.db
      .select({ value: count() })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')));
    if (Number(ownerCount?.value ?? 0) <= 1) {
      throw conflict('Project must keep at least one owner');
    }
  }
}

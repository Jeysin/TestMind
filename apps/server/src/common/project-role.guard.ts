import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES, type ProjectRole, roleAtLeast } from '@testmind/shared';
import { and, eq } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { projectMembers } from '../db/schema';
import { REQUIRED_ROLE_KEY } from './auth.decorators';
import { AppError, forbidden, notFound } from './errors';
import type { RequestWithContext } from './request';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ProjectRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required =
      this.reflector.getAllAndOverride<ProjectRole>(REQUIRED_ROLE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'viewer';
    const request = context.switchToHttp().getRequest<RequestWithContext>();
    const projectId = request.params.projectId as string | undefined;
    if (!projectId) {
      return true;
    }
    if (!UUID_RE.test(projectId)) {
      throw notFound('Project not found');
    }

    const auth = request.auth;
    if (!auth) {
      throw new AppError(ERROR_CODES.AUTH_REQUIRED, 'Authentication required', 401);
    }
    const user = auth.user;

    let role: ProjectRole | undefined;
    if (user.role === 'admin') {
      role = 'owner';
    } else {
      const rows = await this.db.db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
        .limit(1);
      role = rows[0]?.role as ProjectRole | undefined;
    }

    if (!role) {
      throw forbidden('Not a member of this project');
    }
    if (!roleAtLeast(role, required)) {
      throw forbidden(`Requires ${required} role or higher`);
    }

    request.auth = { ...auth, projectRole: role };
    return true;
  }
}

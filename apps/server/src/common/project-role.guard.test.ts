import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { ProjectRoleGuard } from './project-role.guard';

function makeContext(
  params: Record<string, string>,
  auth?: { user: { id: string; role: 'admin' | 'user' } },
) {
  const request = { params, auth };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

function makeReflector(required: string | undefined): Reflector {
  return {
    getAllAndOverride: () => required,
  } as unknown as Reflector;
}

describe('ProjectRoleGuard', () => {
  const projectId = '11111111-1111-4111-8111-111111111111';

  it('allows instance admin for any project role', async () => {
    const guard = new ProjectRoleGuard(makeReflector('admin'), {} as never);
    const context = makeContext({ projectId }, { user: { id: 'u1', role: 'admin' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects non-members', async () => {
    const db = {
      db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }) },
    };
    const guard = new ProjectRoleGuard(makeReflector('viewer'), db as never);
    const context = makeContext({ projectId }, { user: { id: 'u2', role: 'user' } });
    await expect(guard.canActivate(context)).rejects.toThrow('Not a member of this project');
  });

  it('enforces role hierarchy', async () => {
    const db = {
      db: {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => [{ role: 'member' }] }),
          }),
        }),
      },
    };
    const context = makeContext({ projectId }, { user: { id: 'u3', role: 'user' } });
    const viewerGuard = new ProjectRoleGuard(makeReflector('viewer'), db as never);
    await expect(viewerGuard.canActivate(context)).resolves.toBe(true);
    const adminGuard = new ProjectRoleGuard(makeReflector('admin'), db as never);
    await expect(adminGuard.canActivate(context)).rejects.toThrow('Requires admin role or higher');
  });

  it('rejects invalid project ids as not found', async () => {
    const guard = new ProjectRoleGuard(makeReflector('viewer'), {} as never);
    const context = makeContext({ projectId: 'not-a-uuid' }, { user: { id: 'u1', role: 'admin' } });
    await expect(guard.canActivate(context)).rejects.toThrow('Project not found');
  });
});

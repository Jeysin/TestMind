import { describe, expect, it, vi } from 'vitest';
import { aiCallLogs, auditLogs, projects } from '../../db/schema';
import { ProjectsService } from './projects.service';

const projectId = '11111111-1111-4111-8111-111111111111';

function createService(options?: { projectExists?: boolean; deleted?: boolean }) {
  const projectExists = options?.projectExists ?? true;
  const deleted = options?.deleted ?? true;
  const deletedTables: unknown[] = [];
  const tx = {
    delete: (table: unknown) => {
      deletedTables.push(table);
      return {
        where: () => {
          if (table === projects) {
            return { returning: async () => (deleted ? [{ id: projectId }] : []) };
          }
          return Promise.resolve();
        },
      };
    },
  };
  const db = {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () =>
              projectExists ? [{ id: projectId, name: 'Demo Project', contentLocale: null }] : [],
          }),
        }),
      }),
      transaction: async (fn: (trx: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
  const storage = { deletePrefix: vi.fn(async () => 3) };
  const managedEnv = { stopActiveSessionsForProject: vi.fn(async () => undefined) };
  const service = new ProjectsService(db as never, storage as never, managedEnv as never);
  return { service, db, storage, managedEnv, deletedTables };
}

describe('ProjectsService.remove', () => {
  it('stops runtime sessions, deletes project data and object storage artifacts', async () => {
    const { service, storage, managedEnv, deletedTables } = createService();

    const result = await service.remove(projectId);

    expect(result).toEqual({ ok: true });
    expect(managedEnv.stopActiveSessionsForProject).toHaveBeenCalledWith(projectId);
    expect(deletedTables).toEqual([aiCallLogs, auditLogs, projects]);
    expect(storage.deletePrefix).toHaveBeenCalledWith(`projects/${projectId}/`);
  });

  it('supports a project without object storage artifacts', async () => {
    const { service, storage } = createService();
    storage.deletePrefix.mockResolvedValue(0);

    await expect(service.remove(projectId)).resolves.toEqual({ ok: true });
    expect(storage.deletePrefix).toHaveBeenCalledTimes(1);
  });

  it('throws not found and skips cleanup when the project does not exist', async () => {
    const { service, storage, managedEnv } = createService({ projectExists: false });

    await expect(service.remove(projectId)).rejects.toThrow('Project not found');
    expect(managedEnv.stopActiveSessionsForProject).not.toHaveBeenCalled();
    expect(storage.deletePrefix).not.toHaveBeenCalled();
  });

  it('still succeeds when object storage cleanup fails after database deletion', async () => {
    const { service, storage } = createService();
    storage.deletePrefix.mockRejectedValue(new Error('storage unavailable'));

    await expect(service.remove(projectId)).resolves.toEqual({ ok: true });
  });
});

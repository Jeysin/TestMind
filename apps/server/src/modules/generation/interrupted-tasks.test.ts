import { describe, expect, it, vi } from 'vitest';
import {
  failInterruptedGenerationTasks,
  INTERRUPTED_GENERATION_TASK_ERROR,
} from './interrupted-tasks';

function createDb(rows: Array<{ id: string }>) {
  const returning = vi.fn(async () => rows);
  const where = vi.fn(() => ({ returning }));
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  return { db: { update } as never, update, set, where, returning };
}

describe('failInterruptedGenerationTasks', () => {
  it('marks pending and running tasks as retryable failures with an explicit reason', async () => {
    const { db, update, set, returning } = createDb([{ id: 'task-1' }, { id: 'task-2' }]);

    await expect(failInterruptedGenerationTasks(db)).resolves.toBe(2);

    expect(update).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        stage: 'failed',
        error: INTERRUPTED_GENERATION_TASK_ERROR,
        finishedAt: expect.any(Date),
        updatedAt: expect.any(Date),
      }),
    );
    expect(returning).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the sweep query fails', async () => {
    const db = {
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              throw new Error('database unavailable');
            },
          }),
        }),
      }),
    } as never;

    await expect(failInterruptedGenerationTasks(db)).resolves.toBe(0);
  });
});

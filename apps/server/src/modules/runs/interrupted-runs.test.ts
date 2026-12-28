import { describe, expect, it, vi } from 'vitest';
import { failInterruptedRuns, INTERRUPTED_RUN_ERROR } from './interrupted-runs';

function createDb(rows: Array<{ id: string }>) {
  const returning = vi.fn(async () => rows);
  const where = vi.fn(() => ({ returning }));
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  return { db: { update } as never, update, set, returning };
}

describe('failInterruptedRuns', () => {
  it('marks orphaned running runs as failed with an explicit reason', async () => {
    const { db, update, set, returning } = createDb([{ id: 'run-1' }]);

    await expect(failInterruptedRuns(db)).resolves.toBe(1);

    expect(update).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        error: INTERRUPTED_RUN_ERROR,
        finishedAt: expect.any(Date),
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

    await expect(failInterruptedRuns(db)).resolves.toBe(0);
  });
});

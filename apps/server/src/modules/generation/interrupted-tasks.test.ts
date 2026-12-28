import { describe, expect, it } from 'vitest';
import { MAX_GENERATION_ATTEMPTS } from './generation-checkpoint';
import {
  INTERRUPTED_GENERATION_TASK_EXHAUSTED_ERROR,
  resumeInterruptedGenerationTasks,
} from './interrupted-tasks';

function createDb(rows: Array<{ id: string; attempts: number }>, selectError?: Error) {
  const sets: Array<Record<string, unknown>> = [];
  return {
    sets,
    db: {
      select: () => ({
        from: () => ({
          where: async () => {
            if (selectError) throw selectError;
            return rows;
          },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          sets.push(values);
          return {
            where: () => ({
              returning: async () => [{ id: `updated-${sets.length}` }],
            }),
          };
        },
      }),
    } as never,
  };
}

describe('resumeInterruptedGenerationTasks', () => {
  it('re-queues interrupted tasks with attempts left and fails exhausted ones', async () => {
    const { db, sets } = createDb([
      { id: 'task-a', attempts: 1 },
      { id: 'task-exhausted', attempts: MAX_GENERATION_ATTEMPTS },
    ]);

    const result = await resumeInterruptedGenerationTasks(db);

    expect(result.resumedIds).toEqual(['task-a']);
    expect(result.failedIds).toEqual(['task-exhausted']);
    expect(sets).toHaveLength(2);
    expect(sets[0]).toMatchObject({
      status: 'pending',
      stage: `resuming 2/${MAX_GENERATION_ATTEMPTS}`,
      error: null,
      finishedAt: null,
    });
    expect(sets[1]).toMatchObject({
      status: 'failed',
      stage: 'failed',
      error: INTERRUPTED_GENERATION_TASK_EXHAUSTED_ERROR,
    });
  });

  it('does not throw when the recovery query fails', async () => {
    const { db } = createDb([], new Error('database unavailable'));

    await expect(resumeInterruptedGenerationTasks(db)).resolves.toEqual({
      resumedIds: [],
      failedIds: [],
    });
  });
});

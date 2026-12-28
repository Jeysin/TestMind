import { and, eq, inArray } from 'drizzle-orm';
import type { DbService } from '../../db/db.service';
import { generationTasks } from '../../db/schema';
import { logger } from '../../logger';
import { MAX_GENERATION_ATTEMPTS } from './generation-checkpoint';

export const INTERRUPTED_GENERATION_TASK_ERROR = '服务重启导致生成任务中断，请重试';
export const INTERRUPTED_GENERATION_TASK_EXHAUSTED_ERROR =
  '服务重启导致任务中断，已达到最大自动重试次数，请手动重试';

export interface InterruptedTaskRecoveryResult {
  resumedIds: string[];
  failedIds: string[];
}

/**
 * Generation tasks run in-process (setImmediate). When the API server restarts or crashes,
 * pending/running tasks can never finish on their own. On startup, automatically re-queue tasks
 * that still have attempts left (their AI checkpoint is preserved), and mark tasks that already
 * exhausted automatic attempts as failed while keeping the checkpoint for manual retry.
 */
export async function resumeInterruptedGenerationTasks(
  db: DbService['db'],
): Promise<InterruptedTaskRecoveryResult> {
  const result: InterruptedTaskRecoveryResult = { resumedIds: [], failedIds: [] };
  try {
    const rows = await db
      .select({ id: generationTasks.id, attempts: generationTasks.attempts })
      .from(generationTasks)
      .where(inArray(generationTasks.status, ['pending', 'running']));

    for (const row of rows) {
      const attempts = Number(row.attempts ?? 0);
      if (attempts >= MAX_GENERATION_ATTEMPTS) {
        const updated = await db
          .update(generationTasks)
          .set({
            status: 'failed',
            stage: 'failed',
            error: INTERRUPTED_GENERATION_TASK_EXHAUSTED_ERROR,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(generationTasks.id, row.id),
              inArray(generationTasks.status, ['pending', 'running']),
            ),
          )
          .returning({ id: generationTasks.id });
        if (updated.length > 0) {
          result.failedIds.push(row.id);
        }
        continue;
      }

      const nextAttempt = attempts + 1;
      const updated = await db
        .update(generationTasks)
        .set({
          status: 'pending',
          stage: `resuming ${nextAttempt}/${MAX_GENERATION_ATTEMPTS}`,
          error: null,
          finishedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(generationTasks.id, row.id),
            inArray(generationTasks.status, ['pending', 'running']),
          ),
        )
        .returning({ id: generationTasks.id });
      if (updated.length > 0) {
        result.resumedIds.push(row.id);
      }
    }

    if (result.resumedIds.length > 0 || result.failedIds.length > 0) {
      logger.warn(
        { resumedTaskIds: result.resumedIds, failedTaskIds: result.failedIds },
        'recovered interrupted generation tasks after restart',
      );
    }
  } catch (error) {
    logger.warn({ err: error }, 'failed to recover interrupted generation tasks');
  }
  return result;
}

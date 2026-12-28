import { inArray } from 'drizzle-orm';
import type { DbService } from '../../db/db.service';
import { generationTasks } from '../../db/schema';
import { logger } from '../../logger';

export const INTERRUPTED_GENERATION_TASK_ERROR = '服务重启导致生成任务中断，请重试';

/**
 * Generation tasks run in-process (setImmediate). When the API server restarts or crashes,
 * tasks left in pending/running can never finish or be picked up again, so sweep them to a
 * retryable failed state on startup instead of letting them appear "running" forever.
 */
export async function failInterruptedGenerationTasks(db: DbService['db']): Promise<number> {
  try {
    const rows = await db
      .update(generationTasks)
      .set({
        status: 'failed',
        stage: 'failed',
        error: INTERRUPTED_GENERATION_TASK_ERROR,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(inArray(generationTasks.status, ['pending', 'running']))
      .returning({ id: generationTasks.id });
    if (rows.length > 0) {
      logger.warn(
        { taskIds: rows.map((row) => row.id) },
        'marked interrupted generation tasks as failed after restart',
      );
    }
    return rows.length;
  } catch (error) {
    logger.warn({ err: error }, 'failed to recover interrupted generation tasks');
    return 0;
  }
}

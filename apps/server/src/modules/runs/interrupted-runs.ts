import { eq } from 'drizzle-orm';
import type { DbService } from '../../db/db.service';
import { testRuns } from '../../db/schema';
import { logger } from '../../logger';

export const INTERRUPTED_RUN_ERROR = '服务重启导致测试运行中断，请重试';

/**
 * Runs execute inside the embedded queue worker. If the server restarts mid-run, the job is
 * lost (or replayed but skipped because the row is no longer queued), leaving the run stuck in
 * running forever. Calls are made only by the worker process at startup, before it starts
 * consuming jobs, so any row still marked running cannot belong to this process anymore.
 */
export async function failInterruptedRuns(db: DbService['db']): Promise<number> {
  try {
    const rows = await db
      .update(testRuns)
      .set({
        status: 'failed',
        error: INTERRUPTED_RUN_ERROR,
        finishedAt: new Date(),
      })
      .where(eq(testRuns.status, 'running'))
      .returning({ id: testRuns.id });
    if (rows.length > 0) {
      logger.warn(
        { runIds: rows.map((row) => row.id) },
        'marked interrupted test runs as failed after restart',
      );
    }
    return rows.length;
  } catch (error) {
    logger.warn({ err: error }, 'failed to recover interrupted test runs');
    return 0;
  }
}

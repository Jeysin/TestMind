import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { QUEUE_NAMES } from '@testmind/shared';
import type { Worker } from 'bullmq';
import { loadConfig } from '../../config';
import { QueueService } from '../../infra/queue/queue.service';
import { logger } from '../../logger';
import { RunsService } from './runs.service';

@Injectable()
export class RunWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    private readonly queue: QueueService,
    private readonly runs: RunsService,
  ) {}

  onModuleInit(): void {
    const config = loadConfig();
    if (
      config.runnerInProcess ||
      process.env.RUNNER_WORKER_DISABLED === 'true' ||
      process.env.PERF_WORKER_ONLY === 'true'
    ) {
      logger.info(
        'api run worker disabled (in-process mode, RUNNER_WORKER_DISABLED=true or PERF_WORKER_ONLY=true)',
      );
      return;
    }
    const concurrency = Number(process.env.RUNNER_WORKER_CONCURRENCY ?? 2);
    this.worker = this.queue.createWorker(
      QUEUE_NAMES.api,
      async (job) => {
        if (job.name !== 'execute-api-run') return;
        const runId = (job.data as { runId?: string }).runId;
        if (!runId) return;
        await this.runs.executeRun(runId);
      },
      Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 2,
    );
    logger.info({ queue: QUEUE_NAMES.api, concurrency }, 'api run worker started');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
  }
}

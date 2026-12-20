import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { QUEUE_NAMES } from '@testmind/shared';
import type { Worker } from 'bullmq';
import { loadConfig } from '../../config';
import { QueueService } from '../../infra/queue/queue.service';
import { logger } from '../../logger';
import { PerfService } from './perf.service';

@Injectable()
export class PerfWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    private readonly queue: QueueService,
    private readonly perf: PerfService,
  ) {}

  onModuleInit(): void {
    if (process.env.PERF_WORKER_DISABLED === 'true') {
      logger.info('perf worker disabled (PERF_WORKER_DISABLED=true)');
      return;
    }
    const config = loadConfig();
    const concurrency = Number.isFinite(config.perfWorkerConcurrency)
      ? Math.max(1, config.perfWorkerConcurrency)
      : 1;
    this.worker = this.queue.createWorker(
      QUEUE_NAMES.perf,
      async (job) => {
        if (job.name !== 'execute-perf-run') return;
        const runId = (job.data as { runId?: string }).runId;
        if (!runId) return;
        await this.perf.executeRun(runId);
      },
      concurrency,
    );
    logger.info({ queue: QUEUE_NAMES.perf, concurrency }, 'perf worker started');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
  }
}

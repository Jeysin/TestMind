import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { QUEUE_NAMES } from '@testmind/shared';
import type { Worker } from 'bullmq';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { QueueService } from '../../infra/queue/queue.service';
import { logger } from '../../logger';
import { failInterruptedRuns } from './interrupted-runs';
import { RunsService } from './runs.service';

@Injectable()
export class RunWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;
  private uiWebWorker?: Worker;
  private uiDesktopWorker?: Worker;

  constructor(
    private readonly queue: QueueService,
    private readonly runs: RunsService,
    private readonly db: DbService,
  ) {}

  async onModuleInit(): Promise<void> {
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
    // Runs execute inside this worker process; anything still "running" is from a previous
    // process that exited mid-run and would otherwise stay running forever.
    await failInterruptedRuns(this.db.db);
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

    if (process.env.UI_WEB_WORKER_DISABLED !== 'true') {
      const uiConcurrency = Number.isFinite(config.uiWebWorkerConcurrency)
        ? Math.max(1, config.uiWebWorkerConcurrency)
        : 1;
      this.uiWebWorker = this.queue.createWorker(
        QUEUE_NAMES.uiWeb,
        async (job) => {
          if (job.name !== 'execute-ui-run') return;
          const runId = (job.data as { runId?: string }).runId;
          if (!runId) return;
          await this.runs.executeRun(runId);
        },
        uiConcurrency,
      );
      logger.info(
        { queue: QUEUE_NAMES.uiWeb, concurrency: uiConcurrency },
        'ui-web worker started',
      );
    } else {
      logger.info('ui-web worker disabled (UI_WEB_WORKER_DISABLED=true)');
    }

    if (process.env.UI_DESKTOP_WORKER_DISABLED !== 'true') {
      const desktopConcurrency = Number.isFinite(config.uiDesktopWorkerConcurrency)
        ? Math.max(1, config.uiDesktopWorkerConcurrency)
        : 1;
      this.uiDesktopWorker = this.queue.createWorker(
        QUEUE_NAMES.uiDesktop,
        async (job) => {
          if (job.name !== 'execute-desktop-ui-run') return;
          const runId = (job.data as { runId?: string }).runId;
          if (!runId) return;
          await this.runs.executeRun(runId);
        },
        desktopConcurrency,
      );
      logger.info(
        { queue: QUEUE_NAMES.uiDesktop, concurrency: desktopConcurrency },
        'ui-desktop worker started',
      );
    } else {
      logger.info('ui-desktop worker disabled (UI_DESKTOP_WORKER_DISABLED=true)');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.uiDesktopWorker?.close().catch(() => undefined);
    await this.uiWebWorker?.close().catch(() => undefined);
    await this.worker?.close().catch(() => undefined);
  }
}

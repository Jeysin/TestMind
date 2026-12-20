import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { QUEUE_NAMES, type QueueName } from '@testmind/shared';
import { createPostgresBackend, type Job, Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { loadConfig } from '../../config';
import { logger } from '../../logger';

export interface AddJobOptions {
  jobId?: string;
  attempts?: number;
  removeOnComplete?: boolean | number;
  removeOnFail?: boolean | number;
}

export type JobProcessor = (job: Job) => Promise<unknown>;

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly config = loadConfig();
  private readonly queues = new Map<string, Queue>();
  private readonly workers = new Map<string, Worker>();
  private redisConnection?: IORedis;

  private getRedisConnection(): IORedis {
    if (!this.redisConnection) {
      const connection = new IORedis(this.config.redisUrl, {
        maxRetriesPerRequest: null,
        lazyConnect: true,
        connectTimeout: 3000,
      });
      connection.on('error', (error) => {
        logger.warn({ err: error, component: 'queue' }, 'redis connection error');
      });
      this.redisConnection = connection;
    }
    return this.redisConnection;
  }

  getQueue(name: QueueName): Queue {
    const existing = this.queues.get(name);
    if (existing) {
      return existing;
    }
    const queue = (this.config.queueBackend === 'postgres'
      ? new Queue(
          name,
          { connection: { connectionString: this.config.databaseUrl, migrate: true } },
          createPostgresBackend,
        )
      : new Queue(name, { connection: this.getRedisConnection() })) as unknown as Queue;
    this.queues.set(name, queue);
    return queue;
  }

  async add(
    name: QueueName,
    jobName: string,
    data: Record<string, unknown>,
    options?: AddJobOptions,
  ) {
    return this.getQueue(name).add(jobName, data, options);
  }

  createWorker(name: QueueName, processor: JobProcessor, concurrency = 1): Worker {
    const key = `${name}:${this.workers.size}`;
    const worker = (this.config.queueBackend === 'postgres'
      ? new Worker(
          name,
          processor,
          {
            connection: { connectionString: this.config.databaseUrl, migrate: true },
            concurrency,
          },
          createPostgresBackend,
        )
      : new Worker(name, processor, {
          connection: this.getRedisConnection(),
          concurrency,
        })) as unknown as Worker;
    worker.on('failed', (job, error) => {
      logger.warn(
        { err: error, queue: name, jobId: job?.id, jobName: job?.name },
        'queue job failed',
      );
    });
    worker.on('error', (error) => {
      logger.warn({ err: error, queue: name }, 'queue worker error');
    });
    this.workers.set(key, worker);
    return worker;
  }

  async healthCheck(): Promise<void> {
    const queue = this.getQueue(QUEUE_NAMES.system);
    await withTimeout(queue.getJobCounts(), 3000, 'queue health check timed out');
  }

  async getJobCounts(): Promise<Record<string, Record<string, number>>> {
    const result: Record<string, Record<string, number>> = {};
    for (const name of Object.values(QUEUE_NAMES)) {
      try {
        const counts = await withTimeout(
          this.getQueue(name).getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
          2000,
          `queue ${name} counts timed out`,
        );
        result[name] = counts as Record<string, number>;
      } catch (error) {
        logger.warn({ err: error, queue: name }, 'failed to collect queue job counts');
      }
    }
    return result;
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([...this.workers.values()].map((worker) => worker.close()));
    this.workers.clear();
    await Promise.allSettled([...this.queues.values()].map((queue) => queue.close()));
    this.queues.clear();
    if (this.redisConnection) {
      await this.redisConnection.quit().catch(() => undefined);
      this.redisConnection = undefined;
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

@Global()
@Module({
  providers: [QueueService],
  exports: [QueueService],
})
export class QueueModule {}

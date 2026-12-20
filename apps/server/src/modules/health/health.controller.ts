import { Controller, Get, Inject, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { APP_NAME, APP_VERSION, PG_SUPPORTED_MAJOR_VERSIONS } from '@testmind/shared';
import type { Response } from 'express';
import { Public } from '../../common/auth.decorators';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { QueueService } from '../../infra/queue/queue.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infra/storage/object-storage';

interface CheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

async function check(name: string, fn: () => Promise<unknown>): Promise<[string, CheckResult]> {
  const startedAt = Date.now();
  try {
    await withTimeout(fn(), 3000, `${name} timed out`);
    return [name, { ok: true, latencyMs: Date.now() - startedAt }];
  } catch (error) {
    return [
      name,
      {
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      },
    ];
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

@ApiTags('health')
@Controller()
export class HealthController {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DbService,
    private readonly queue: QueueService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  @Public()
  @Get('healthz')
  healthz() {
    return {
      status: 'ok',
      service: 'testmind-server',
      name: APP_NAME,
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
    };
  }

  @Public()
  @Get('readyz')
  async readyz(@Res({ passthrough: true }) response: Response) {
    const entries = await Promise.all([
      check('database', () => this.db.ping()),
      check('objectStorage', () => this.storage.healthCheck()),
      check('queue', () => this.queue.healthCheck()),
    ]);
    const checks = Object.fromEntries(entries) as Record<string, CheckResult>;
    const allOk = Object.values(checks).every((item) => item.ok);
    if (!allOk) {
      response.status(503);
    }
    return {
      status: allOk ? 'ok' : 'degraded',
      checks,
      queueBackend: this.config.queueBackend,
      supportedPostgresMajorVersions: [...PG_SUPPORTED_MAJOR_VERSIONS],
      timestamp: new Date().toISOString(),
    };
  }
}

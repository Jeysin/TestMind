import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { logger } from './logger';

async function bootstrap(): Promise<void> {
  // Standalone perf worker: only consumes the `perf` queue, no HTTP server or API/run workers.
  process.env.PERF_WORKER_ONLY = 'true';
  process.env.RUNNER_WORKER_DISABLED = 'true';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  app.enableShutdownHooks();
  logger.info('testmind standalone perf worker started');
}

void bootstrap();

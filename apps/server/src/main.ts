import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { APP_VERSION } from '@testmind/shared';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { loadConfig } from './config';
import { runMigrations } from './db/migrate';
import { logger } from './logger';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  if (config.autoMigrate) {
    try {
      await runMigrations(config.databaseUrl);
      logger.info('database migrations applied');
    } catch (error) {
      logger.warn({ err: error }, 'database migrations failed at startup; continuing');
    }
  }

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
    rawBody: true,
  });
  app.setGlobalPrefix('api');
  app.enableCors({
    origin: true,
    credentials: true,
    exposedHeaders: ['content-disposition'],
  });
  app.useGlobalFilters(new AllExceptionsFilter());

  const swaggerConfig = new DocumentBuilder()
    .setTitle('TestMind API')
    .setDescription('TestMind open-source AI-native test asset platform API')
    .setVersion(APP_VERSION)
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/openapi.json' });

  await app.listen(config.port, '0.0.0.0');
  logger.info({ port: config.port }, 'testmind server listening');
}

void bootstrap();

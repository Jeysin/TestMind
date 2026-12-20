import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { APP_VERSION } from '@testmind/shared';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { loadConfig } from './config';
import { runMigrations } from './db/migrate';
import { logger } from './logger';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  if (config.nodeEnv === 'production') {
    if (config.jwtSecret.includes('change-me')) {
      logger.warn('JWT_SECRET is using the development default; set a strong secret in production');
    }
    if (config.masterKey.includes('change-me')) {
      logger.warn(
        'SECRET_MASTER_KEY is using the development default; set a strong secret in production',
      );
    }
  }

  if (config.autoMigrate) {
    try {
      await runMigrations(config.databaseUrl);
      logger.info('database migrations applied');
    } catch (error) {
      logger.warn({ err: error }, 'database migrations failed at startup; continuing');
    }
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log'],
    rawBody: true,
  });
  app.useBodyParser('json', { limit: config.bodyLimit });
  app.useBodyParser('urlencoded', { limit: config.bodyLimit, extended: true });
  app.setGlobalPrefix('api');
  app.enableCors({
    origin:
      config.corsOrigins.length > 0
        ? config.corsOrigins
        : config.nodeEnv === 'production'
          ? false
          : true,
    credentials: true,
    exposedHeaders: ['content-disposition', 'x-request-id'],
  });
  const expressInstance = app.getHttpAdapter().getInstance() as {
    disable?: (name: string) => void;
  };
  expressInstance.disable?.('x-powered-by');
  app.use(
    (
      _request: unknown,
      response: {
        setHeader: (name: string, value: string) => void;
      },
      next: () => void,
    ) => {
      response.setHeader('x-content-type-options', 'nosniff');
      response.setHeader('x-frame-options', 'DENY');
      response.setHeader('referrer-policy', 'no-referrer');
      response.setHeader('permissions-policy', 'geolocation=(), microphone=(), camera=()');
      next();
    },
  );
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
  logger.info({ port: config.port, nodeEnv: config.nodeEnv }, 'testmind server listening');
}

void bootstrap();

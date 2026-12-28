import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LOCALE, resolveLocale, type SupportedLocale } from '@testmind/shared';

export interface StorageConfig {
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
  forcePathStyle: boolean;
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  corsOrigins: string[];
  metricsToken: string;
  bodyLimit: string;
  databaseUrl: string;
  jwtSecret: string;
  accessTokenTtl: string;
  refreshTokenTtlDays: number;
  masterKey: string;
  storage: StorageConfig;
  redisUrl: string;
  queueBackend: 'valkey' | 'postgres';
  logLevel: string;
  autoMigrate: boolean;
  ssrfAllowPrivateNetwork: boolean;
  runnerTimeoutMs: number;
  runnerInProcess: boolean;
  k6Bin: string;
  perfMaxVus: number;
  perfMaxDurationSec: number;
  perfWorkerConcurrency: number;
  perfInProcess: boolean;
  perfBaselineTolerance: number;
  uiHealAutoApply: 'manual' | 'high_confidence';
  uiHealConfidenceThreshold: number;
  uiFlakyHealThreshold: number;
  uiMaintenanceHealThreshold: number;
  uiCaseTimeoutMs: number;
  uiStepTimeoutMs: number;
  uiRecordVideo: boolean;
  uiTrace: boolean;
  uiWebWorkerConcurrency: number;
  uiDesktopWorkerConcurrency: number;
  windowsAgentUrl: string;
  windowsAgentToken: string;
  electronPath: string;
  /** Instance-wide fallback language for UI and project content. */
  defaultLocale: SupportedLocale;
  /** Dependency isolation: in-process stub gateway port (0 disables the listener). */
  isolationGatewayPort: number;
  /** Directory holding the local test CA and per-session runtime workspaces. */
  isolationCaDir: string;
  /** Image used to run the standalone stub gateway container for managed environments. */
  isolationGatewayImage: string;
  /** Optional override for the built stub-gateway dist/bin directory on the host. */
  isolationGatewayDistDir: string;
  /** Max time to wait for a managed environment to become ready. */
  isolationStartTimeoutSec: number;
  /** Public base URL used when rendering stub endpoint overrides (optional). */
  isolationPublicUrl: string;
}

export function getDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const user = process.env.POSTGRES_USER ?? process.env.PGUSER ?? 'testmind';
  const password = process.env.POSTGRES_PASSWORD ?? process.env.PGPASSWORD ?? 'testmind';
  const host = process.env.PGHOST ?? 'localhost';
  const port = process.env.POSTGRES_PORT ?? process.env.PGPORT ?? '5432';
  const database = process.env.POSTGRES_DB ?? process.env.PGDATABASE ?? 'testmind';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT ?? 3000),
    nodeEnv: process.env.NODE_ENV ?? 'development',
    corsOrigins: (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    metricsToken: process.env.METRICS_TOKEN ?? '',
    bodyLimit: process.env.BODY_LIMIT ?? '5mb',
    databaseUrl: getDatabaseUrl(),
    jwtSecret: process.env.JWT_SECRET ?? 'testmind-dev-jwt-secret-change-me',
    accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
    refreshTokenTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7),
    masterKey: process.env.SECRET_MASTER_KEY ?? 'testmind-dev-master-key-change-me',
    storage: {
      endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
      region: process.env.S3_REGION ?? 'us-east-1',
      accessKey: process.env.S3_ACCESS_KEY ?? process.env.RUSTFS_ACCESS_KEY ?? 'rustfsadmin',
      secretKey: process.env.S3_SECRET_KEY ?? process.env.RUSTFS_SECRET_KEY ?? 'rustfsadmin',
      bucket: process.env.S3_BUCKET ?? 'testmind',
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    },
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    queueBackend: process.env.QUEUE_BACKEND === 'postgres' ? 'postgres' : 'valkey',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    autoMigrate: process.env.AUTO_MIGRATE !== 'false',
    ssrfAllowPrivateNetwork: process.env.SSRF_ALLOW_PRIVATE_NETWORK === 'true',
    runnerTimeoutMs: Number(process.env.RUNNER_TIMEOUT_MS ?? 15000),
    runnerInProcess: process.env.RUNNER_INPROCESS === 'true',
    k6Bin: process.env.K6_BIN ?? 'k6',
    perfMaxVus: Number(process.env.PERF_MAX_VUS ?? 100),
    perfMaxDurationSec: Number(process.env.PERF_MAX_DURATION_SEC ?? 600),
    perfWorkerConcurrency: Number(process.env.PERF_WORKER_CONCURRENCY ?? 1),
    perfInProcess: process.env.PERF_INPROCESS === 'true',
    perfBaselineTolerance: Number(process.env.PERF_BASELINE_TOLERANCE ?? 0.1),
    uiHealAutoApply:
      process.env.UI_HEAL_AUTO_APPLY === 'high_confidence' ? 'high_confidence' : 'manual',
    uiHealConfidenceThreshold: Number(process.env.UI_HEAL_CONFIDENCE_THRESHOLD ?? 0.8),
    uiFlakyHealThreshold: Number(process.env.UI_FLAKY_HEAL_THRESHOLD ?? 2),
    uiMaintenanceHealThreshold: Number(process.env.UI_MAINTENANCE_HEAL_THRESHOLD ?? 3),
    uiCaseTimeoutMs: Number(process.env.UI_CASE_TIMEOUT_MS ?? 45000),
    uiStepTimeoutMs: Number(process.env.UI_STEP_TIMEOUT_MS ?? 10000),
    uiRecordVideo: process.env.UI_RECORD_VIDEO !== 'false',
    uiTrace: process.env.UI_TRACE !== 'false',
    uiWebWorkerConcurrency: Number(process.env.UI_WEB_WORKER_CONCURRENCY ?? 1),
    uiDesktopWorkerConcurrency: Number(process.env.UI_DESKTOP_WORKER_CONCURRENCY ?? 1),
    windowsAgentUrl: process.env.WINDOWS_AGENT_URL ?? 'http://127.0.0.1:8765',
    windowsAgentToken: process.env.WINDOWS_AGENT_TOKEN ?? '',
    electronPath: process.env.ELECTRON_PATH ?? '',
    defaultLocale: resolveLocale(process.env.INSTANCE_DEFAULT_LOCALE, DEFAULT_LOCALE),
    isolationGatewayPort: Number.isFinite(Number(process.env.ISOLATION_GATEWAY_PORT))
      ? Number(process.env.ISOLATION_GATEWAY_PORT)
      : 18085,
    isolationCaDir: process.env.ISOLATION_CA_DIR ?? join(tmpdir(), 'testmind-isolation'),
    isolationGatewayImage: process.env.ISOLATION_GATEWAY_IMAGE ?? 'node:22-alpine',
    isolationGatewayDistDir: process.env.ISOLATION_GATEWAY_DIST_DIR ?? '',
    isolationStartTimeoutSec: Number(process.env.ISOLATION_START_TIMEOUT_SEC ?? 60),
    isolationPublicUrl: (process.env.ISOLATION_PUBLIC_URL ?? '').replace(/\/$/, ''),
  };
}

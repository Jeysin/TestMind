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
  };
}

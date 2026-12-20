#!/usr/bin/env node
/**
 * M0 infrastructure verification script.
 *
 * Verifies connectivity to:
 * 1) PostgreSQL (16/17/18/19 supported; 18 recommended; no startup version rejection)
 * 2) RustFS via S3-compatible API (put/get/delete object)
 * 3) Valkey/Redis + BullMQ 6 queue (and optionally BullMQ PostgreSQL backend)
 *
 * Configuration is read from environment variables or deploy/.env.
 * Run: pnpm verify:infra
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPostgresBackend, Queue } from 'bullmq';
import IORedis from 'ioredis';
import pg from 'pg';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = resolve(ROOT, 'deploy/.env');

if (existsSync(ENV_PATH) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(ENV_PATH);
  } catch {
    // Ignore parse errors and fall back to process environment.
  }
}

const SUPPORTED_PG_MAJOR = [16, 17, 18, 19];
const results = {
  postgres: { ok: false },
  rustfs: { ok: false },
  queue: { ok: false },
  queuePostgres: { ok: false },
};

function resolveDatabaseUrl() {
  return (
    process.env.DATABASE_URL ??
    `postgres://${process.env.POSTGRES_USER ?? 'testmind'}:${process.env.POSTGRES_PASSWORD ?? 'testmind'}@${process.env.PGHOST ?? 'localhost'}:${process.env.POSTGRES_PORT ?? '5432'}/${process.env.POSTGRES_DB ?? 'testmind'}`
  );
}

function log(message) {
  console.log(`[verify:infra] ${message}`);
}

function formatError(error) {
  if (!error) return 'unknown error';
  const parts = [error.code, error.name, error.message].filter(Boolean);
  return parts.length > 0 ? parts.join(': ') : String(error);
}

async function verifyPostgres() {
  const databaseUrl = resolveDatabaseUrl();

  const client = new pg.Client({
    connectionString: databaseUrl,
    ssl:
      process.env.PGSSLMODE && process.env.PGSSLMODE !== 'disable'
        ? { rejectUnauthorized: false }
        : undefined,
    connectionTimeoutMillis: 5000,
  });

  try {
    await client.connect();
    const versionResult = await client.query('SELECT version() AS version');
    const version = versionResult.rows[0].version;
    const major = Number(/PostgreSQL (\d+)/.exec(version)?.[1]);
    const supported = SUPPORTED_PG_MAJOR.includes(major);

    // Intentionally do NOT reject based on version: PostgreSQL 16-19 must connect normally.
    if (!supported) {
      log(`PostgreSQL major version ${major} is outside the tested range 16-19 (still connected).`);
    }

    results.postgres = {
      ok: true,
      major,
      supported,
      version: String(version).split(' ').slice(0, 2).join(' '),
    };
    log(`PostgreSQL connected: ${results.postgres.version} (major=${major})`);
  } catch (error) {
    results.postgres = { ok: false, error: formatError(error) };
    log(`PostgreSQL failed: ${formatError(error)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

async function verifyRustfs() {
  const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9000';
  const bucket = process.env.S3_BUCKET ?? 'testmind';
  const accessKeyId = process.env.S3_ACCESS_KEY ?? process.env.RUSTFS_ACCESS_KEY ?? 'rustfsadmin';
  const secretAccessKey =
    process.env.S3_SECRET_KEY ?? process.env.RUSTFS_SECRET_KEY ?? 'rustfsadmin';

  const s3 = new S3Client({
    endpoint,
    region: process.env.S3_REGION ?? 'us-east-1',
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  try {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      log(`Created bucket "${bucket}"`);
    }

    const key = `verify/${Date.now()}-${Math.random().toString(36).slice(2)}.txt`;
    const content = `testmind-rustfs-verify-${new Date().toISOString()}`;
    await s3.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: content, ContentType: 'text/plain' }),
    );
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const received = await object.Body.transformToString();
    if (received !== content) {
      throw new Error('object content mismatch after put/get');
    }
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));

    results.rustfs = { ok: true, endpoint, bucket, operation: 'put/get/delete' };
    log(`RustFS (S3 API) verified at ${endpoint} (bucket=${bucket})`);
  } catch (error) {
    results.rustfs = { ok: false, endpoint, error: formatError(error) };
    log(`RustFS failed at ${endpoint}: ${formatError(error)}`);
  }
}

async function verifyValkeyAndQueue() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  let connection;
  let queue;

  try {
    connection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
      connectTimeout: 5000,
    });
    connection.on('error', () => {});
    await connection.connect();
    const pong = await connection.ping();
    if (pong !== 'PONG') {
      throw new Error(`unexpected PING response: ${pong}`);
    }

    queue = new Queue('testmind-infra-check', { connection });
    const job = await queue.add('ping', { at: Date.now() });
    const state = await job.getState();
    await job.remove();

    results.queue = {
      ok: true,
      backend: 'valkey/redis',
      redisUrl,
      bullmqJobState: state,
    };
    log(`Valkey/Redis connected and BullMQ 6 queue job verified (state=${state})`);
  } catch (error) {
    results.queue = { ok: false, backend: 'valkey/redis', error: formatError(error) };
    log(`Valkey/Redis or BullMQ failed: ${formatError(error)}`);
  } finally {
    if (queue) await queue.close().catch(() => {});
    if (connection) await connection.quit().catch(() => {});
  }
}

async function verifyBullMqPostgres() {
  const databaseUrl = resolveDatabaseUrl();
  let queue;

  try {
    queue = new Queue(
      'testmind-infra-check-pg',
      { connection: { connectionString: databaseUrl, migrate: true } },
      createPostgresBackend,
    );
    await queue.waitUntilReady();
    const job = await queue.add('ping', { at: Date.now() });
    const state = await job.getState();
    await job.remove();

    results.queuePostgres = { ok: true, backend: 'postgres', bullmqJobState: state };
    log(`BullMQ 6 PostgreSQL backend verified (state=${state})`);
  } catch (error) {
    results.queuePostgres = { ok: false, backend: 'postgres', error: formatError(error) };
    log(`BullMQ 6 PostgreSQL backend failed: ${formatError(error)}`);
  } finally {
    if (queue) await queue.close().catch(() => {});
  }
}

async function main() {
  await verifyPostgres();
  await verifyRustfs();
  await verifyValkeyAndQueue();
  await verifyBullMqPostgres();

  const allOk =
    results.postgres.ok && results.rustfs.ok && results.queue.ok && results.queuePostgres.ok;
  console.log(`\n[verify:infra] summary: ${JSON.stringify(results, null, 2)}`);

  if (!allOk) {
    console.error(
      '[verify:infra] one or more checks failed. Start infrastructure with:\n' +
        '  docker compose -f deploy/docker-compose.yml up -d postgres rustfs valkey\n' +
        'or configure external PostgreSQL (16-19) / RustFS / Valkey via deploy/.env',
    );
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[verify:infra] unexpected error:', error);
  process.exitCode = 1;
});

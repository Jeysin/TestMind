#!/usr/bin/env node
/**
 * PostgreSQL compatibility check used by the CI matrix (16 / 17 / 18 / 19).
 * - Connects regardless of major version (no startup version rejection).
 * - Applies all Drizzle migrations against the target database.
 * - Verifies the expected schema tables exist after migration.
 *
 * Requires: built server (`pnpm --filter @testmind/server... build`) so
 * apps/server/dist/db/migrate-cli.js is available. Set SKIP_MIGRATIONS=1 to only check connectivity.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SUPPORTED = [16, 17, 18, 19];
const REQUIRED_TABLES = [
  'users',
  'refresh_tokens',
  'api_tokens',
  'projects',
  'project_members',
  'environments',
  'secrets',
  'model_configs',
  'audit_logs',
  'system_models',
  'api_endpoints',
  'business_flows',
  'test_plans',
  'test_cases',
  'test_case_versions',
  'test_suites',
  'test_data_sets',
  'test_runs',
  'test_results',
  'defects',
  'defect_activities',
  'defect_links',
  'change_events',
  'update_proposals',
  'perf_scenarios',
  'perf_runs',
  'perf_baselines',
  'ui_heal_events',
  'ui_heal_proposals',
  'generation_tasks',
  'ai_call_logs',
];

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('[verify:pg] DATABASE_URL is required');
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl });
try {
  await client.connect();
  const versionResult = await client.query('SELECT version() AS version');
  const version = String(versionResult.rows[0]?.version ?? '');
  const major = Number(/PostgreSQL (\d+)/.exec(version)?.[1]);
  const expected = process.env.EXPECTED_PG_MAJOR
    ? Number(process.env.EXPECTED_PG_MAJOR)
    : undefined;
  console.log(
    `[verify:pg] connected: PostgreSQL major=${major} (${version.split(' ').slice(0, 2).join(' ')})`,
  );
  if (!SUPPORTED.includes(major)) {
    console.warn(
      `[verify:pg] major ${major} is outside the tested range 16-19 (connection still allowed)`,
    );
  }
  if (expected !== undefined && major !== expected) {
    throw new Error(`expected PostgreSQL major ${expected}, got ${major}`);
  }

  if (process.env.SKIP_MIGRATIONS !== '1') {
    const migrateCli = resolve(ROOT, 'apps/server/dist/db/migrate-cli.js');
    if (!existsSync(migrateCli)) {
      throw new Error(
        'apps/server/dist/db/migrate-cli.js not found; run `pnpm --filter @testmind/server... build` first',
      );
    }
    console.log('[verify:pg] applying Drizzle migrations...');
    execFileSync(process.execPath, [migrateCli], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'inherit',
    });

    const tablesResult = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    const existing = new Set(tablesResult.rows.map((row) => String(row.table_name)));
    const missing = REQUIRED_TABLES.filter((name) => !existing.has(name));
    if (missing.length > 0) {
      throw new Error(`missing tables after migration: ${missing.join(', ')}`);
    }
    console.log(`[verify:pg] schema ok (${REQUIRED_TABLES.length} required tables present)`);
  }

  console.log('[verify:pg] OK');
} catch (error) {
  console.error('[verify:pg] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}

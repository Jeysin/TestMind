#!/usr/bin/env node
/**
 * PostgreSQL compatibility check used by the CI matrix (16 / 17 / 18 / 19).
 * Connects normally regardless of major version; no startup version rejection.
 */
import pg from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('[verify:pg] DATABASE_URL is required');
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl });
try {
  await client.connect();
  const result = await client.query('SELECT version() AS version');
  const version = String(result.rows[0]?.version ?? '');
  const major = Number(/PostgreSQL (\d+)/.exec(version)?.[1]);
  const expected = process.env.EXPECTED_PG_MAJOR
    ? Number(process.env.EXPECTED_PG_MAJOR)
    : undefined;
  console.log(
    `[verify:pg] connected: PostgreSQL major=${major} (${version.split(' ').slice(0, 2).join(' ')})`,
  );
  if (![16, 17, 18, 19].includes(major)) {
    console.warn(
      `[verify:pg] major ${major} is outside the tested range 16-19 (connection still allowed)`,
    );
  }
  if (expected !== undefined && major !== expected) {
    throw new Error(`expected PostgreSQL major ${expected}, got ${major}`);
  }
  console.log('[verify:pg] OK');
} catch (error) {
  console.error('[verify:pg] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}

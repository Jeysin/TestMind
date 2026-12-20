#!/usr/bin/env node
/**
 * Dependency license inventory & compliance check.
 * - Uses `pnpm licenses list --json` (offline, reads installed packages).
 * - Fails on strong-copyleft / source-available licenses (AGPL/GPL/SSPL/BUSL/Commons Clause) and unknown licenses.
 * - Warns on weak-copyleft licenses (MPL/LGPL/EPL) for manual review.
 * - Verifies NOTICE contains the k6 AGPL-3.0 statement (k6 is invoked as a separate process, not bundled).
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Zlib',
  'MIT OR Apache-2.0',
  'Apache-2.0 OR MIT',
]);

const REVIEW = /^(MPL-2\.0|LGPL-|EPL-|CC-BY-|Artistic-2\.0)/i;
const FORBIDDEN = /(AGPL|GPL-|SSPL|BUSL|Commons-Clause|Elastic-2\.0)/i;

function classify(license) {
  const normalized = license.trim();
  if (ALLOWED.has(normalized)) return 'allowed';
  if (FORBIDDEN.test(normalized)) return 'forbidden';
  if (REVIEW.test(normalized)) return 'review';
  if (normalized.includes(' OR ')) {
    const parts = normalized.split(' OR ').map((item) => item.trim());
    if (parts.every((part) => classify(part) !== 'forbidden')) return 'allowed';
  }
  return 'unknown';
}

function main() {
  let raw;
  try {
    raw = execSync('pnpm licenses list --json', {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    console.error(
      '[verify:licenses] failed to run `pnpm licenses list --json`:',
      error instanceof Error ? error.message : error,
    );
    process.exitCode = 1;
    return;
  }

  const groups = JSON.parse(raw);
  const summary = { allowed: 0, review: 0, forbidden: 0, unknown: 0 };
  const packages = [];
  const findings = { forbidden: [], review: [], unknown: [] };

  for (const [license, entries] of Object.entries(groups)) {
    const level = classify(license);
    for (const entry of entries) {
      const name = entry.name ?? 'unknown';
      const versions = Array.isArray(entry.versions) ? entry.versions.join(', ') : '';
      packages.push({ name, versions, license, level });
      summary[level] += 1;
      if (level !== 'allowed') {
        findings[level].push({ name, versions, license });
      }
    }
  }

  const noticePath = resolve(ROOT, 'NOTICE');
  const noticeOk =
    existsSync(noticePath) &&
    /AGPL-3\.0/.test(readFileSync(noticePath, 'utf8')) &&
    /k6/i.test(readFileSync(noticePath, 'utf8'));

  const report = {
    generatedAt: new Date().toISOString(),
    totalPackages: packages.length,
    summary,
    findings,
    noticeOk,
    packages: packages.sort((a, b) => a.name.localeCompare(b.name)),
  };
  const artifactDir = resolve(ROOT, '.artifacts');
  if (!existsSync(artifactDir)) mkdirSync(artifactDir, { recursive: true });
  writeFileSync(resolve(artifactDir, 'licenses-report.json'), JSON.stringify(report, null, 2));

  console.log(
    `[verify:licenses] ${packages.length} packages: allowed=${summary.allowed}, review=${summary.review}, forbidden=${summary.forbidden}, unknown=${summary.unknown}`,
  );
  if (findings.review.length > 0) {
    console.warn('[verify:licenses] weak-copyleft packages requiring review:');
    for (const item of findings.review) {
      console.warn(`  - ${item.name}@${item.versions} (${item.license})`);
    }
  }
  if (findings.forbidden.length > 0) {
    console.error('[verify:licenses] forbidden licenses detected:');
    for (const item of findings.forbidden) {
      console.error(`  - ${item.name}@${item.versions} (${item.license})`);
    }
  }
  if (findings.unknown.length > 0) {
    console.error('[verify:licenses] unknown licenses detected:');
    for (const item of findings.unknown) {
      console.error(`  - ${item.name}@${item.versions} (${item.license})`);
    }
  }
  if (!noticeOk) {
    console.error('[verify:licenses] NOTICE is missing the k6 AGPL-3.0 compliance statement');
  }
  if (findings.forbidden.length > 0 || findings.unknown.length > 0 || !noticeOk) {
    process.exitCode = 1;
    return;
  }
  console.log('[verify:licenses] OK (report written to .artifacts/licenses-report.json)');
}

main();

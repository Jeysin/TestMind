#!/usr/bin/env node
/**
 * M5 golden evaluation: OpenAPI diff + impact classification accuracy against a manually labeled set.
 *
 * Usage: node scripts/eval-m5-impact.mjs
 * Report: .artifacts/eval/m5-report.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const core = require(resolve(ROOT, 'packages/core/dist/index.js'));

function main() {
  const golden = JSON.parse(
    readFileSync(resolve(ROOT, 'examples/golden/m5-change-set.json'), 'utf8'),
  );
  const diff = core.diffSystemModels(golden.before, golden.after);
  const expectedMap = new Map(golden.expected.map((item) => [item.caseId, item.category]));
  const results = [];
  let correct = 0;
  for (const testCase of golden.cases) {
    const result = core.classifyCaseImpact(testCase, diff.changes);
    const actual = result.category ?? 'unaffected';
    const expected = expectedMap.get(testCase.id);
    const matched = actual === expected;
    if (matched) correct += 1;
    results.push({
      caseId: testCase.id,
      name: testCase.name,
      expected,
      actual,
      matched,
      confidence: result.confidence,
      reasons: result.reasons,
      needsReview: result.needsReview,
    });
  }
  const gaps = core.deriveCoverageGaps(diff.changes);
  const gapMatched = gaps.length === golden.expectedCoverageGaps;
  const total = golden.expected.length;
  const accuracy = total > 0 ? Number((correct / total).toFixed(4)) : 1;
  const report = {
    generatedAt: new Date().toISOString(),
    name: golden.name,
    description: golden.description,
    changeSummary: diff.summary,
    endpoints: diff.endpoints,
    coverageGaps: gaps,
    total,
    correct,
    accuracy,
    gapMatched,
    mismatches: results.filter((item) => !item.matched),
    results,
  };
  const reportDir = resolve(ROOT, '.artifacts/eval');
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(resolve(reportDir, 'm5-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    `[eval:m5] ${golden.name}: changes=${diff.summary.total} (breaking=${diff.summary.breaking}) coverageGaps=${gaps.length} accuracy=${(accuracy * 100).toFixed(1)}% (${correct}/${total})`,
  );
  for (const mismatch of report.mismatches) {
    console.log(
      `[eval:m5] MISMATCH ${mismatch.caseId}: expected=${mismatch.expected} actual=${mismatch.actual}`,
    );
  }
  console.log(`[eval:m5] report: ${resolve(reportDir, 'm5-report.json')}`);
  if (!gapMatched) {
    console.error(
      `[eval:m5] coverage gap mismatch: expected ${golden.expectedCoverageGaps}, got ${gaps.length}`,
    );
    process.exitCode = 1;
  }
  if (correct !== total) {
    process.exitCode = 1;
  }
}

main();

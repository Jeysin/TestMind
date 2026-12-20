#!/usr/bin/env node
/**
 * AI generation pipeline verification (M9):
 * OpenAPI -> fixture/current generator -> static validation -> dedupe -> coverage
 * -> sandbox execution (server sandbox runner) -> golden set check.
 *
 * Uses the deterministic fixture generator (no API key required). Real API models are
 * configured in the console (设置 → 模型配置) and associated with a project.
 * Requires built packages (`pnpm build`).
 * Report: examples/golden/eval-report.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN_PATH = resolve(ROOT, 'examples/golden/eval-set.json');
const REPORT_PATH = resolve(ROOT, 'examples/golden/eval-report.json');

let core;
let ai;
let runCasesInSandbox;
try {
  core = require(resolve(ROOT, 'packages/core/dist/index.js'));
  ai = require(resolve(ROOT, 'packages/ai/dist/index.js'));
  ({ runCasesInSandbox } = require(
    resolve(ROOT, 'apps/server/dist/modules/generation/sandbox-runner.js'),
  ));
} catch (error) {
  console.error(
    '[verify:ai] failed to load built packages; run `pnpm build` first:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

async function main() {
  const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
  const report = {
    generatedAt: new Date().toISOString(),
    mode: 'deterministic-fixture',
    promptVersions: ai.PROMPT_VERSIONS,
    specs: [],
    summary: {
      totalCases: 0,
      totalExecuted: 0,
      totalPassed: 0,
      averageCoverage: 0,
      passRate: 0,
    },
  };
  let goldenFailed = false;

  for (const entry of golden.specs) {
    const specContent = readFileSync(resolve(ROOT, entry.spec), 'utf8');
    const model = core.parseOpenApiDocument(specContent);
    const modelLike = {
      title: model.title,
      version: model.version,
      summary: model.summary,
      riskProfile: model.riskProfile,
      schemas: model.schemas,
      endpoints: model.endpoints,
      flows: model.flows,
    };

    const generated = ai.generateFixtureApiCases(modelLike);
    ai.generateFixtureTestPlan(modelLike);

    const valid = [];
    const invalid = [];
    for (const testCase of generated) {
      const validation = core.validateApiCase(testCase, model.endpoints);
      if (validation.valid) valid.push({ testCase, validation });
      else invalid.push({ title: testCase.title, errors: validation.errors });
    }
    const { unique, duplicates } = core.dedupeGeneratedCases(valid.map((item) => item.testCase));
    const coverage = core.computeCoverage(unique, model.endpoints);
    const sandbox = await runCasesInSandbox(modelLike, unique);
    const failures = [];
    let passed = 0;
    for (const testCase of unique) {
      const result = sandbox.get(core.caseSignature(testCase));
      if (result?.passed) passed += 1;
      else
        failures.push({
          case: testCase.title,
          passed: false,
          status: result?.status ?? null,
          reason: result?.reason ?? 'not executed',
        });
    }
    const scenarios = [...new Set(unique.map((item) => item.scenario))].sort();
    const expectedScenarios = [...(entry.expectedScenarios ?? [])].sort();
    const scenarioCovered = expectedScenarios.every((item) => scenarios.includes(item));
    const goldenPass =
      unique.length >= entry.minCases &&
      coverage.ratio >= entry.expectedCoverage &&
      scenarioCovered &&
      failures.length === 0;

    if (!goldenPass) goldenFailed = true;

    const distribution = {};
    for (const item of valid) {
      const key = String(item.validation.assertionStrength);
      distribution[key] = (distribution[key] ?? 0) + 1;
    }

    report.specs.push({
      name: entry.name,
      spec: entry.spec,
      endpoints: model.endpoints.length,
      generatedCases: generated.length,
      invalidCases: invalid.length,
      dedupedCases: unique.length,
      duplicateCases: duplicates.length,
      coverage: coverage.ratio,
      scenarios,
      assertionStrength: { distribution },
      execution: { total: unique.length, passed, failed: unique.length - passed },
      failures: failures.slice(0, 10),
      golden: { ...entry, scenarioCovered, passed: goldenPass },
    });
    report.summary.totalCases += unique.length;
    report.summary.totalExecuted += unique.length;
    report.summary.totalPassed += passed;

    console.log(
      `[verify:ai] ${entry.name}: endpoints=${model.endpoints.length} cases=${unique.length} ` +
        `coverage=${(coverage.ratio * 100).toFixed(0)}% executed=${passed}/${unique.length} ` +
        `scenarios=${scenarios.join('/')} golden=${goldenPass ? 'PASS' : 'FAIL'}`,
    );
  }

  const count = report.specs.length || 1;
  report.summary.averageCoverage =
    report.specs.reduce((sum, item) => sum + item.coverage, 0) / count;
  report.summary.passRate =
    report.summary.totalExecuted === 0
      ? 0
      : report.summary.totalPassed / report.summary.totalExecuted;

  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(
    `[verify:ai] mode=${report.mode} totalCases=${report.summary.totalCases} ` +
      `passRate=${(report.summary.passRate * 100).toFixed(0)}% avgCoverage=${(report.summary.averageCoverage * 100).toFixed(0)}% ` +
      `report=${REPORT_PATH}`,
  );

  if (goldenFailed) {
    console.error('[verify:ai] golden evaluation failed');
    process.exitCode = 1;
  } else {
    console.log('[verify:ai] golden evaluation passed');
  }
}

main().catch((error) => {
  console.error('[verify:ai] failed:', error);
  process.exitCode = 1;
});

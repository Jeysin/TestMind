#!/usr/bin/env node
/**
 * M2 golden evaluation: runs the generation + validation pipeline against the golden set
 * and records metrics (valid rate, adoption rate, duplicate rate, assertion strength distribution).
 *
 * Usage: node scripts/eval-ai-generation.mjs
 * Report: .artifacts/eval/m2-report.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const core = require(resolve(ROOT, 'packages/core/dist/index.js'));
const ai = require(resolve(ROOT, 'packages/ai/dist/index.js'));

function main() {
  const golden = JSON.parse(readFileSync(resolve(ROOT, 'examples/golden/eval-set.json'), 'utf8'));
  const report = {
    generatedAt: new Date().toISOString(),
    mode: 'deterministic-fixture',
    promptVersions: ai.PROMPT_VERSIONS,
    specs: [],
    summary: {
      generated: 0,
      valid: 0,
      duplicates: 0,
      adopted: 0,
      validRate: 0,
      adoptionRate: 0,
      duplicateRate: 0,
      averageCoverage: 0,
      assertionStrengthDistribution: {},
    },
  };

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
    const plan = ai.generateFixtureTestPlan(modelLike);

    const valid = [];
    const invalid = [];
    for (const testCase of generated) {
      const validation = core.validateApiCase(testCase, model.endpoints);
      if (validation.valid) valid.push({ testCase, validation });
      else invalid.push({ title: testCase.title, errors: validation.errors });
    }
    const { unique, duplicates } = core.dedupeGeneratedCases(valid.map((item) => item.testCase));
    const coverage = core.computeCoverage(unique, model.endpoints);
    const distribution = {};
    for (const item of valid) {
      const key = String(item.validation.assertionStrength);
      distribution[key] = (distribution[key] ?? 0) + 1;
    }

    const specReport = {
      name: entry.name,
      endpoints: model.endpoints.length,
      planEndpoints: plan.scope.endpoints.length,
      generated: generated.length,
      valid: valid.length,
      invalid: invalid.length,
      unique: unique.length,
      duplicates: duplicates.length,
      validRate: valid.length / generated.length,
      adoptionRate: unique.length / generated.length,
      duplicateRate: duplicates.length / generated.length,
      coverage: { covered: coverage.covered, total: coverage.total, ratio: coverage.ratio },
      assertionStrengthDistribution: distribution,
      invalidSamples: invalid.slice(0, 5),
      scenarios: [...new Set(unique.map((item) => item.scenario))],
    };
    report.specs.push(specReport);

    report.summary.generated += specReport.generated;
    report.summary.valid += specReport.valid;
    report.summary.duplicates += specReport.duplicates;
    report.summary.adopted += specReport.unique;
    for (const [key, value] of Object.entries(distribution)) {
      report.summary.assertionStrengthDistribution[key] =
        (report.summary.assertionStrengthDistribution[key] ?? 0) + value;
    }
  }

  const summary = report.summary;
  summary.validRate = summary.valid / summary.generated;
  summary.adoptionRate = summary.adopted / summary.generated;
  summary.duplicateRate = summary.duplicates / summary.generated;
  summary.averageCoverage =
    report.specs.reduce((sum, item) => sum + item.coverage.ratio, 0) / report.specs.length;

  const outDir = resolve(ROOT, '.artifacts/eval');
  mkdirSync(outDir, { recursive: true });
  const reportPath = resolve(outDir, 'm2-report.json');
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  for (const spec of report.specs) {
    console.log(
      `[eval:ai] ${spec.name}: generated=${spec.generated} valid=${spec.valid} adopted=${spec.unique} duplicates=${spec.duplicates} coverage=${Math.round(spec.coverage.ratio * 100)}%`,
    );
  }
  console.log(
    `[eval:ai] summary: validRate=${(summary.validRate * 100).toFixed(1)}% adoptionRate=${(summary.adoptionRate * 100).toFixed(1)}% duplicateRate=${(summary.duplicateRate * 100).toFixed(1)}% coverage=${(summary.averageCoverage * 100).toFixed(1)}%`,
  );
  console.log(`[eval:ai] report: ${reportPath}`);

  if (summary.adoptionRate < 0.6 || summary.averageCoverage < 0.9) {
    console.error('[eval:ai] golden thresholds not met (adoption >= 60%, coverage >= 90%)');
    process.exitCode = 1;
  }
}

main();

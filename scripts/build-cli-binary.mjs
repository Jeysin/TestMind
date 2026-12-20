#!/usr/bin/env node
/**
 * Builds a standalone CLI executable using esbuild + Node.js Single Executable Application (SEA).
 * Output: .artifacts/cli/testmind(.exe)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT, '.artifacts/cli');
const BUNDLE_PATH = resolve(OUT_DIR, 'testmind.cjs');
const CONFIG_PATH = resolve(OUT_DIR, 'sea-config.json');
const OUTPUT_NAME = process.platform === 'win32' ? 'testmind.exe' : 'testmind';
const OUTPUT_PATH = resolve(OUT_DIR, OUTPUT_NAME);

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  rmSync(OUTPUT_PATH, { force: true });

  await build({
    entryPoints: [resolve(ROOT, 'apps/cli/src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: BUNDLE_PATH,
    logLevel: 'warning',
  });

  writeFileSync(
    CONFIG_PATH,
    JSON.stringify(
      {
        main: BUNDLE_PATH,
        output: OUTPUT_PATH,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
      },
      null,
      2,
    ),
    'utf8',
  );

  execFileSync(process.execPath, ['--build-sea', CONFIG_PATH], {
    stdio: 'inherit',
    cwd: ROOT,
  });

  const version = execFileSync(OUTPUT_PATH, ['--version'], { encoding: 'utf8' }).trim();
  console.log(`[build-cli-binary] built ${OUTPUT_PATH}`);
  console.log(`[build-cli-binary] smoke check --version => ${version}`);
}

main().catch((error) => {
  console.error('[build-cli-binary] failed:', error);
  process.exitCode = 1;
});

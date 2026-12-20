import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseK6MetricsFile, parseK6Summary } from './parse';
import type { K6RunResult, PerfMetrics, PerfThresholds, PerfTimePoint } from './types';

export function emptyMetrics(durationMs = 0): PerfMetrics {
  return {
    p95Ms: 0,
    p99Ms: 0,
    avgMs: 0,
    minMs: 0,
    maxMs: 0,
    rps: 0,
    errorRate: 0,
    totalRequests: 0,
    httpFailed: 0,
    iterations: 0,
    maxVus: 0,
    dataReceived: 0,
    dataSent: 0,
    durationMs,
  };
}

export interface ExecuteK6Options {
  script: string;
  env?: Record<string, string>;
  k6Bin?: string;
  workDir: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  thresholds?: PerfThresholds;
}

export async function executeK6(options: ExecuteK6Options): Promise<K6RunResult> {
  mkdirSync(options.workDir, { recursive: true });
  const scriptPath = join(options.workDir, 'scenario.js');
  const summaryPath = join(options.workDir, 'summary.json');
  const metricsPath = join(options.workDir, 'metrics.json');
  writeFileSync(scriptPath, options.script, 'utf8');
  const k6Bin = options.k6Bin ?? process.env.K6_BIN ?? 'k6';
  const startedAt = Date.now();
  const args = ['run', '--summary-export', summaryPath, '--out', `json=${metricsPath}`, scriptPath];

  const outcome = await new Promise<{
    exitCode: number | null;
    cancelled: boolean;
    timedOut: boolean;
    stderr: string;
    stdout: string;
    spawnError?: Error;
  }>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(k6Bin, args, {
        cwd: options.workDir,
        env: { ...process.env, ...(options.env ?? {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        exitCode: null,
        cancelled: false,
        timedOut: false,
        stderr: String(error),
        stdout: '',
        spawnError: error as Error,
      });
      return;
    }
    let stderr = '';
    let stdout = '';
    let cancelled = false;
    let timedOut = false;
    let settled = false;
    const killHard = () => {
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // process already exited
        }
      }, 1500).unref?.();
    };
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killHard();
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
          killHard();
        }, options.timeoutMs)
      : undefined;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        cancelled,
        timedOut,
        stderr: stderr.slice(-4000),
        stdout: stdout.slice(-2000),
        spawnError,
      });
    };
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => finish(null, error));
    child.on('close', (code) => finish(code));
  });

  if (outcome.spawnError) {
    throw new Error(
      `Failed to start k6 (${k6Bin}): ${outcome.spawnError.message}. Set K6_BIN to a valid k6 v2.x executable.`,
    );
  }
  const durationMs = Date.now() - startedAt;
  let summary: Record<string, unknown> = {};
  if (existsSync(summaryPath)) {
    try {
      summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as Record<string, unknown>;
    } catch {
      summary = {};
    }
  }
  let timeSeries: PerfTimePoint[] = [];
  if (existsSync(metricsPath)) {
    try {
      timeSeries = await parseK6MetricsFile(metricsPath);
    } catch {
      timeSeries = [];
    }
  }
  if (outcome.cancelled || outcome.timedOut) {
    return {
      exitCode: outcome.exitCode,
      cancelled: outcome.cancelled,
      timedOut: outcome.timedOut,
      durationMs,
      metrics: emptyMetrics(durationMs),
      timeSeries: [],
      thresholdResults: [],
      passedThresholds: false,
      summary,
      summaryPath: existsSync(summaryPath) ? summaryPath : undefined,
      metricsPath: existsSync(metricsPath) ? metricsPath : undefined,
      scriptPath,
      stderr: outcome.stderr,
      stdout: outcome.stdout,
    };
  }
  const parsed = parseK6Summary(summary, {
    exitCode: outcome.exitCode,
    durationMs,
    thresholds: options.thresholds,
  });
  return {
    exitCode: outcome.exitCode,
    cancelled: false,
    timedOut: false,
    durationMs,
    metrics: parsed.metrics,
    timeSeries,
    thresholdResults: parsed.thresholdResults,
    passedThresholds: parsed.passedThresholds,
    summary,
    summaryPath: existsSync(summaryPath) ? summaryPath : undefined,
    metricsPath: existsSync(metricsPath) ? metricsPath : undefined,
    scriptPath,
    stderr: outcome.stderr,
    stdout: outcome.stdout,
  };
}

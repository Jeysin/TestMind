import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { PerfMetrics, PerfThresholdResult, PerfThresholds, PerfTimePoint } from './types';

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function extractThresholdResults(summary: Record<string, unknown>): PerfThresholdResult[] {
  const metrics = (summary.metrics ?? {}) as Record<string, Record<string, unknown>>;
  const results: PerfThresholdResult[] = [];
  for (const [metricName, metric] of Object.entries(metrics)) {
    if (!metric || typeof metric !== 'object') continue;
    const thresholds = metric.thresholds;
    if (!thresholds || typeof thresholds !== 'object') continue;
    for (const [expression, crossed] of Object.entries(thresholds as Record<string, unknown>)) {
      // k6 v2 summary-export marks thresholds as true when the threshold was crossed (failed).
      results.push({ metric: metricName, expression, passed: !crossed });
    }
  }
  return results;
}

function deriveThresholdResults(
  thresholds: PerfThresholds | undefined,
  passed: boolean,
): PerfThresholdResult[] {
  if (!thresholds) return [];
  const results: PerfThresholdResult[] = [];
  if (thresholds.p95Ms !== undefined) {
    results.push({
      metric: 'http_req_duration',
      expression: `p(95)<${thresholds.p95Ms}`,
      passed,
      threshold: thresholds.p95Ms,
    });
  }
  if (thresholds.p99Ms !== undefined) {
    results.push({
      metric: 'http_req_duration',
      expression: `p(99)<${thresholds.p99Ms}`,
      passed,
      threshold: thresholds.p99Ms,
    });
  }
  if (thresholds.errorRate !== undefined) {
    results.push({
      metric: 'http_req_failed',
      expression: `rate<${thresholds.errorRate}`,
      passed,
      threshold: thresholds.errorRate,
    });
  }
  if (thresholds.rpsMin !== undefined) {
    results.push({
      metric: 'http_reqs',
      expression: `rate>${thresholds.rpsMin}`,
      passed,
      threshold: thresholds.rpsMin,
    });
  }
  return results;
}

export function parseK6Summary(
  summary: Record<string, unknown>,
  options: { exitCode: number | null; durationMs: number; thresholds?: PerfThresholds },
): {
  metrics: PerfMetrics;
  thresholdResults: PerfThresholdResult[];
  passedThresholds: boolean;
} {
  const raw = (summary.metrics ?? {}) as Record<string, Record<string, unknown>>;
  const duration = raw.http_req_duration ?? {};
  const failed = raw.http_req_failed ?? {};
  const reqs = raw.http_reqs ?? {};
  const vusMax = raw.vus_max ?? {};
  const iterations = raw.iterations ?? {};
  const dataReceived = raw.data_received ?? {};
  const dataSent = raw.data_sent ?? {};
  const totalRequests = Number(reqs.count ?? 0) || 0;
  const errorRate = round(Number(failed.value ?? failed.rate ?? 0) || 0, 6);
  const httpFailed = Math.round(errorRate * totalRequests);
  const metrics: PerfMetrics = {
    p95Ms: round(Number(duration['p(95)'] ?? duration.avg ?? 0) || 0),
    p99Ms: round(Number(duration['p(99)'] ?? duration['p(95)'] ?? 0) || 0),
    avgMs: round(Number(duration.avg ?? 0) || 0),
    minMs: round(Number(duration.min ?? 0) || 0),
    maxMs: round(Number(duration.max ?? 0) || 0),
    rps: round(Number(reqs.rate ?? 0) || 0),
    errorRate,
    totalRequests,
    httpFailed,
    iterations: Number(iterations.count ?? 0) || 0,
    maxVus: Number(vusMax.max ?? vusMax.value ?? 0) || 0,
    dataReceived: Number(dataReceived.count ?? 0) || 0,
    dataSent: Number(dataSent.count ?? 0) || 0,
    durationMs: options.durationMs,
  };
  let thresholdResults = extractThresholdResults(summary);
  const failedByExit = options.exitCode === 99;
  if (thresholdResults.length === 0) {
    thresholdResults = deriveThresholdResults(options.thresholds, !failedByExit);
  }
  const passedThresholds =
    options.exitCode !== null && failedByExit
      ? false
      : thresholdResults.length > 0
        ? thresholdResults.every((item) => item.passed)
        : options.exitCode === 0;
  return { metrics, thresholdResults, passedThresholds };
}

interface Bucket {
  requests: number;
  durationCount: number;
  failed: number;
  vusMax: number;
  durations: number[];
}

export async function parseK6MetricsFile(filePath: string): Promise<PerfTimePoint[]> {
  if (!existsSync(filePath)) return [];
  const buckets = new Map<number, Bucket>();
  const getBucket = (second: number): Bucket => {
    let bucket = buckets.get(second);
    if (!bucket) {
      bucket = { requests: 0, durationCount: 0, failed: 0, vusMax: 0, durations: [] };
      buckets.set(second, bucket);
    }
    return bucket;
  };
  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of reader) {
    if (!line.trim()) continue;
    let record: {
      type?: string;
      metric?: string;
      data?: { value?: number; time?: string };
    };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    if (record.type !== 'Point' || !record.metric || !record.data) continue;
    const timeMs = Date.parse(String(record.data.time ?? ''));
    if (!Number.isFinite(timeMs)) continue;
    const second = Math.floor(timeMs / 1000);
    const value = Number(record.data.value);
    if (!Number.isFinite(value)) continue;
    if (record.metric === 'http_req_duration') {
      const bucket = getBucket(second);
      bucket.durationCount += 1;
      bucket.durations.push(value);
    } else if (record.metric === 'http_reqs') {
      getBucket(second).requests += value || 1;
    } else if (record.metric === 'http_req_failed') {
      if (value >= 0.5) getBucket(second).failed += 1;
    } else if (record.metric === 'vus') {
      const bucket = getBucket(second);
      bucket.vusMax = Math.max(bucket.vusMax, value);
    }
  }
  const points: PerfTimePoint[] = [];
  const seconds = [...buckets.keys()].sort((a, b) => a - b);
  if (seconds.length === 0) return points;
  const startSecond = seconds[0];
  for (const second of seconds) {
    const bucket = buckets.get(second) as Bucket;
    const requests = bucket.requests || bucket.durationCount;
    points.push({
      timestamp: new Date(second * 1000).toISOString(),
      second: second - startSecond,
      vus: Math.round(bucket.vusMax),
      rps: round(requests),
      p95Ms: round(percentile(bucket.durations, 95)),
      errorRate: requests > 0 ? round(bucket.failed / requests, 6) : 0,
      requests,
    });
  }
  return points;
}

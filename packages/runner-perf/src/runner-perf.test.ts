import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareWithBaseline } from './baseline';
import { parseK6MetricsFile, parseK6Summary, percentile } from './parse';
import {
  buildK6Script,
  normalizeLoadProfile,
  parseDurationSec,
  validatePerfLimits,
  validateThresholds,
} from './script';

describe('perf script builder', () => {
  it('parses durations and normalizes templates', () => {
    expect(parseDurationSec('1m30s')).toBe(90);
    expect(parseDurationSec('500ms')).toBe(0.5);
    const profile = normalizeLoadProfile('ramp');
    expect(profile.maxVus).toBe(20);
    expect(profile.totalDurationSec).toBe(35);
    const custom = normalizeLoadProfile('custom', [
      { duration: '2s', target: 5 },
      { duration: '3s', target: 0 },
    ]);
    expect(custom.maxVus).toBe(5);
    expect(custom.totalDurationSec).toBe(5);
  });

  it('builds a k6 script with stages, thresholds and targets', () => {
    const profile = normalizeLoadProfile('smoke');
    const script = buildK6Script({
      targets: [
        { method: 'GET', path: '/health', successCode: 200, requiresAuth: false },
        {
          method: 'POST',
          path: '/todos',
          successCode: 201,
          requiresAuth: true,
          requestSchema: {
            type: 'object',
            properties: { title: { type: 'string' }, priority: { type: 'integer' } },
          },
        },
      ],
      loadProfile: profile,
      thresholds: { p95Ms: 500, p99Ms: 1000, errorRate: 0.01, rpsMin: 5 },
    });
    expect(script).toContain("import http from 'k6/http'");
    expect(script).toContain('stages: [{"duration":"3s","target":2}]');
    expect(script).toContain("'p(95)<500'");
    expect(script).toContain("'p(99)<1000'");
    expect(script).toContain("'rate<0.01'");
    expect(script).toContain("'rate>5'");
    expect(script).toContain('"/health"');
    expect(script).toContain('"path": "/todos"');
    expect(script).toContain('"priority": 1');
    expect(script).toContain('__ENV.BASE_URL');
  });

  it('validates load limits and thresholds', () => {
    const profile = normalizeLoadProfile('peak');
    expect(validatePerfLimits(profile, { maxVus: 100, maxDurationSec: 600 })).toBeNull();
    expect(validatePerfLimits(profile, { maxVus: 10, maxDurationSec: 600 })).toContain('超过上限');
    expect(validatePerfLimits(profile, { maxVus: 100, maxDurationSec: 5 })).toContain('超过上限');
    expect(validateThresholds({ p95Ms: 500, errorRate: 0.01 })).toBeNull();
    expect(validateThresholds({ errorRate: 1.5 })).toContain('错误率');
    expect(validateThresholds({ p95Ms: 0 })).toContain('P95');
  });
});

describe('k6 output parsing', () => {
  it('extracts metrics and threshold results from summary export', () => {
    const summary = {
      metrics: {
        http_req_duration: {
          avg: 42.5,
          min: 10,
          max: 120,
          'p(95)': 98.2,
          'p(99)': 110.4,
          thresholds: { 'p(95)<500': false, 'p(99)<1000': false },
        },
        http_req_failed: { value: 0.002, fails: 2, thresholds: { 'rate<0.01': false } },
        http_reqs: { count: 1000, rate: 99.5 },
        vus_max: { max: 20, value: 20 },
        iterations: { count: 500 },
        data_received: { count: 12000 },
        data_sent: { count: 8000 },
      },
    };
    const parsed = parseK6Summary(summary, { exitCode: 0, durationMs: 10000 });
    expect(parsed.metrics).toMatchObject({
      p95Ms: 98.2,
      p99Ms: 110.4,
      avgMs: 42.5,
      rps: 99.5,
      errorRate: 0.002,
      totalRequests: 1000,
      httpFailed: 2,
      maxVus: 20,
      durationMs: 10000,
    });
    expect(parsed.thresholdResults).toHaveLength(3);
    expect(parsed.thresholdResults.every((item) => item.passed)).toBe(true);
    expect(parsed.passedThresholds).toBe(true);
  });

  it('treats k6 v2 summary threshold boolean true as crossed (failed)', () => {
    const summary = {
      metrics: {
        http_req_duration: {
          avg: 10,
          'p(95)': 20,
          thresholds: { 'p(95)<0.0001': true },
        },
      },
    };
    const parsed = parseK6Summary(summary, { exitCode: 99, durationMs: 3000 });
    expect(parsed.thresholdResults).toEqual([
      { metric: 'http_req_duration', expression: 'p(95)<0.0001', passed: false },
    ]);
    expect(parsed.passedThresholds).toBe(false);
  });

  it('marks threshold failures and derives results when summary thresholds missing', () => {
    const summary = { metrics: { http_req_duration: { avg: 600, 'p(95)': 800 } } };
    const parsed = parseK6Summary(summary, {
      exitCode: 99,
      durationMs: 5000,
      thresholds: { p95Ms: 500, errorRate: 0.01 },
    });
    expect(parsed.passedThresholds).toBe(false);
    expect(parsed.thresholdResults).toHaveLength(2);
    expect(parsed.thresholdResults.every((item) => item.passed === false)).toBe(true);
  });

  it('aggregates k6 JSON points into one-second time series', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'k6-metrics-'));
    const file = join(dir, 'metrics.json');
    const base = Date.parse('2026-12-20T10:00:00.000Z');
    const lines: string[] = [];
    const pushPoint = (metric: string, offsetMs: number, value: number) => {
      lines.push(
        JSON.stringify({
          type: 'Point',
          metric,
          data: { time: new Date(base + offsetMs).toISOString(), value },
        }),
      );
    };
    pushPoint('vus', 0, 2);
    for (let index = 0; index < 4; index += 1) {
      pushPoint('http_req_duration', 100 + index * 100, 20 + index * 10);
      pushPoint('http_reqs', 100 + index * 100, 1);
      pushPoint('http_req_failed', 100 + index * 100, index === 3 ? 1 : 0);
    }
    pushPoint('http_req_duration', 1200, 200);
    pushPoint('http_reqs', 1200, 1);
    pushPoint('http_req_failed', 1200, 0);
    writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
    const series = await parseK6MetricsFile(file);
    expect(series).toHaveLength(2);
    expect(series[0]).toMatchObject({ second: 0, requests: 4, rps: 4, vus: 2, errorRate: 0.25 });
    expect(series[0].p95Ms).toBeGreaterThanOrEqual(50);
    expect(series[1]).toMatchObject({ second: 1, requests: 1, p95Ms: 200, errorRate: 0 });
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
  });
});

describe('baseline comparison', () => {
  const base = {
    p95Ms: 100,
    p99Ms: 150,
    avgMs: 50,
    minMs: 10,
    maxMs: 200,
    rps: 100,
    errorRate: 0,
    totalRequests: 1000,
    httpFailed: 0,
    iterations: 500,
    maxVus: 10,
    dataReceived: 1000,
    dataSent: 1000,
    durationMs: 10000,
  };

  it('returns no_baseline when baseline is null', () => {
    const result = compareWithBaseline(base, null);
    expect(result.available).toBe(false);
    expect(result.status).toBe('no_baseline');
  });

  it('detects degradation and improvement with tolerance', () => {
    const degraded = compareWithBaseline({ ...base, p95Ms: 130, errorRate: 0.02 }, base, {
      tolerance: 0.1,
    });
    expect(degraded.status).toBe('degraded');
    expect(degraded.degradedMetrics).toEqual(expect.arrayContaining(['p95Ms', 'errorRate']));

    const improved = compareWithBaseline({ ...base, p95Ms: 80, rps: 130 }, base);
    expect(improved.status).toBe('improved');
    expect(improved.improvedMetrics).toEqual(expect.arrayContaining(['p95Ms', 'rps']));

    const stable = compareWithBaseline({ ...base, p95Ms: 105 }, base);
    expect(stable.status).toBe('stable');
    expect(stable.versionMatch).toBeUndefined();
    const versioned = compareWithBaseline({ ...base, p95Ms: 105 }, base, {
      baselineId: 'b1',
      baselineRunId: 'r1',
      baselineScenarioVersion: 1,
      scenarioVersion: 2,
    });
    expect(versioned.baselineId).toBe('b1');
    expect(versioned.versionMatch).toBe(false);
  });
});

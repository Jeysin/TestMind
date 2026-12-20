import type { PerfBaselineComparison, PerfMetrics } from '@testmind/runner-perf';
import { describe, expect, it } from 'vitest';
import { buildFixturePerfScenario, resolvePerfTargets } from './perf-fixture';
import { buildFallbackInterpretation, normalizeAiInterpretation } from './perf-interpret';

const metrics: PerfMetrics = {
  p95Ms: 320,
  p99Ms: 480,
  avgMs: 180,
  minMs: 20,
  maxMs: 700,
  rps: 50,
  errorRate: 0.005,
  totalRequests: 500,
  httpFailed: 2,
  iterations: 250,
  maxVus: 5,
  dataReceived: 10000,
  dataSent: 8000,
  durationMs: 10000,
};

const noBaseline: PerfBaselineComparison = {
  available: false,
  status: 'no_baseline',
  tolerance: 0.1,
  metrics: [],
  degradedMetrics: [],
  improvedMetrics: [],
};

const degradedBaseline: PerfBaselineComparison = {
  available: true,
  status: 'degraded',
  tolerance: 0.1,
  baselineId: 'b1',
  baselineRunId: 'r0',
  baselineScenarioVersion: 1,
  versionMatch: true,
  degradedMetrics: ['p95Ms'],
  improvedMetrics: [],
  metrics: [
    {
      metric: 'p95Ms',
      label: 'P95 耗时 (ms)',
      baseline: 200,
      current: 320,
      deltaPct: 60,
      status: 'degraded',
    },
  ],
};

const baseInput = {
  scenarioName: '冒烟性能场景',
  metrics,
  thresholds: { p95Ms: 500, p99Ms: 1000, errorRate: 0.01 },
  thresholdResults: [
    { metric: 'http_req_duration', expression: 'p(95)<500', passed: true },
    { metric: 'http_req_failed', expression: 'rate<0.01', passed: true },
  ],
  baselineComparison: noBaseline,
  loadProfile: { stages: [{ duration: '3s', target: 2 }] },
};

describe('perf interpretation fallback', () => {
  it('builds evidence-backed interpretation without baseline', () => {
    const result = buildFallbackInterpretation(baseInput);
    expect(result.verdict).toBe('no_baseline');
    expect(result.summary).toContain('P95 320ms');
    expect(result.summary).toContain('未配置激活基线');
    expect(result.degradation.detected).toBe(false);
    expect(result.bottlenecks.length).toBeGreaterThan(0);
    for (const item of [...result.bottlenecks, ...result.suggestions]) {
      expect(item.evidence.length).toBeGreaterThan(0);
      expect(item.confidence).toBeGreaterThan(0);
      expect(item.confidence).toBeLessThanOrEqual(1);
    }
    expect(result.evidence).toHaveProperty('metrics');
  });

  it('marks threshold failures and degraded baselines', () => {
    const failed = buildFallbackInterpretation({
      ...baseInput,
      thresholdResults: [{ metric: 'http_req_duration', expression: 'p(95)<100', passed: false }],
    });
    expect(failed.verdict).toBe('threshold_failed');
    expect(failed.degradation.detected).toBe(true);
    expect(failed.summary).toContain('阈值未达标');

    const degraded = buildFallbackInterpretation({
      ...baseInput,
      baselineComparison: degradedBaseline,
    });
    expect(degraded.verdict).toBe('degraded');
    expect(degraded.degradation.detected).toBe(true);
    expect(degraded.degradation.details).toContain('p95Ms');
    expect(degraded.bottlenecks.some((item) => item.suspected.includes('退化'))).toBe(true);
  });

  it('normalizes AI interpretation and enforces evidence', () => {
    const normalized = normalizeAiInterpretation(
      {
        summary: 'AI summary',
        verdict: 'degraded',
        degradation: { detected: true, details: 'p95 degraded' },
        bottlenecks: [
          { suspected: 'DB slow', evidence: ['p95=320ms vs baseline 200ms'], confidence: 0.8 },
          { suspected: 'No evidence item', evidence: [], confidence: 0.5 },
          { suspected: '', evidence: ['x'], confidence: 0.5 },
        ],
        suggestions: [{ action: 'Add index', evidence: ['p95=320ms'], confidence: 0.6 }],
        confidence: 0.72,
      },
      { ...baseInput, baselineComparison: degradedBaseline },
      { provider: 'deepseek', model: 'deepseek-chat', promptVersion: 'v1' },
    );
    expect(normalized.provider).toBe('deepseek');
    expect(normalized.promptVersion).toBe('v1');
    expect(normalized.verdict).toBe('degraded');
    expect(normalized.bottlenecks).toHaveLength(2);
    expect(normalized.bottlenecks[1].evidence.length).toBeGreaterThan(0);
    expect(normalized.suggestions).toHaveLength(1);
    expect(normalized.confidence).toBe(0.72);
    expect(normalized.evidence).toHaveProperty('metrics');
  });
});

describe('perf scenario fixture builder', () => {
  const endpoints = [
    { method: 'GET', path: '/health', requiresAuth: false, successCode: 200 },
    { method: 'GET', path: '/todos', requiresAuth: true, successCode: 200 },
    {
      method: 'POST',
      path: '/todos',
      requiresAuth: true,
      successCode: 201,
      requestSchema: {
        type: 'object',
        properties: { title: { type: 'string' }, priority: { type: 'integer' } },
      },
    },
  ];

  it('selects public GET endpoints by default and builds a script', () => {
    const { targets, refs } = resolvePerfTargets(endpoints, []);
    expect(refs).toEqual(['GET /health']);
    expect(targets[0].method).toBe('GET');
    const scenario = buildFixturePerfScenario({
      endpoints,
      schemas: {},
      template: 'smoke',
      limits: { maxVus: 100, maxDurationSec: 600 },
    });
    expect(scenario.template).toBe('smoke');
    expect(scenario.targetEndpoints).toEqual(['GET /health']);
    expect(scenario.loadProfile.maxVus).toBe(2);
    expect(scenario.thresholds.p95Ms).toBe(500);
    expect(scenario.script).toContain('"/health"');
    expect(scenario.rationale).toContain('GET /health');
  });

  it('honors explicit target endpoints and includes request samples', () => {
    const scenario = buildFixturePerfScenario({
      endpoints,
      schemas: {},
      template: 'ramp',
      targetEndpoints: ['POST /todos'],
      limits: { maxVus: 100, maxDurationSec: 600 },
    });
    expect(scenario.targetEndpoints).toEqual(['POST /todos']);
    expect(scenario.script).toContain('"method": "POST"');
    expect(scenario.script).toContain('"priority": 1');
    expect(scenario.loadProfile.maxVus).toBe(20);
  });
});

import type { PerfBaselineComparison, PerfBaselineMetricComparison, PerfMetrics } from './types';

const METRIC_DEFS: Array<{
  metric: PerfBaselineMetricComparison['metric'];
  label: string;
  lowerIsBetter: boolean;
}> = [
  { metric: 'p95Ms', label: 'P95 耗时 (ms)', lowerIsBetter: true },
  { metric: 'p99Ms', label: 'P99 耗时 (ms)', lowerIsBetter: true },
  { metric: 'avgMs', label: '平均耗时 (ms)', lowerIsBetter: true },
  { metric: 'errorRate', label: '错误率', lowerIsBetter: true },
  { metric: 'rps', label: 'RPS', lowerIsBetter: false },
];

export function compareWithBaseline(
  current: PerfMetrics,
  baseline: PerfMetrics | null,
  meta?: {
    tolerance?: number;
    baselineId?: string;
    baselineRunId?: string | null;
    baselineScenarioVersion?: number;
    scenarioVersion?: number;
  },
): PerfBaselineComparison {
  const tolerance = meta?.tolerance ?? 0.1;
  if (!baseline) {
    return {
      available: false,
      status: 'no_baseline',
      tolerance,
      metrics: [],
      degradedMetrics: [],
      improvedMetrics: [],
    };
  }
  const metrics: PerfBaselineMetricComparison[] = [];
  for (const def of METRIC_DEFS) {
    const baseValue = Number(baseline[def.metric] ?? 0);
    const currentValue = Number(current[def.metric] ?? 0);
    let deltaPct: number | null = null;
    let status: 'improved' | 'degraded' | 'stable' = 'stable';
    if (baseValue === 0) {
      if (Math.abs(currentValue) < 1e-9) {
        status = 'stable';
      } else {
        status = def.lowerIsBetter ? 'degraded' : 'improved';
      }
    } else {
      deltaPct = Number((((currentValue - baseValue) / Math.abs(baseValue)) * 100).toFixed(2));
      const ratio = (currentValue - baseValue) / Math.abs(baseValue);
      if (def.lowerIsBetter) {
        status = ratio > tolerance ? 'degraded' : ratio < -tolerance ? 'improved' : 'stable';
      } else {
        status = ratio < -tolerance ? 'degraded' : ratio > tolerance ? 'improved' : 'stable';
      }
    }
    metrics.push({
      metric: def.metric,
      label: def.label,
      baseline: baseValue,
      current: currentValue,
      deltaPct,
      status,
    });
  }
  const degradedMetrics = metrics
    .filter((item) => item.status === 'degraded')
    .map((item) => item.metric);
  const improvedMetrics = metrics
    .filter((item) => item.status === 'improved')
    .map((item) => item.metric);
  const status =
    degradedMetrics.length > 0 ? 'degraded' : improvedMetrics.length > 0 ? 'improved' : 'stable';
  return {
    available: true,
    status,
    tolerance,
    ...(meta?.baselineId ? { baselineId: meta.baselineId } : {}),
    baselineRunId: meta?.baselineRunId ?? null,
    ...(meta?.baselineScenarioVersion !== undefined
      ? { baselineScenarioVersion: meta.baselineScenarioVersion }
      : {}),
    ...(meta?.baselineScenarioVersion !== undefined && meta?.scenarioVersion !== undefined
      ? { versionMatch: meta.scenarioVersion === meta.baselineScenarioVersion }
      : {}),
    metrics,
    degradedMetrics,
    improvedMetrics,
  };
}

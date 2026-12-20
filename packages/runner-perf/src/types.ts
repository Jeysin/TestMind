export type PerfTemplate = 'smoke' | 'ramp' | 'peak' | 'soak';

export interface LoadStage {
  duration: string;
  target: number;
}

export interface LoadProfile {
  template: PerfTemplate | string;
  stages: LoadStage[];
  totalDurationSec: number;
  maxVus: number;
}

export interface PerfThresholds {
  p95Ms?: number;
  p99Ms?: number;
  errorRate?: number;
  rpsMin?: number;
}

export interface PerfTarget {
  name?: string;
  method: string;
  path: string;
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode?: number;
  requiresAuth?: boolean;
}

export interface PerfMetrics {
  p95Ms: number;
  p99Ms: number;
  avgMs: number;
  minMs: number;
  maxMs: number;
  rps: number;
  errorRate: number;
  totalRequests: number;
  httpFailed: number;
  iterations: number;
  maxVus: number;
  dataReceived: number;
  dataSent: number;
  durationMs: number;
}

export interface PerfTimePoint {
  timestamp: string;
  second: number;
  vus: number;
  rps: number;
  p95Ms: number;
  errorRate: number;
  requests: number;
}

export interface PerfThresholdResult {
  metric: string;
  expression: string;
  passed: boolean;
  actual?: number;
  threshold?: number;
}

export interface PerfBaselineMetricComparison {
  metric: 'p95Ms' | 'p99Ms' | 'avgMs' | 'errorRate' | 'rps';
  label: string;
  baseline: number;
  current: number;
  deltaPct: number | null;
  status: 'improved' | 'degraded' | 'stable';
}

export interface PerfBaselineComparison {
  available: boolean;
  status: 'no_baseline' | 'improved' | 'degraded' | 'stable';
  tolerance: number;
  baselineId?: string;
  baselineRunId?: string | null;
  baselineScenarioVersion?: number;
  versionMatch?: boolean;
  metrics: PerfBaselineMetricComparison[];
  degradedMetrics: string[];
  improvedMetrics: string[];
}

export interface K6RunResult {
  exitCode: number | null;
  cancelled: boolean;
  timedOut: boolean;
  durationMs: number;
  metrics: PerfMetrics;
  timeSeries: PerfTimePoint[];
  thresholdResults: PerfThresholdResult[];
  passedThresholds: boolean;
  summary: Record<string, unknown>;
  summaryPath?: string;
  metricsPath?: string;
  scriptPath?: string;
  stderr: string;
  stdout: string;
}

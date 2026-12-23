import type {
  PerfBaselineComparison,
  PerfMetrics,
  PerfThresholdResult,
  PerfThresholds,
  PerfTimePoint,
} from '@testmind/runner-perf';

export type PerfVerdict = 'degraded' | 'stable' | 'improved' | 'threshold_failed' | 'no_baseline';

export interface PerfInterpretationItem {
  suspected: string;
  evidence: string[];
  confidence: number;
}

export interface PerfSuggestionItem {
  action: string;
  evidence: string[];
  confidence: number;
}

export interface PerfInterpretation {
  summary: string;
  verdict: PerfVerdict;
  degradation: { detected: boolean; details: string };
  bottlenecks: PerfInterpretationItem[];
  suggestions: PerfSuggestionItem[];
  evidence: Record<string, unknown>;
  confidence: number;
  provider: string;
  model: string;
  promptVersion: string;
  generatedAt: string;
}

export interface PerfInterpretationInput {
  scenarioName: string;
  metrics: PerfMetrics;
  thresholds: PerfThresholds;
  thresholdResults: PerfThresholdResult[];
  baselineComparison: PerfBaselineComparison;
  loadProfile: Record<string, unknown>;
  timeSeries?: PerfTimePoint[];
  locale?: string | null;
}

function isEnglishLocale(locale: string | null | undefined): boolean {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en');
}

const VERDICTS: PerfVerdict[] = [
  'degraded',
  'stable',
  'improved',
  'threshold_failed',
  'no_baseline',
];

function clampConfidence(value: unknown, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Number(Math.max(0, Math.min(1, numeric)).toFixed(2));
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function baselineSummaryText(comparison: PerfBaselineComparison, en = false): string {
  if (!comparison.available) {
    return en
      ? 'No active baseline is configured; baseline comparison is unavailable'
      : '当前未配置激活基线，无法进行基线对比';
  }
  const sep = en ? '; ' : '；';
  const formatItem = (item: (typeof comparison.metrics)[number]) =>
    en
      ? `${item.metric} baseline ${item.baseline} → current ${item.current}${item.deltaPct !== null ? ` (${item.deltaPct > 0 ? '+' : ''}${item.deltaPct}%)` : ''}`
      : `${item.metric} 基线 ${item.baseline} → 当前 ${item.current}${item.deltaPct !== null ? `（${item.deltaPct > 0 ? '+' : ''}${item.deltaPct}%）` : ''}`;
  if (comparison.status === 'degraded') {
    const details = comparison.metrics
      .filter((item) => item.status === 'degraded')
      .map(formatItem)
      .join(sep);
    return en ? `Degraded compared with baseline: ${details}` : `相较基线出现退化：${details}`;
  }
  if (comparison.status === 'improved') {
    const details = comparison.metrics
      .filter((item) => item.status === 'improved')
      .map(formatItem)
      .join(sep);
    return en ? `Improved compared with baseline: ${details}` : `相较基线有所改善：${details}`;
  }
  return en
    ? 'Overall stable compared with baseline (changes within tolerance)'
    : '相较基线整体持平（各项指标变化在容忍范围内）';
}

function failedThresholds(thresholdResults: PerfThresholdResult[]): PerfThresholdResult[] {
  return thresholdResults.filter((item) => !item.passed);
}

function verdictFor(input: PerfInterpretationInput): PerfVerdict {
  if (failedThresholds(input.thresholdResults).length > 0) return 'threshold_failed';
  if (!input.baselineComparison.available) return 'no_baseline';
  if (input.baselineComparison.status === 'degraded') return 'degraded';
  if (input.baselineComparison.status === 'improved') return 'improved';
  return 'stable';
}

export function buildFallbackInterpretation(
  input: PerfInterpretationInput,
  meta?: { provider?: string; model?: string; promptVersion?: string },
): PerfInterpretation {
  const { metrics, thresholds, thresholdResults, baselineComparison } = input;
  const en = isEnglishLocale(input.locale);
  const sep = en ? '; ' : '；';
  const listSep = en ? ', ' : '、';
  const verdict = verdictFor(input);
  const failed = failedThresholds(thresholdResults);
  const failedText = failed.map((item) => `${item.metric} ${item.expression}`).join(listSep);
  const thresholdText =
    thresholdResults.length === 0
      ? en
        ? 'no thresholds configured'
        : '未设置阈值'
      : failed.length === 0
        ? en
          ? 'all thresholds passed'
          : '所有阈值均达标'
        : en
          ? `thresholds failed: ${failedText}`
          : `阈值未达标：${failedText}`;
  const summary = en
    ? `Scenario "${input.scenarioName}" executed ${metrics.totalRequests} requests, RPS ${metrics.rps}, P95 ${metrics.p95Ms}ms, P99 ${metrics.p99Ms}ms, average ${metrics.avgMs}ms, error rate ${formatPercent(metrics.errorRate)} (${metrics.httpFailed}/${metrics.totalRequests}); ${thresholdText}; ${baselineSummaryText(baselineComparison, true)}.`
    : `场景「${input.scenarioName}」共执行 ${metrics.totalRequests} 次请求，RPS ${metrics.rps}，P95 ${metrics.p95Ms}ms、P99 ${metrics.p99Ms}ms，平均耗时 ${metrics.avgMs}ms，错误率 ${formatPercent(metrics.errorRate)}（${metrics.httpFailed}/${metrics.totalRequests}）；${thresholdText}；${baselineSummaryText(baselineComparison)}。`;

  const degradedMetrics = baselineComparison.metrics.filter((item) => item.status === 'degraded');
  const degradationDetected = failed.length > 0 || baselineComparison.status === 'degraded';
  const degradationDetails = [
    failed.length > 0
      ? en
        ? `thresholds failed: ${failedText}`
        : `阈值未达标：${failedText}`
      : '',
    baselineComparison.available
      ? baselineSummaryText(baselineComparison, en)
      : en
        ? 'No active baseline; degradation cannot be determined'
        : '无激活基线，无法判定是否退化',
  ]
    .filter(Boolean)
    .join(sep);

  const bottlenecks: PerfInterpretationItem[] = [];
  if (metrics.p95Ms >= 200) {
    bottlenecks.push({
      suspected: en
        ? 'Endpoint processing time is high or downstream dependencies are slow (confirm with server monitoring)'
        : '被测接口处理耗时较高或下游依赖较慢（需结合服务端监控确认）',
      evidence: [
        en
          ? `P95=${metrics.p95Ms}ms, P99=${metrics.p99Ms}ms, avg=${metrics.avgMs}ms, max=${metrics.maxMs}ms`
          : `P95=${metrics.p95Ms}ms，P99=${metrics.p99Ms}ms，平均=${metrics.avgMs}ms，最大=${metrics.maxMs}ms`,
        en
          ? `RPS=${metrics.rps}, max concurrency=${metrics.maxVus} VU`
          : `RPS=${metrics.rps}，最大并发=${metrics.maxVus} VU`,
      ],
      confidence: 0.55,
    });
  }
  if (metrics.errorRate > 0.01) {
    bottlenecks.push({
      suspected: en
        ? 'Request failures occurred under high concurrency (confirm with server error logs)'
        : '高并发下出现请求失败（需结合服务端错误日志确认）',
      evidence: [
        en
          ? `error rate=${formatPercent(metrics.errorRate)} (${metrics.httpFailed}/${metrics.totalRequests})`
          : `错误率=${formatPercent(metrics.errorRate)}（${metrics.httpFailed}/${metrics.totalRequests}）`,
        en
          ? `P95=${metrics.p95Ms}ms, P99=${metrics.p99Ms}ms`
          : `P95=${metrics.p95Ms}ms，P99=${metrics.p99Ms}ms`,
      ],
      confidence: 0.6,
    });
  }
  if (degradedMetrics.length > 0) {
    bottlenecks.push({
      suspected: en
        ? 'Performance degraded compared with baseline; investigate this change or environment differences'
        : '相较基线出现性能退化，需排查本次变更或环境差异',
      evidence: degradedMetrics.map((item) =>
        en
          ? `${item.metric}: baseline ${item.baseline} → current ${item.current}${item.deltaPct !== null ? ` (${item.deltaPct > 0 ? '+' : ''}${item.deltaPct}%)` : ''}`
          : `${item.metric}: 基线 ${item.baseline} → 当前 ${item.current}${item.deltaPct !== null ? `（${item.deltaPct > 0 ? '+' : ''}${item.deltaPct}%）` : ''}`,
      ),
      confidence: 0.6,
    });
  }

  const suggestions: PerfSuggestionItem[] = [];
  if (degradationDetected) {
    suggestions.push({
      action: en
        ? 'Investigate slow endpoints and downstream dependency latency, locate bottlenecks with logs/APM, then re-test'
        : '排查慢接口与下游依赖耗时分布，结合服务端日志/APM 定位瓶颈后复测',
      evidence: [
        en
          ? `P95=${metrics.p95Ms}ms, P99=${metrics.p99Ms}ms, error rate=${formatPercent(metrics.errorRate)}`
          : `P95=${metrics.p95Ms}ms，P99=${metrics.p99Ms}ms，错误率=${formatPercent(metrics.errorRate)}`,
        ...(degradedMetrics.length > 0
          ? [
              en
                ? `degraded baseline metrics: ${degradedMetrics.map((item) => item.metric).join(listSep)}`
                : `基线退化指标：${degradedMetrics.map((item) => item.metric).join(listSep)}`,
            ]
          : []),
      ],
      confidence: 0.6,
    });
    suggestions.push({
      action: en
        ? 'Reduce concurrency or scale the target service, then re-run and compare with baseline'
        : '适当降低并发或扩容被测服务后重新运行并对比基线',
      evidence: [
        en
          ? `current max concurrency=${metrics.maxVus} VU, RPS=${metrics.rps}`
          : `当前最大并发=${metrics.maxVus} VU，RPS=${metrics.rps}`,
        en
          ? `thresholds: P95<${thresholds.p95Ms ?? '-'}ms, error rate<${thresholds.errorRate ?? '-'}`
          : `阈值配置：P95<${thresholds.p95Ms ?? '-'}ms，错误率<${thresholds.errorRate ?? '-'}`,
      ],
      confidence: 0.55,
    });
  }
  suggestions.push({
    action: en
      ? 'Run repeatedly in a stable environment and maintain an active baseline to track trends'
      : '在稳定环境重复运行并持续维护激活基线，观察多次运行趋势',
    evidence: [
      en
        ? `current P95=${metrics.p95Ms}ms, RPS=${metrics.rps}, error rate=${formatPercent(metrics.errorRate)}`
        : `本次 P95=${metrics.p95Ms}ms，RPS=${metrics.rps}，错误率=${formatPercent(metrics.errorRate)}`,
      baselineComparison.available
        ? en
          ? `baseline comparison: ${baselineComparison.status}`
          : `基线对比结果：${baselineComparison.status}`
        : en
          ? 'no active baseline'
          : '当前无激活基线',
    ],
    confidence: 0.5,
  });

  return {
    summary,
    verdict,
    degradation: { detected: degradationDetected, details: degradationDetails },
    bottlenecks,
    suggestions,
    evidence: {
      metrics,
      thresholds,
      thresholdResults,
      baselineComparison,
      timeSeriesPoints: input.timeSeries?.length ?? 0,
    },
    confidence: 0.6,
    provider: meta?.provider ?? 'fixture',
    model: meta?.model ?? 'deterministic-heuristic',
    promptVersion: meta?.promptVersion ?? 'fixture-v1',
    generatedAt: new Date().toISOString(),
  };
}

function sanitizeEvidenceList(value: unknown, fallbackEvidence: string[]): string[] {
  if (!Array.isArray(value)) return [];
  const list = value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (list.length === 0) return fallbackEvidence;
  return list;
}

export function normalizeAiInterpretation(
  raw: unknown,
  input: PerfInterpretationInput,
  meta: { provider: string; model: string; promptVersion: string },
): PerfInterpretation {
  const fallback = buildFallbackInterpretation(input, meta);
  if (!raw || typeof raw !== 'object') return fallback;
  const record = raw as Record<string, unknown>;
  const verdictRaw = String(record.verdict ?? '');
  const verdict = VERDICTS.includes(verdictRaw as PerfVerdict)
    ? (verdictRaw as PerfVerdict)
    : fallback.verdict;
  const summary =
    typeof record.summary === 'string' && record.summary.trim()
      ? record.summary.trim()
      : fallback.summary;
  const degradationRecord =
    record.degradation && typeof record.degradation === 'object'
      ? (record.degradation as Record<string, unknown>)
      : {};
  const metricEvidence = isEnglishLocale(input.locale)
    ? `P95=${input.metrics.p95Ms}ms, P99=${input.metrics.p99Ms}ms, RPS=${input.metrics.rps}, error rate=${formatPercent(input.metrics.errorRate)}`
    : `P95=${input.metrics.p95Ms}ms，P99=${input.metrics.p99Ms}ms，RPS=${input.metrics.rps}，错误率=${formatPercent(input.metrics.errorRate)}`;
  const bottlenecks = (Array.isArray(record.bottlenecks) ? record.bottlenecks : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const entry = item as Record<string, unknown>;
      const suspected = String(entry.suspected ?? '').trim();
      if (!suspected) return null;
      const evidence = sanitizeEvidenceList(entry.evidence, [metricEvidence]);
      return {
        suspected,
        evidence,
        confidence: clampConfidence(entry.confidence, 0.5),
      };
    })
    .filter((item): item is PerfInterpretationItem => Boolean(item));
  const suggestions = (Array.isArray(record.suggestions) ? record.suggestions : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const entry = item as Record<string, unknown>;
      const action = String(entry.action ?? '').trim();
      if (!action) return null;
      const evidence = sanitizeEvidenceList(entry.evidence, [metricEvidence]);
      return {
        action,
        evidence,
        confidence: clampConfidence(entry.confidence, 0.5),
      };
    })
    .filter((item): item is PerfSuggestionItem => Boolean(item));
  return {
    summary,
    verdict,
    degradation: {
      detected:
        typeof degradationRecord.detected === 'boolean'
          ? degradationRecord.detected
          : fallback.degradation.detected,
      details:
        typeof degradationRecord.details === 'string' && degradationRecord.details.trim()
          ? degradationRecord.details.trim()
          : fallback.degradation.details,
    },
    bottlenecks: bottlenecks.length > 0 ? bottlenecks : fallback.bottlenecks,
    suggestions: suggestions.length > 0 ? suggestions : fallback.suggestions,
    evidence: fallback.evidence,
    confidence: clampConfidence(record.confidence, fallback.confidence),
    provider: meta.provider,
    model: meta.model,
    promptVersion: meta.promptVersion,
    generatedAt: new Date().toISOString(),
  };
}

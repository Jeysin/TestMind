import { APP_VERSION } from '@testmind/shared';

export type MetricLabels = Record<string, string | number | undefined>;

interface Sample {
  name: string;
  labels: MetricLabels;
  value: number;
}

interface HistogramSample {
  name: string;
  labels: MetricLabels;
  buckets: number[];
  counts: number[];
  sum: number;
  count: number;
}

const DEFAULT_HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function labelKey(labels: MetricLabels): string {
  const entries = Object.entries(labels)
    .filter(([, value]) => value !== undefined && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([key, value]) => `${key}="${escapeLabelValue(String(value))}"`).join(',');
}

function formatLabels(labels: MetricLabels): string {
  const serialized = labelKey(labels);
  return serialized ? `{${serialized}}` : '';
}

function metricId(name: string, labels: MetricLabels): string {
  return `${name}|${labelKey(labels)}`;
}

export class MetricsRegistry {
  private readonly counters = new Map<string, Sample>();
  private readonly gauges = new Map<string, Sample>();
  private readonly histograms = new Map<string, HistogramSample>();
  private readonly help = new Map<string, string>();

  describe(name: string, help: string): void {
    if (!this.help.has(name)) this.help.set(name, help);
  }

  inc(name: string, labels: MetricLabels = {}, value = 1, help?: string): void {
    if (help) this.describe(name, help);
    const id = metricId(name, labels);
    const existing = this.counters.get(id);
    if (existing) {
      existing.value += value;
    } else {
      this.counters.set(id, { name, labels: { ...labels }, value });
    }
  }

  setGauge(name: string, labels: MetricLabels, value: number, help?: string): void {
    if (help) this.describe(name, help);
    this.gauges.set(metricId(name, labels), { name, labels: { ...labels }, value });
  }

  addGauge(name: string, labels: MetricLabels, delta: number, help?: string): void {
    if (help) this.describe(name, help);
    const id = metricId(name, labels);
    const existing = this.gauges.get(id);
    if (existing) {
      existing.value += delta;
    } else {
      this.gauges.set(id, { name, labels: { ...labels }, value: delta });
    }
  }

  observeHistogram(
    name: string,
    labels: MetricLabels,
    value: number,
    buckets: number[] = DEFAULT_HTTP_BUCKETS,
    help?: string,
  ): void {
    if (help) this.describe(name, help);
    const id = metricId(name, labels);
    const existing = this.histograms.get(id);
    if (existing) {
      existing.sum += value;
      existing.count += 1;
      for (let index = 0; index < existing.buckets.length; index += 1) {
        if (value <= existing.buckets[index]) existing.counts[index] += 1;
      }
      return;
    }
    const counts = buckets.map((bucket) => (value <= bucket ? 1 : 0));
    this.histograms.set(id, {
      name,
      labels: { ...labels },
      buckets: [...buckets],
      counts,
      sum: value,
      count: 1,
    });
  }

  render(): string {
    const lines: string[] = [];
    const names = new Set<string>([
      ...[...this.counters.values()].map((item) => item.name),
      ...[...this.gauges.values()].map((item) => item.name),
      ...[...this.histograms.values()].map((item) => item.name),
    ]);

    for (const name of [...names].sort()) {
      const help = this.help.get(name);
      if (help) {
        lines.push(`# HELP ${name} ${help.replace(/\n/g, ' ')}`);
      }
      const counterSamples = [...this.counters.values()].filter((item) => item.name === name);
      if (counterSamples.length > 0) {
        lines.push(`# TYPE ${name} counter`);
        for (const sample of counterSamples) {
          lines.push(`${name}${formatLabels(sample.labels)} ${sample.value}`);
        }
      }
      const gaugeSamples = [...this.gauges.values()].filter((item) => item.name === name);
      if (gaugeSamples.length > 0) {
        lines.push(`# TYPE ${name} gauge`);
        for (const sample of gaugeSamples) {
          lines.push(`${name}${formatLabels(sample.labels)} ${sample.value}`);
        }
      }
      const histogramSamples = [...this.histograms.values()].filter((item) => item.name === name);
      if (histogramSamples.length > 0) {
        lines.push(`# TYPE ${name} histogram`);
        for (const sample of histogramSamples) {
          sample.buckets.forEach((bucket, index) => {
            lines.push(
              `${name}_bucket${formatLabels({ ...sample.labels, le: String(bucket) })} ${sample.counts[index]}`,
            );
          });
          lines.push(
            `${name}_bucket${formatLabels({ ...sample.labels, le: '+Inf' })} ${sample.count}`,
          );
          lines.push(`${name}_sum${formatLabels(sample.labels)} ${sample.sum}`);
          lines.push(`${name}_count${formatLabels(sample.labels)} ${sample.count}`);
        }
      }
    }
    return lines.join('\n');
  }
}

export const metrics = new MetricsRegistry();

export function normalizeMetricPath(rawPath: string): string {
  const pathOnly = rawPath.split('?')[0] || '/';
  const normalized = pathOnly
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/[0-9a-f]{16,}/gi, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:id');
  return normalized.length > 120 ? `${normalized.slice(0, 117)}...` : normalized;
}

export function renderProcessMetrics(): string {
  const memory = process.memoryUsage();
  const lines = [
    '# HELP process_uptime_seconds Process uptime in seconds',
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${process.uptime().toFixed(3)}`,
    '# HELP process_resident_memory_bytes Resident memory size in bytes',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${memory.rss}`,
    '# HELP nodejs_heap_size_used_bytes Process heap space used in bytes',
    '# TYPE nodejs_heap_size_used_bytes gauge',
    `nodejs_heap_size_used_bytes ${memory.heapUsed}`,
    '# HELP nodejs_heap_size_total_bytes Process heap space allocated in bytes',
    '# TYPE nodejs_heap_size_total_bytes gauge',
    `nodejs_heap_size_total_bytes ${memory.heapTotal}`,
    '# HELP testmind_build_info Build information',
    '# TYPE testmind_build_info gauge',
    `testmind_build_info{version="${APP_VERSION}"} 1`,
  ];
  return lines.join('\n');
}

export function renderQueueMetrics(queueCounts: Record<string, Record<string, number>>): string {
  const lines = [
    '# HELP testmind_queue_jobs Current BullMQ job counts by queue and state',
    '# TYPE testmind_queue_jobs gauge',
  ];
  for (const [queue, counts] of Object.entries(queueCounts).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const [state, value] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(
        `testmind_queue_jobs{queue="${escapeLabelValue(queue)}",state="${escapeLabelValue(state)}"} ${value}`,
      );
    }
  }
  return lines.join('\n');
}

export function renderAllMetrics(
  options: { queueCounts?: Record<string, Record<string, number>> } = {},
): string {
  const sections = [
    renderProcessMetrics(),
    renderQueueMetrics(options.queueCounts ?? {}),
    metrics.render(),
  ].filter(Boolean);
  return `${sections.join('\n')}\n`;
}

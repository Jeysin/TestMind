import { describe, expect, it } from 'vitest';
import { MetricsRegistry, normalizeMetricPath } from './metrics';

describe('MetricsRegistry', () => {
  it('renders counters, gauges and histograms in Prometheus text format', () => {
    const registry = new MetricsRegistry();
    registry.inc('http_requests_total', { method: 'GET', route: '/api/projects/:id' }, 2, 'Total');
    registry.setGauge('http_requests_in_flight', {}, 3, 'In flight');
    registry.observeHistogram(
      'http_request_duration_seconds',
      { method: 'GET', route: '/api/projects/:id' },
      0.02,
      [0.01, 0.1],
      'Duration',
    );
    const output = registry.render();
    expect(output).toContain('# TYPE http_requests_total counter');
    expect(output).toContain('http_requests_total{method="GET",route="/api/projects/:id"} 2');
    expect(output).toContain('# TYPE http_requests_in_flight gauge');
    expect(output).toContain('http_requests_in_flight 3');
    expect(output).toContain('# TYPE http_request_duration_seconds histogram');
    expect(output).toContain(
      'http_request_duration_seconds_bucket{le="0.01",method="GET",route="/api/projects/:id"} 0',
    );
    expect(output).toContain(
      'http_request_duration_seconds_bucket{le="0.1",method="GET",route="/api/projects/:id"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_bucket{le="+Inf",method="GET",route="/api/projects/:id"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/projects/:id"} 1',
    );
  });

  it('escapes label values', () => {
    const registry = new MetricsRegistry();
    registry.inc('test_metric', { path: 'a"b\\c\nd' });
    expect(registry.render()).toContain('test_metric{path="a\\"b\\\\c\\nd"} 1');
  });

  it('normalizes dynamic identifiers in paths', () => {
    expect(normalizeMetricPath('/api/projects/123/test-cases?x=1')).toBe(
      '/api/projects/:id/test-cases',
    );
    expect(normalizeMetricPath('/api/projects/01a2940f-f8a6-7a32-a4a5-6625b6780ff2/runs/42')).toBe(
      '/api/projects/:id/runs/:id',
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildFailureReasons,
  computeEndpointCoverage,
  computePassRate,
  endpointKey,
  normalizeEndpointPath,
  summarizeAssertions,
} from './run-stats';

describe('run-stats', () => {
  it('normalizes parameterized endpoint paths', () => {
    expect(normalizeEndpointPath('/todos/{id}')).toBe('/todos/{}');
    expect(normalizeEndpointPath('/todos/:id/complete')).toBe('/todos/{}/complete');
    expect(normalizeEndpointPath('todos')).toBe('/todos');
    expect(endpointKey('get', '/todos/{todoId}')).toBe('GET /todos/{}');
  });

  it('computes endpoint coverage against the system model', () => {
    const coverage = computeEndpointCoverage(
      [
        { method: 'GET', path: '/todos' },
        { method: 'POST', path: '/todos' },
        { method: 'POST', path: '/todos/{id}/complete' },
      ],
      [
        { method: 'GET', path: '/todos' },
        { method: 'POST', path: '/todos' },
        { method: 'GET', path: '/todos/{id}' },
        { method: 'DELETE', path: '/todos/{id}' },
      ],
    );
    expect(coverage.covered).toBe(2);
    expect(coverage.total).toBe(4);
    expect(coverage.ratio).toBe(0.5);
    expect(coverage.uncovered).toEqual(['GET /todos/{}', 'DELETE /todos/{}']);
  });

  it('returns zero ratio when no endpoints exist', () => {
    expect(computeEndpointCoverage([], [])).toEqual({
      covered: 0,
      total: 0,
      ratio: 0,
      uncovered: [],
    });
  });

  it('aggregates failure reasons from assertions and errors', () => {
    const reasons = buildFailureReasons([
      {
        assertionResults: [
          { type: 'status', passed: false, message: 'expected status 200, got 500' },
          { type: 'status', passed: true },
        ],
      },
      {
        assertionResults: [
          { type: 'status', passed: false, message: 'expected status 200, got 500' },
          { type: 'jsonField', passed: false, message: '$.id value mismatch' },
        ],
      },
      { error: 'Request timed out after 15000ms' },
    ]);
    expect(reasons).toEqual([
      { reason: 'expected status 200, got 500', count: 2 },
      { reason: '$.id value mismatch', count: 1 },
      { reason: 'error: Request timed out after 15000ms', count: 1 },
    ]);
  });

  it('computes pass rate and assertion summary safely', () => {
    expect(computePassRate(0, 0)).toBe(0);
    expect(computePassRate(3, 4)).toBe(0.75);
    expect(summarizeAssertions([{ passed: true }, { passed: false }, {}])).toEqual({
      total: 3,
      passed: 1,
      failed: 2,
    });
  });
});

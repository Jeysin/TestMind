import { describe, expect, it } from 'vitest';
import { defaultPlanPassCriteria, roleAtLeast, uuidv7 } from './index';

describe('shared helpers', () => {
  it('generates UUIDv7 values with non-decreasing timestamp prefixes', () => {
    const first = uuidv7();
    const second = uuidv7();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const timestampFirst = first.replace(/-/g, '').slice(0, 12);
    const timestampSecond = second.replace(/-/g, '').slice(0, 12);
    expect(timestampSecond >= timestampFirst).toBe(true);
  });

  it('compares project roles', () => {
    expect(roleAtLeast('owner', 'admin')).toBe(true);
    expect(roleAtLeast('admin', 'admin')).toBe(true);
    expect(roleAtLeast('member', 'admin')).toBe(false);
    expect(roleAtLeast('viewer', 'viewer')).toBe(true);
  });

  it('provides strict default plan pass criteria', () => {
    expect(defaultPlanPassCriteria()).toEqual({
      minPassRate: 1,
      minCoverage: 1,
      maxHighRiskFailures: 0,
    });
  });
});

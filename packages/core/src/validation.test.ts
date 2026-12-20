import { describe, expect, it } from 'vitest';
import type { NormalizedEndpoint } from './openapi';
import {
  assertionStrength,
  computeCoverage,
  dedupeGeneratedCases,
  type GeneratedApiCase,
  validateApiCase,
} from './validation';

const endpoints: NormalizedEndpoint[] = [
  {
    method: 'POST',
    path: '/todos',
    tags: ['todos'],
    parameters: [],
    successCode: 201,
    requiresAuth: true,
    source: 'openapi',
    riskLevel: 'medium',
  },
  {
    method: 'GET',
    path: '/todos/{id}',
    tags: ['todos'],
    parameters: [],
    successCode: 200,
    requiresAuth: true,
    source: 'openapi',
    riskLevel: 'low',
  },
];

function makeCase(overrides: Partial<GeneratedApiCase> = {}): GeneratedApiCase {
  return {
    method: 'POST',
    path: '/todos',
    scenario: 'positive',
    title: 'create todo',
    request: { body: { title: 'demo' }, auth: true },
    assertions: [
      { type: 'status', expected: 201 },
      { type: 'jsonRequired', path: '$', fields: ['id'] },
    ],
    ...overrides,
  };
}

describe('validateApiCase', () => {
  it('accepts a valid case and scores assertion strength', () => {
    const result = validateApiCase(makeCase(), endpoints);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.assertionStrength).toBe(2);
    expect(result.signature).toBe('POST /todos::positive');
  });

  it('rejects unknown endpoints, missing assertions and bad path params', () => {
    const result = validateApiCase(
      makeCase({
        method: 'GET',
        path: '/todos/{id}',
        request: { auth: true },
        assertions: [],
      }),
      endpoints,
    );
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('at least one assertion');
    expect(result.errors.join(' ')).toContain('missing path parameter: id');
  });

  it('rejects undefined variable placeholders', () => {
    const result = validateApiCase(
      makeCase({
        request: { body: { title: '{{title}}' }, auth: true },
        assertions: [{ type: 'status', expected: 201 }],
      }),
      endpoints,
    );
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('undefined variable placeholder: {{title}}');
  });

  it('scores assertion strengths from 1 to 4', () => {
    expect(assertionStrength([{ type: 'status', expected: 200 }])).toBe(1);
    expect(
      assertionStrength([
        { type: 'status', expected: 200 },
        { type: 'jsonType', path: '$', expected: 'object' },
      ]),
    ).toBe(2);
    expect(
      assertionStrength([
        { type: 'status', expected: 200 },
        { type: 'jsonField', path: '$.id' },
      ]),
    ).toBe(3);
    expect(
      assertionStrength([
        { type: 'status', expected: 200 },
        { type: 'responseTime', expected: 500 },
      ]),
    ).toBe(4);
  });

  it('dedupes by method + path + scenario and computes coverage', () => {
    const cases = [
      makeCase(),
      makeCase({ title: 'duplicate' }),
      makeCase({
        method: 'GET',
        path: '/todos/{id}',
        scenario: 'not_found',
        request: { pathParams: { id: '999' } },
      }),
    ];
    const { unique, duplicates } = dedupeGeneratedCases(cases);
    expect(unique).toHaveLength(2);
    expect(duplicates).toHaveLength(1);
    const coverage = computeCoverage(unique, endpoints);
    expect(coverage.ratio).toBe(1);
    expect(coverage.uncovered).toEqual([]);
  });
});

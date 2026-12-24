import { describe, expect, it } from 'vitest';
import { repairGeneratedCase } from './case-quality';
import type { NormalizedEndpoint } from './openapi';
import { type GeneratedApiCase, validateApiCase } from './validation';

const endpoints: NormalizedEndpoint[] = [
  {
    method: 'POST',
    path: '/members/{memberId}/cards',
    tags: ['members'],
    parameters: [],
    successCode: 200,
    requiresAuth: true,
    source: 'openapi',
    riskLevel: 'medium',
  },
];

describe('repairGeneratedCase', () => {
  it('infers malformed assertion types and declares undefined variables', () => {
    const { testCase, repairs } = repairGeneratedCase(
      {
        method: 'post',
        path: '/members/{memberId}/cards',
        scenario: 'happy',
        title: '',
        request: {
          pathParams: {},
          query: {},
          headers: {},
          body: { cardId: '{{cardId}}' },
          auth: true,
        },
        assertions: [{ expected: '200' }, { path: '$', fields: ['id'] }, { path: '$.id' }],
      } as unknown as GeneratedApiCase,
      endpoints,
    );

    expect(testCase.method).toBe('POST');
    expect(testCase.scenario).toBe('positive');
    expect(testCase.title).toContain('POST /members/{memberId}/cards');
    expect(testCase.request.pathParams).toEqual({ memberId: '1' });
    expect(testCase.variables?.some((item) => item.name === 'cardId')).toBe(true);
    expect(testCase.assertions.map((item) => item.type)).toEqual([
      'status',
      'jsonRequired',
      'jsonField',
    ]);
    expect(repairs.length).toBeGreaterThan(0);
    expect(validateApiCase(testCase, endpoints).valid).toBe(true);
  });

  it('aligns success status to endpoint successCode and fills not_found path params', () => {
    const { testCase } = repairGeneratedCase(
      {
        method: 'POST',
        path: '/members/{memberId}/cards',
        scenario: 'not_found',
        title: 'not found',
        request: { pathParams: {}, auth: true },
        assertions: [{ type: 'status', expected: 200 }],
      },
      endpoints,
    );
    expect(testCase.assertions).toEqual([{ type: 'status', expected: 404 }]);
    expect(testCase.request.pathParams).toEqual({ memberId: '999999' });
  });
});

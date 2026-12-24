import type { SystemModelLike } from '@testmind/ai';
import { describe, expect, it } from 'vitest';
import { runCasesInSandbox } from './sandbox-runner';

const model: SystemModelLike = {
  title: 'member-manager',
  version: '1.0.0',
  summary: '',
  riskProfile: {},
  schemas: {},
  flows: [],
  endpoints: [
    {
      method: 'GET',
      path: '/member/api/queryCount',
      tags: ['member'],
      parameters: [],
      successCode: 200,
      requiresAuth: true,
      source: 'openapi',
      riskLevel: 'medium',
    },
    {
      method: 'POST',
      path: '/member/api/saveRule',
      tags: ['member'],
      parameters: [],
      successCode: 200,
      requiresAuth: false,
      source: 'openapi',
      riskLevel: 'medium',
    },
    {
      method: 'GET',
      path: '/member/api/detail/{id}',
      tags: ['member'],
      parameters: [{ name: 'id', in: 'path', required: true }],
      successCode: 200,
      requiresAuth: false,
      source: 'openapi',
      riskLevel: 'medium',
    },
  ],
} as unknown as SystemModelLike;

describe('runCasesInSandbox', () => {
  it('routes deep API paths and evaluates contract expectations instead of fixed CRUD defaults', async () => {
    const results = await runCasesInSandbox(model, [
      {
        method: 'GET',
        path: '/member/api/queryCount',
        scenario: 'positive',
        title: 'query count',
        request: { pathParams: {}, query: {}, headers: {}, auth: true },
        assertions: [{ type: 'status', expected: 200 }],
      },
      {
        method: 'POST',
        path: '/member/api/saveRule',
        scenario: 'positive',
        title: 'save rule',
        request: { pathParams: {}, query: {}, headers: {}, body: {}, auth: true },
        assertions: [{ type: 'status', expected: 200 }],
      },
      {
        method: 'GET',
        path: '/member/api/detail/{id}',
        scenario: 'not_found',
        title: 'detail not found',
        request: { pathParams: { id: '999999' }, query: {}, headers: {}, auth: true },
        assertions: [{ type: 'status', expected: 404 }],
      },
    ]);
    expect(results.get('GET /member/api/queryCount::positive')?.passed).toBe(true);
    expect(results.get('POST /member/api/saveRule::positive')?.passed).toBe(true);
    expect(results.get('GET /member/api/detail/{id}::not_found')?.passed).toBe(true);
  });
});

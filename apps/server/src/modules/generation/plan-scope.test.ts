import { describe, expect, it } from 'vitest';
import { filterEndpointsByPlanScope, parseEndpointRef } from './plan-scope';

const endpoints = [
  { method: 'GET', path: '/todos' },
  { method: 'POST', path: '/todos' },
  { method: 'GET', path: '/todos/{id}' },
  { method: 'DELETE', path: '/todos/{id}' },
  { method: 'POST', path: '/auth/login' },
];

describe('plan-scope', () => {
  it('parses METHOD /path references', () => {
    expect(parseEndpointRef('get /todos/')).toEqual({ method: 'GET', path: '/todos' });
    expect(parseEndpointRef('POST /auth/login')).toEqual({
      method: 'POST',
      path: '/auth/login',
    });
    expect(parseEndpointRef('invalid')).toBeNull();
  });

  it('returns all endpoints when scope has no endpoint list', () => {
    expect(filterEndpointsByPlanScope(endpoints, { endpoints: [], excluded: [] })).toHaveLength(5);
    expect(filterEndpointsByPlanScope(endpoints, null)).toHaveLength(5);
  });

  it('keeps only scoped endpoints and matches parameterized paths', () => {
    const filtered = filterEndpointsByPlanScope(endpoints, {
      endpoints: ['GET /todos', 'DELETE /todos/:id'],
      excluded: [],
    });
    expect(filtered).toEqual([
      { method: 'GET', path: '/todos' },
      { method: 'DELETE', path: '/todos/{id}' },
    ]);
  });

  it('applies excluded endpoints even when they are listed in scope', () => {
    const filtered = filterEndpointsByPlanScope(endpoints, {
      endpoints: ['GET /todos', 'POST /todos'],
      excluded: ['POST /todos'],
    });
    expect(filtered).toEqual([{ method: 'GET', path: '/todos' }]);
  });

  it('excludes endpoints when no explicit include list is provided', () => {
    const filtered = filterEndpointsByPlanScope(endpoints, {
      endpoints: [],
      excluded: ['POST /auth/login'],
    });
    expect(filtered).toHaveLength(4);
    expect(filtered.some((item) => item.path === '/auth/login')).toBe(false);
  });
});

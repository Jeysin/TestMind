import { describe, expect, it } from 'vitest';
import { classifyCaseImpact, deriveCoverageGaps, getFieldValue } from './impact';
import type { OpenApiChange } from './openapi-diff';

function change(
  partial: Partial<OpenApiChange> & { id: string; kind: OpenApiChange['kind'] },
): OpenApiChange {
  return {
    severity: 'breaking',
    breaking: true,
    location: 'endpoint',
    description: partial.kind,
    ...partial,
  };
}

const changes: OpenApiChange[] = [
  change({
    id: 'chg-1',
    kind: 'endpoint_removed',
    method: 'DELETE',
    path: '/todos/{id}',
    description: '删除接口：DELETE /todos/{id}',
  }),
  change({
    id: 'chg-2',
    kind: 'request_field_type_changed',
    method: 'POST',
    path: '/todos',
    field: 'priority',
    before: 'integer',
    after: 'string',
    location: 'request',
    description: '请求字段类型变更：POST /todos - priority（integer → string）',
  }),
  change({
    id: 'chg-3',
    kind: 'response_field_enum_changed',
    method: 'GET',
    path: '/todos/{id}',
    field: 'status',
    before: ['open', 'done'],
    after: ['open', 'in_progress'],
    location: 'response',
    description: '响应字段枚举值变更：GET /todos/{id} - status',
  }),
  change({
    id: 'chg-4',
    kind: 'response_field_type_changed',
    method: 'GET',
    path: '/todos/{id}',
    field: 'priority',
    before: 'integer',
    after: 'string',
    location: 'response',
    description: '响应字段类型变更：GET /todos/{id} - priority（integer → string）',
  }),
  change({
    id: 'chg-5',
    kind: 'endpoint_added',
    method: 'GET',
    path: '/todos/stats',
    severity: 'non_breaking',
    breaking: false,
    description: '新增接口：GET /todos/stats',
  }),
];

describe('impact classification', () => {
  it('marks cases of removed endpoints as will_fail', () => {
    const result = classifyCaseImpact(
      {
        id: 'c1',
        name: 'delete todo',
        method: 'DELETE',
        path: '/todos/{id}',
        request: {},
        assertions: [{ type: 'status', expected: 204 }],
      },
      changes,
    );
    expect(result.category).toBe('will_fail');
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
    expect(result.changeIds).toContain('chg-1');
    expect(result.needsReview).toBe(false);
  });

  it('detects request type mismatch and skips negative cases expecting 4xx', () => {
    const positive = classifyCaseImpact(
      {
        id: 'c2',
        name: 'create todo',
        method: 'POST',
        path: '/todos',
        request: { body: { title: 'demo', priority: 1 } },
        assertions: [{ type: 'status', expected: 201 }],
      },
      changes,
    );
    expect(positive.category).toBe('will_fail');
    expect(positive.reasons.join(';')).toContain('priority');

    const negative = classifyCaseImpact(
      {
        id: 'c3',
        name: 'create todo negative',
        method: 'POST',
        path: '/todos',
        request: { body: {} },
        assertions: [{ type: 'status', expected: 400 }],
      },
      changes,
    );
    expect(negative.category).toBeNull();
  });

  it('marks assertion_update when assertions reference changed response fields', () => {
    const result = classifyCaseImpact(
      {
        id: 'c4',
        name: 'get todo status',
        method: 'GET',
        path: '/todos/{id}',
        request: {},
        assertions: [
          { type: 'status', expected: 200 },
          { type: 'jsonField', path: '$.status', expected: 'done' },
        ],
      },
      changes,
    );
    expect(result.category).toBe('assertion_update');
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
    expect(result.reasons.join(';')).toContain('status');
  });

  it('marks needs_review conservatively when response changed but assertion is not direct', () => {
    const result = classifyCaseImpact(
      {
        id: 'c5',
        name: 'get todo basic',
        method: 'GET',
        path: '/todos/{id}',
        request: {},
        assertions: [
          { type: 'status', expected: 200 },
          { type: 'jsonRequired', path: '$', fields: ['id', 'title'] },
        ],
      },
      changes,
    );
    expect(result.category).toBe('needs_review');
    expect(result.needsReview).toBe(true);
    expect(result.confidence).toBeLessThan(0.7);
  });

  it('derives coverage gaps for added endpoints', () => {
    const gaps = deriveCoverageGaps(changes);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({
      method: 'GET',
      path: '/todos/stats',
      changeIds: ['chg-5'],
    });
    expect(gaps[0].needsReview).toBe(false);
  });

  it('reads nested and array field values from request bodies', () => {
    expect(getFieldValue({ title: 'demo', priority: 1 }, 'priority')).toEqual({
      exists: true,
      value: 1,
    });
    expect(getFieldValue({ items: [{ price: 10 }] }, 'items[].price')).toEqual({
      exists: true,
      value: 10,
    });
    expect(getFieldValue({ title: 'demo' }, 'priority').exists).toBe(false);
    expect(getFieldValue([{ id: 1 }], '[].id')).toEqual({ exists: true, value: 1 });
  });
});

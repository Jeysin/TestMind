import type { OpenApiChange } from '@testmind/core';
import { describe, expect, it } from 'vitest';
import { analyzeImpact, type ImpactInputCase } from './impact-analyzer';

const changes: OpenApiChange[] = [
  {
    id: 'chg-1',
    kind: 'endpoint_removed',
    severity: 'breaking',
    breaking: true,
    location: 'endpoint',
    method: 'DELETE',
    path: '/todos/{id}',
    description: '删除接口：DELETE /todos/{id}',
  },
  {
    id: 'chg-2',
    kind: 'request_field_type_changed',
    severity: 'breaking',
    breaking: true,
    location: 'request',
    method: 'POST',
    path: '/todos',
    field: 'priority',
    before: 'integer',
    after: 'string',
    description: '请求字段类型变更：POST /todos - priority',
  },
  {
    id: 'chg-3',
    kind: 'endpoint_added',
    severity: 'non_breaking',
    breaking: false,
    location: 'endpoint',
    method: 'GET',
    path: '/todos/stats',
    description: '新增接口：GET /todos/stats',
  },
];

const cases: ImpactInputCase[] = [
  {
    id: 'case-1',
    name: 'Delete todo',
    method: 'DELETE',
    path: '/todos/{id}',
    scenario: 'positive',
    version: 2,
    request: {},
    assertions: [{ type: 'status', expected: 204 }],
  },
  {
    id: 'case-2',
    name: 'Create todo',
    method: 'POST',
    path: '/todos',
    scenario: 'positive',
    version: 1,
    request: { body: { title: 'demo', priority: 1 } },
    assertions: [{ type: 'status', expected: 201 }],
  },
  {
    id: 'case-3',
    name: 'Create todo negative',
    method: 'POST',
    path: '/todos',
    scenario: 'negative',
    version: 1,
    request: { body: {} },
    assertions: [{ type: 'status', expected: 400 }],
  },
];

const flows = [
  { name: 'todos', endpointRefs: ['POST /todos', 'DELETE /todos/{id}'] },
  { name: 'stats', endpointRefs: ['GET /todos/stats'] },
];

const requirements = [{ id: 'req-1', title: 'Todo CRUD', linkedCaseIds: ['case-1', 'case-2'] }];

describe('impact analyzer', () => {
  it('classifies affected cases, coverage gaps and traceability', () => {
    const result = analyzeImpact({ cases, changes, flows, requirements });
    expect(result.degraded).toBe(false);
    expect(result.summary.totalCases).toBe(3);
    expect(result.summary.affectedCases).toBe(2);
    expect(result.summary.willFail).toBe(2);
    expect(result.summary.coverageGap).toBe(1);
    expect(result.summary.unaffected).toBe(1);
    expect(result.summary.flowsAffected).toEqual(expect.arrayContaining(['todos', 'stats']));
    expect(result.summary.requirementsAffected.map((item) => item.id)).toEqual(['req-1']);

    const deleteItem = result.items.find((item) => item.caseId === 'case-1');
    expect(deleteItem?.category).toBe('will_fail');
    expect(deleteItem?.caseVersion).toBe(2);
    expect(deleteItem?.flows).toContain('todos');
    expect(deleteItem?.requirements.map((item) => item.id)).toEqual(['req-1']);

    const gapItem = result.items.find((item) => item.category === 'coverage_gap');
    expect(gapItem?.caseId).toBeNull();
    expect(gapItem?.path).toBe('/todos/stats');
    expect(gapItem?.flows).toEqual(['stats']);
  });

  it('marks suspected endpoints as needs_review when degraded', () => {
    const degradedChanges: OpenApiChange[] = [
      {
        id: 'chg-1',
        kind: 'code_file_changed',
        severity: 'info',
        breaking: false,
        location: 'code',
        field: 'src/routes/todos.ts',
        description: '文件变更：M src/routes/todos.ts',
      },
    ];
    const result = analyzeImpact({
      cases: [cases[1]],
      changes: degradedChanges,
      flows,
      requirements,
      degraded: true,
      confidence: 0.4,
      suspectedEndpoints: ['POST /todos'],
      degradedReason: '未识别到路由级变更',
    });
    expect(result.degraded).toBe(true);
    expect(result.summary.needsReview).toBe(1);
    expect(result.summary.affectedCases).toBe(1);
    const item = result.items[0];
    expect(item.category).toBe('needs_review');
    expect(item.needsReview).toBe(true);
    expect(item.confidence).toBe(0.4);
    expect(item.reasons.join(';')).toContain('降级');
  });

  it('adds a global needs_review item when degraded and no suspected endpoints match', () => {
    const result = analyzeImpact({
      cases: [cases[1]],
      changes: [
        {
          id: 'chg-1',
          kind: 'degraded',
          severity: 'info',
          breaking: false,
          location: 'code',
          description: '无法解析变更',
        },
      ],
      flows: [],
      requirements: [],
      degraded: true,
      confidence: 0.3,
      suspectedEndpoints: [],
      degradedReason: '无法解析变更',
    });
    const globalItem = result.items.find((item) => item.caseId === null);
    expect(globalItem?.category).toBe('needs_review');
    expect(globalItem?.confidence).toBeLessThanOrEqual(0.3);
  });
});

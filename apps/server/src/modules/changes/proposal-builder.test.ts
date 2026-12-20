import type { OpenApiChange } from '@testmind/core';
import { describe, expect, it } from 'vitest';
import {
  buildFixtureProposal,
  buildNewCaseProposal,
  type CaseSnapshotLike,
  convertToType,
} from './proposal-builder';

const changes: OpenApiChange[] = [
  {
    id: 'chg-1',
    kind: 'request_field_type_changed',
    severity: 'breaking',
    breaking: true,
    location: 'request',
    method: 'POST',
    path: '/todos',
    field: 'priority',
    before: 'integer',
    after: 'string',
    description: '请求字段类型变更：POST /todos - priority（integer → string）',
  },
  {
    id: 'chg-2',
    kind: 'response_field_enum_changed',
    severity: 'breaking',
    breaking: true,
    location: 'response',
    method: 'POST',
    path: '/todos',
    field: 'status',
    before: ['open', 'done'],
    after: ['open', 'in_progress'],
    description: '响应字段枚举值变更：POST /todos - status',
  },
];

describe('proposal builder', () => {
  it('updates request body values and assertions for fixture proposals', () => {
    const current: CaseSnapshotLike = {
      name: 'Create todo',
      description: 'existing case',
      method: 'POST',
      path: '/todos',
      scenario: 'positive',
      request: { pathParams: {}, query: {}, headers: {}, body: { title: 'demo', priority: 1 } },
      assertions: [
        { type: 'status', expected: 201 },
        { type: 'jsonField', path: '$.status', expected: 'done' },
        { type: 'jsonRequired', path: '$', fields: ['id', 'status'] },
      ],
      variables: [],
      tags: ['positive'],
      scripts: {},
      extractions: [],
    };
    const result = buildFixtureProposal(current, changes, ['请求字段类型变更', '响应枚举变更']);
    const request = result.proposedCase.request as { body: Record<string, unknown> };
    expect(request.body.priority).toBe('1');
    const assertions = result.proposedCase.assertions as Array<Record<string, unknown>>;
    const statusAssertion = assertions.find(
      (item) => item.type === 'jsonField' && item.path === '$.status',
    );
    expect(statusAssertion?.expected).toBe('open');
    expect(result.proposedCase.tags).toEqual(expect.arrayContaining(['change-sync']));
    expect(String(result.proposedCase.description)).toContain('[变更同步]');
    expect(result.changeSummary).toContain('变更同步');
    // original snapshot is not mutated
    expect((current.request as { body: Record<string, unknown> }).body.priority).toBe(1);
  });

  it('marks removed endpoints as deprecated and removes assertions for removed response fields', () => {
    const current: CaseSnapshotLike = {
      name: 'Delete todo',
      method: 'DELETE',
      path: '/todos/{id}',
      scenario: 'positive',
      request: {},
      assertions: [
        { type: 'status', expected: 204 },
        { type: 'jsonField', path: '$.status', expected: 'open' },
      ],
      tags: [],
    };
    const removedEndpoint = buildFixtureProposal(
      current,
      [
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
      ],
      ['接口已删除'],
    );
    expect(removedEndpoint.proposedCase.tags).toContain('deprecated');

    const removedField = buildFixtureProposal(
      current,
      [
        {
          id: 'chg-2',
          kind: 'response_field_removed',
          severity: 'breaking',
          breaking: true,
          location: 'response',
          method: 'DELETE',
          path: '/todos/{id}',
          field: 'status',
          description: '响应字段已删除：DELETE /todos/{id} - status',
        },
      ],
      ['响应字段已删除'],
    );
    const assertions = removedField.proposedCase.assertions as Array<Record<string, unknown>>;
    expect(assertions).toHaveLength(1);
    expect(assertions[0].type).toBe('status');
  });

  it('builds a new case proposal for an added endpoint', () => {
    const schemas = {
      Stats: {
        type: 'object',
        required: ['total'],
        properties: { total: { type: 'integer' } },
      },
    };
    const result = buildNewCaseProposal(
      {
        method: 'GET',
        path: '/todos/stats',
        responseSchema: { $ref: '#/components/schemas/Stats' },
        successCode: 200,
        requiresAuth: true,
      },
      schemas,
      '新增接口 GET /todos/stats',
    );
    expect(result.title).toContain('GET /todos/stats');
    expect(result.proposedCase.method).toBe('GET');
    expect(result.proposedCase.path).toBe('/todos/stats');
    expect(result.proposedCase.request).toMatchObject({ auth: true });
    const assertions = result.proposedCase.assertions as Array<Record<string, unknown>>;
    expect(assertions).toEqual(
      expect.arrayContaining([
        { type: 'status', expected: 200 },
        { type: 'jsonRequired', path: '$', fields: ['total'] },
      ]),
    );
  });

  it('converts sample values to target types', () => {
    expect(convertToType(1, 'string')).toBe('1');
    expect(convertToType('12', 'integer')).toBe(12);
    expect(convertToType('abc', 'number')).toBe(1);
    expect(convertToType('true', 'boolean')).toBe(true);
    expect(convertToType(1, 'array')).toEqual([]);
  });
});

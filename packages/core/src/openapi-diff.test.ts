import { describe, expect, it } from 'vitest';
import { type DiffModel, diffSystemModels } from './openapi-diff';

function baseModel(): DiffModel {
  return {
    schemas: {
      Todo: {
        type: 'object',
        required: ['id', 'title', 'status'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          status: { type: 'string', enum: ['open', 'done'] },
          priority: { type: 'integer' },
        },
      },
      TodoInput: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string' },
          priority: { type: 'integer' },
        },
      },
    },
    endpoints: [
      {
        method: 'GET',
        path: '/todos',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'done'] } },
        ],
        responseSchema: { type: 'array', items: { $ref: '#/components/schemas/Todo' } },
        successCode: 200,
        requiresAuth: true,
      },
      {
        method: 'GET',
        path: '/todos/{id}',
        responseSchema: { $ref: '#/components/schemas/Todo' },
        successCode: 200,
        requiresAuth: true,
      },
      {
        method: 'POST',
        path: '/todos',
        requestSchema: { $ref: '#/components/schemas/TodoInput' },
        responseSchema: { $ref: '#/components/schemas/Todo' },
        successCode: 201,
        requiresAuth: true,
      },
      {
        method: 'DELETE',
        path: '/todos/{id}',
        successCode: 204,
        requiresAuth: true,
      },
    ],
  };
}

describe('openapi diff engine', () => {
  it('detects removed and added endpoints', () => {
    const before = baseModel();
    const after = baseModel();
    after.endpoints = after.endpoints.filter(
      (item) => !(item.method === 'DELETE' && item.path === '/todos/{id}'),
    );
    after.endpoints.push({
      method: 'GET',
      path: '/todos/stats',
      responseSchema: { type: 'object', properties: { total: { type: 'integer' } } },
      successCode: 200,
      requiresAuth: true,
    });
    const result = diffSystemModels(before, after);
    const removed = result.changes.find((item) => item.kind === 'endpoint_removed');
    const added = result.changes.find((item) => item.kind === 'endpoint_added');
    expect(removed?.path).toBe('/todos/{id}');
    expect(removed?.breaking).toBe(true);
    expect(added?.path).toBe('/todos/stats');
    expect(added?.breaking).toBe(false);
    expect(result.endpoints.removed).toEqual(['DELETE /todos/{id}']);
    expect(result.endpoints.added).toEqual(['GET /todos/stats']);
    expect(result.summary.breaking).toBeGreaterThanOrEqual(1);
  });

  it('detects field type, enum, required and parameter changes', () => {
    const before = baseModel();
    const after = baseModel();
    const todo = after.schemas.Todo as {
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    todo.properties.status.enum = ['open', 'in_progress'];
    todo.properties.priority.type = 'string';
    const input = after.schemas.TodoInput as {
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    input.required = ['title', 'priority'];
    input.properties.category = { type: 'string' };
    const listEndpoint = after.endpoints.find(
      (item) => item.method === 'GET' && item.path === '/todos',
    );
    const params = listEndpoint?.parameters as Array<Record<string, unknown>>;
    (params[0].schema as Record<string, unknown>).enum = ['open'];
    (params[0] as Record<string, unknown>).required = true;

    const result = diffSystemModels(before, after);
    const kinds = result.changes.map(
      (item) => `${item.kind}:${item.field ?? item.parameter ?? ''}`,
    );
    expect(kinds).toContain('response_field_enum_changed:status');
    expect(kinds).toContain('response_field_type_changed:priority');
    expect(kinds).toContain('request_field_required_added:priority');
    expect(kinds).toContain('request_field_added:category');
    expect(kinds).toContain('parameter_required:status');
    expect(kinds).toContain('parameter_changed:status');
    expect(result.summary.breaking).toBeGreaterThan(0);
    expect(result.endpoints.changed).toContain('GET /todos');
    expect(result.endpoints.changed).toContain('POST /todos');
  });

  it('detects removed fields and status code / security changes', () => {
    const before = baseModel();
    const after = baseModel();
    const input = after.schemas.TodoInput as {
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    delete input.properties.priority;
    const postEndpoint = after.endpoints.find(
      (item) => item.method === 'POST' && item.path === '/todos',
    );
    if (postEndpoint) {
      postEndpoint.successCode = 200;
      postEndpoint.requiresAuth = false;
    }
    const result = diffSystemModels(before, after);
    const kinds = result.changes.map((item) => item.kind);
    expect(kinds).toContain('request_field_removed');
    expect(kinds).toContain('status_code_changed');
    expect(kinds).toContain('security_changed');
    const statusChange = result.changes.find((item) => item.kind === 'status_code_changed');
    expect(statusChange?.before).toBe(201);
    expect(statusChange?.after).toBe(200);
    expect(statusChange?.breaking).toBe(true);
  });

  it('returns an empty result for identical models', () => {
    const result = diffSystemModels(baseModel(), baseModel());
    expect(result.changes).toEqual([]);
    expect(result.summary).toEqual({ total: 0, breaking: 0, nonBreaking: 0, info: 0 });
    expect(result.endpoints).toEqual({ added: [], removed: [], changed: [] });
  });
});

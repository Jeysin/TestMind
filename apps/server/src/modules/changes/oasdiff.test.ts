import { describe, expect, it } from 'vitest';
import { parseOasdiffJson } from './oasdiff';

describe('oasdiff JSON adapter', () => {
  it('maps oasdiff output into normalized changes', () => {
    const changes = parseOasdiffJson([
      {
        id: 'api-path-deleted',
        text: 'api path removed without deprecation',
        level: 'ERR',
        operation: '',
        path: '/todos/{id}',
        section: 'paths',
      },
      {
        id: 'request-property-type-changed',
        text: "the type of the request property 'priority' changed from 'integer' to 'string'",
        level: 'ERR',
        operation: 'POST',
        path: '/todos',
        source: 'request',
        details: { property: 'priority', before: 'integer', after: 'string' },
      },
      {
        id: 'response-property-enum-value-removed',
        text: "the enum value 'done' was removed from the response property 'status'",
        level: 'ERR',
        operation: 'GET',
        path: '/todos/{id}',
        source: 'response',
        details: { property: 'status' },
      },
      {
        id: 'new-endpoint',
        text: 'new endpoint added',
        level: 'INFO',
        operation: 'GET',
        path: '/todos/stats',
      },
    ]);
    expect(changes).toHaveLength(4);
    expect(changes[0]).toMatchObject({
      id: 'chg-1',
      kind: 'endpoint_removed',
      severity: 'breaking',
      breaking: true,
      path: '/todos/{id}',
    });
    expect(changes[1]).toMatchObject({
      kind: 'request_field_type_changed',
      location: 'request',
      method: 'POST',
      path: '/todos',
      field: 'priority',
      before: 'integer',
      after: 'string',
      breaking: true,
    });
    expect(changes[2]).toMatchObject({
      kind: 'response_field_enum_changed',
      location: 'response',
      field: 'status',
    });
    expect(changes[3]).toMatchObject({
      kind: 'endpoint_added',
      severity: 'info',
      breaking: false,
      method: 'GET',
      path: '/todos/stats',
    });
  });

  it('accepts wrapped payloads and ignores invalid entries', () => {
    const changes = parseOasdiffJson({
      changes: [
        null,
        'bad',
        {
          id: 'parameter-required-changed',
          text: "the parameter 'status' became required",
          level: 'ERR',
          operation: 'GET',
          path: '/todos',
          details: { parameter: 'status', in: 'query' },
        },
      ],
    });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'parameter_required',
      location: 'parameter',
      parameter: 'status',
      parameterIn: 'query',
      breaking: true,
    });
  });
});

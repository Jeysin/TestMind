import { describe, expect, it } from 'vitest';
import { parseOpenApiDocument } from './openapi';

const OPENAPI = `
openapi: 3.1.0
info:
  title: Demo API
  version: 1.0.0
security:
  - bearerAuth: []
paths:
  /health:
    get:
      security: []
      responses:
        '200':
          description: ok
  /todos:
    get:
      tags: [todos]
      responses:
        '200':
          description: list
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/Todo'
    post:
      tags: [todos]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [title]
              properties:
                title: { type: string }
      responses:
        '201':
          description: created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Todo'
  /todos/{id}:
    parameters:
      - name: id
        in: path
        required: true
        schema: { type: string }
    delete:
      tags: [todos]
      responses:
        '204': { description: deleted }
components:
  schemas:
    Todo:
      type: object
      required: [id, title]
      properties:
        id: { type: string }
        title: { type: string }
`;

describe('parseOpenApiDocument', () => {
  it('normalizes OpenAPI 3.x endpoints, flows and risks', () => {
    const model = parseOpenApiDocument(OPENAPI);
    expect(model.title).toBe('Demo API');
    expect(model.endpoints).toHaveLength(4);
    expect(model.schemas.Todo).toBeDefined();

    const health = model.endpoints.find((e) => e.path === '/health');
    expect(health?.requiresAuth).toBe(false);
    expect(health?.riskLevel).toBe('low');

    const create = model.endpoints.find((e) => e.method === 'POST' && e.path === '/todos');
    expect(create?.requiresAuth).toBe(true);
    expect(create?.successCode).toBe(201);
    expect(create?.requestSchema).toBeDefined();
    expect(create?.riskLevel).toBe('medium');

    const remove = model.endpoints.find((e) => e.method === 'DELETE');
    expect(remove?.riskLevel).toBe('high');

    expect(model.flows).toHaveLength(2);
    const todosFlow = model.flows.find((flow) => flow.name === 'todos');
    expect(todosFlow).toBeDefined();
    expect(todosFlow?.endpointRefs).toHaveLength(3);
    expect(model.riskProfile).toEqual({ high: 1, medium: 1, low: 2 });
    expect(model.summary).toContain('4 个接口');
  });

  it('supports Swagger 2.0 body parameters and definitions', () => {
    const swagger = {
      swagger: '2.0',
      info: { title: 'Legacy API', version: '2.0.0' },
      basePath: '/api',
      paths: {
        '/users': {
          post: {
            parameters: [
              { name: 'body', in: 'body', required: true, schema: { $ref: '#/definitions/User' } },
            ],
            responses: {
              '201': { description: 'created', schema: { $ref: '#/definitions/User' } },
            },
          },
        },
      },
      definitions: {
        User: { type: 'object', properties: { id: { type: 'string' } } },
      },
    };
    const model = parseOpenApiDocument(swagger);
    expect(model.openapiVersion).toBe('2.0');
    expect(model.endpoints[0].path).toBe('/api/users');
    expect(model.endpoints[0].requestSchema).toEqual({ $ref: '#/definitions/User' });
    expect(model.schemas.User).toBeDefined();
  });

  it('rejects invalid documents', () => {
    expect(() => parseOpenApiDocument('foo: bar')).toThrow('Unsupported document');
  });
});

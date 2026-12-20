import { describe, expect, it } from 'vitest';
import { buildFlowsFromEndpoints, parseRoutesFromFiles } from './git-parser';

describe('git route parser', () => {
  it('parses Express, NestJS, FastAPI and object-literal routes', () => {
    const files = [
      {
        path: 'src/app.ts',
        content: `
          app.get('/health', handler);
          router.post('/todos', handler);
          router.delete('/todos/:id', handler);
        `,
      },
      {
        path: 'src/todos.controller.ts',
        content: `
          @Controller('todos')
          export class TodosController {
            @Get(':id') getOne() {}
            @Patch(':id') update() {}
          }
        `,
      },
      {
        path: 'src/main.py',
        content: `
          @app.get("/books")
          def list_books(): ...
          @router.post("/orders")
          def create_order(): ...
        `,
      },
      {
        path: 'src/routes.ts',
        content: `export const routes = [{ method: 'GET', path: '/todos/:id/complete', handler: () => {} }];`,
      },
    ];
    const endpoints = parseRoutesFromFiles(files);
    const keys = endpoints.map((item) => `${item.method} ${item.path}`).sort();
    expect(keys).toContain('GET /health');
    expect(keys).toContain('POST /todos');
    expect(keys).toContain('DELETE /todos/{id}');
    expect(keys).toContain('GET /todos/{id}');
    expect(keys).toContain('PATCH /todos/{id}');
    expect(keys).toContain('GET /books');
    expect(keys).toContain('POST /orders');
    expect(keys).toContain('GET /todos/{id}/complete');
    expect(keys.filter((key) => key === 'GET /todos/{id}')).toHaveLength(1);
    const flows = buildFlowsFromEndpoints(endpoints);
    expect(flows.map((flow) => flow.name)).toContain('todos');
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildFlowsFromEndpoints,
  isEnvironmentConfigFile,
  parseRoutesFromFiles,
  selectAnalysisContextFiles,
} from './git-parser';

describe('git route parser', () => {
  it('keeps environment/build config files in analysis context', () => {
    const files = [
      { path: 'Dockerfile', content: 'FROM node:22-alpine\nEXPOSE 3000' },
      { path: 'docker-compose.yml', content: 'services:\n  db:\n    image: postgres:16' },
      { path: 'package.json', content: '{"scripts":{"start":"node server.js"}}' },
      ...Array.from({ length: 70 }, (_, index) => ({
        path: `src/controller${index}.ts`,
        content: `@Controller('x${index}')\nexport class C${index} {}`,
      })),
    ];
    expect(isEnvironmentConfigFile('package.json')).toBe(true);
    expect(isEnvironmentConfigFile('Dockerfile')).toBe(true);
    expect(isEnvironmentConfigFile('src/app.ts')).toBe(false);
    const selected = selectAnalysisContextFiles(files);
    expect(selected.map((file) => file.path)).toEqual(
      expect.arrayContaining(['Dockerfile', 'docker-compose.yml', 'package.json']),
    );
  });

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
    const zhFlows = buildFlowsFromEndpoints(endpoints, 'zh-CN');
    const enFlows = buildFlowsFromEndpoints(endpoints, 'en-US');
    expect(zhFlows[0]?.description).toContain('相关接口');
    expect(enFlows[0]?.description).toContain('related endpoints');
    expect(enFlows[0]?.endpointRefs).toEqual(zhFlows[0]?.endpointRefs);
    expect(enFlows[0]?.riskLevel).toBe(zhFlows[0]?.riskLevel);
  });

  it('parses Java Spring and JAX-RS routes', () => {
    const files = [
      {
        path: 'src/main/java/OrderController.java',
        content: `
          @RestController
          @RequestMapping("/api/orders")
          public class OrderController {
            @GetMapping("/{id}")
            public Order get(@PathVariable Long id) { return null; }
            @PostMapping
            public Order create() { return null; }
            @RequestMapping(value = "/{id}/cancel", method = RequestMethod.POST)
            public void cancel() {}
            @DeleteMapping("/{id}")
            public void remove() {}
          }
        `,
      },
      {
        path: 'src/main/java/UserResource.java',
        content: `
          @Path("/api/users")
          public class UserResource {
            @GET
            @Path("/{id}")
            public User get() { return null; }
            @POST
            public User create() { return null; }
          }
        `,
      },
    ];
    const keys = parseRoutesFromFiles(files).map((item) => `${item.method} ${item.path}`);
    expect(keys).toContain('GET /api/orders/{id}');
    expect(keys).toContain('POST /api/orders');
    expect(keys).toContain('POST /api/orders/{id}/cancel');
    expect(keys).toContain('DELETE /api/orders/{id}');
    expect(keys).toContain('GET /api/users/{id}');
    expect(keys).toContain('POST /api/users');
  });

  it('parses Python Flask / FastAPI prefixes and Django urlpatterns', () => {
    const files = [
      {
        path: 'app/api.py',
        content: `
          bp = Blueprint("orders", __name__, url_prefix="/api")
          @bp.route("/orders", methods=["GET", "POST"])
          def orders(): ...
          @bp.get("/orders/<int:order_id>")
          def order_detail(): ...
        `,
      },
      {
        path: 'app/urls.py',
        content: `urlpatterns = [path("books/<int:id>/", views.book_detail)]`,
      },
    ];
    const keys = parseRoutesFromFiles(files).map((item) => `${item.method} ${item.path}`);
    expect(keys).toContain('GET /api/orders');
    expect(keys).toContain('POST /api/orders');
    expect(keys).toContain('GET /api/orders/{order_id}');
    expect(keys).toContain('GET /books/{id}');
  });

  it('parses Go Gin/Echo/Chi/net-http routes with group prefixes', () => {
    const files = [
      {
        path: 'main.go',
        content: `
          r := gin.Default()
          api := r.Group("/api")
          v1 := api.Group("/v1")
          v1.GET("/users", listUsers)
          v1.POST("/users", createUser)
          r.HandleFunc("/health", health).Methods("GET", "HEAD")
          http.HandleFunc("DELETE /todos/{id}", deleteTodo)
        `,
      },
    ];
    const keys = parseRoutesFromFiles(files).map((item) => `${item.method} ${item.path}`);
    expect(keys).toContain('GET /api/v1/users');
    expect(keys).toContain('POST /api/v1/users');
    expect(keys).toContain('GET /health');
    expect(keys).toContain('HEAD /health');
    expect(keys).toContain('DELETE /todos/{id}');
  });

  it('parses Rust Actix/Axum/Rocket routes', () => {
    const files = [
      {
        path: 'src/routes.rs',
        content: `
          #[get("/health")]
          async fn health() {}
          #[route("/items", method = "GET", method = "POST")]
          async fn items() {}
          let app = Router::new()
            .route("/users", get(list_users).post(create_user))
            .route("/users/:id", patch(update_user).delete(remove_user));
          App::new().service(web::resource("/legacy").route(web::get().to(h)).route(web::post().to(h2)));
        `,
      },
    ];
    const keys = parseRoutesFromFiles(files).map((item) => `${item.method} ${item.path}`);
    expect(keys).toContain('GET /health');
    expect(keys).toContain('GET /items');
    expect(keys).toContain('POST /items');
    expect(keys).toContain('GET /users');
    expect(keys).toContain('POST /users');
    expect(keys).toContain('PATCH /users/{id}');
    expect(keys).toContain('DELETE /users/{id}');
    expect(keys).toContain('GET /legacy');
    expect(keys).toContain('POST /legacy');
  });

  it('parses C++ and C framework routes', () => {
    const cppFile = {
      path: 'src/server.cpp',
      content: `
        svr.Get("/cpp/users", handler);
        svr.Post("/cpp/users", handler);
        Routes::Get(router, "/pistache/users");
        CROW_ROUTE(app, "/crow/items").methods("GET"_method, "DELETE"_method);
        METHOD_ADD(OrderHandler::get, "/drogon/orders", "Get", "Post");
      `,
    };
    const cFile = {
      path: 'src/server.c',
      content: `
        ulfius_add_endpoint_by_val(&instance, "GET", NULL, "/c/users", 0, &cb, NULL);
        static const httpd_uri_t uri = { .uri = "/esp/status", .method = HTTP_GET, .handler = handler };
        mg_set_request_handler(ctx, "/c/messages", handler, 0);
      `,
    };
    const keys = parseRoutesFromFiles([cppFile, cFile]).map(
      (item) => `${item.method} ${item.path}`,
    );
    expect(keys).toContain('GET /cpp/users');
    expect(keys).toContain('POST /cpp/users');
    expect(keys).toContain('GET /pistache/users');
    expect(keys).toContain('GET /crow/items');
    expect(keys).toContain('DELETE /crow/items');
    expect(keys).toContain('GET /drogon/orders');
    expect(keys).toContain('POST /drogon/orders');
    expect(keys).toContain('GET /c/users');
    expect(keys).toContain('GET /esp/status');
    expect(keys).toContain('GET /c/messages');
  });
});

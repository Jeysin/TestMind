import { describe, expect, it } from 'vitest';
import { analyzeRepository } from './schema-analyzer';

function findEndpoint(result: ReturnType<typeof analyzeRepository>, method: string, path: string) {
  return result.endpoints.find((item) => item.method === method && item.path === path);
}

describe('analyzeRepository', () => {
  it('prefers OpenAPI specs found in the repository and marks declared sources', () => {
    const spec = `openapi: 3.0.3
info:
  title: Demo
  version: 1.0.0
paths:
  /users/{id}:
    get:
      summary: Get user
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                  name:
                    type: string
`;
    const result = analyzeRepository([
      { path: 'openapi.yaml', content: spec },
      { path: 'src/app.ts', content: "app.get('/users/:id', (req, res) => res.json({}));" },
    ]);
    const endpoint = findEndpoint(result, 'GET', '/users/{id}');
    expect(endpoint).toBeTruthy();
    expect(result.openapiSpecFiles).toEqual(['openapi.yaml']);
    expect(endpoint?.analysis?.source).toBe('openapi');
    expect(endpoint?.analysis?.confidence).toBe('declared');
    expect(endpoint?.requestContentType).toBeUndefined();
    expect(JSON.stringify(endpoint?.responseSchema)).toContain('"name"');
  });

  it('extracts Spring controller bindings and DTO schemas', () => {
    const controller = `
@RestController
@RequestMapping("/api/users")
public class UserController {
  @GetMapping("/{id}")
  public Result<UserDto> getUser(
      @PathVariable Long id,
      @RequestParam(required = false) String expand,
      @RequestHeader("X-Tenant") String tenant) {
    return null;
  }

  @PostMapping
  @PreAuthorize("hasRole('ADMIN')")
  public Result<UserDto> create(@RequestBody @Valid CreateUserRequest req) {
    return null;
  }
}
`;
    const dtos = `
class UserDto {
  private Long id;
  @JsonProperty("user_name")
  private String userName;
  @NotNull
  @Size(max = 50)
  private String email;
  private Integer age;
}
class CreateUserRequest {
  @NotBlank
  private String name;
  @Min(1)
  private Integer age;
  private List<String> tags;
}
`;
    const result = analyzeRepository([
      { path: 'src/UserController.java', content: controller },
      { path: 'src/UserDto.java', content: dtos },
    ]);
    const get = findEndpoint(result, 'GET', '/api/users/{id}');
    expect(get).toBeTruthy();
    expect(get?.analysis?.source).toBe('annotation');
    expect(get?.analysis?.confidence).toBe('declared');
    expect(get?.parameters.find((p) => p.name === 'id' && p.in === 'path')?.schema).toMatchObject({
      type: 'integer',
    });
    expect(get?.parameters.find((p) => p.name === 'expand' && p.in === 'query')?.required).toBe(
      false,
    );
    expect(get?.parameters.find((p) => p.name === 'X-Tenant' && p.in === 'header')).toBeTruthy();
    const responseProps = (get?.responseSchema as { properties?: Record<string, unknown> })
      ?.properties;
    expect(responseProps).toHaveProperty('id');
    expect(responseProps).toHaveProperty('user_name');
    expect(responseProps).toHaveProperty('email');

    const create = findEndpoint(result, 'POST', '/api/users');
    expect(create).toBeTruthy();
    expect(create?.requiresAuth).toBe(true);
    expect(create?.requestContentType).toBe('application/json');
    const requestSchema = create?.requestSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(requestSchema.properties).toHaveProperty('name');
    expect(requestSchema.properties).toHaveProperty('age');
    expect(requestSchema.properties).toHaveProperty('tags');
    expect(requestSchema.required).toContain('name');
    expect(requestSchema.required).toContain('age');
    expect(requestSchema.required).not.toContain('tags');
  });

  it('extracts FastAPI/Pydantic parameters, request models and response models', () => {
    const source = `
from fastapi import APIRouter, Query, Header
from pydantic import BaseModel, Field, EmailStr

class UserCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=20)
    email: EmailStr
    age: int | None = None
    tags: list[str] = []

class UserOut(BaseModel):
    id: int
    name: str

router = APIRouter(prefix="/api")

@router.post("/users", response_model=UserOut, status_code=201)
async def create_user(
    payload: UserCreate,
    notify: bool = Query(False),
    x_token: str = Header(alias="X-Token"),
):
    return UserOut(id=1, name=payload.name)

@router.get("/users/{user_id}")
async def get_user(user_id: int, verbose: bool = False) -> UserOut:
    return UserOut(id=user_id, name="demo")
`;
    const result = analyzeRepository([{ path: 'app/api/users.py', content: source }]);
    const create = findEndpoint(result, 'POST', '/api/users');
    expect(create).toBeTruthy();
    expect(create?.successCode).toBe(201);
    expect(create?.requestContentType).toBe('application/json');
    const request = create?.requestSchema as {
      properties?: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    expect(request.properties).toHaveProperty('name');
    expect(request.properties?.name?.minLength).toBe(2);
    expect(request.properties).toHaveProperty('email');
    expect(request.required).toEqual(expect.arrayContaining(['name', 'email']));
    expect(request.required).not.toContain('age');
    expect(create?.parameters.find((p) => p.name === 'notify' && p.in === 'query')).toBeTruthy();
    expect(create?.parameters.find((p) => p.name === 'X-Token' && p.in === 'header')).toBeTruthy();
    const response = create?.responseSchema as { properties?: Record<string, unknown> };
    expect(response.properties).toHaveProperty('id');
    expect(response.properties).toHaveProperty('name');

    const get = findEndpoint(result, 'GET', '/api/users/{user_id}');
    expect(get).toBeTruthy();
    expect(
      get?.parameters.find((p) => p.name === 'user_id' && p.in === 'path')?.schema,
    ).toMatchObject({ type: 'integer' });
    expect(get?.parameters.find((p) => p.name === 'verbose' && p.in === 'query')).toBeTruthy();
    expect(get?.analysis?.source).toBe('annotation');
  });

  it('extracts Go Gin bindings, struct tags and responses', () => {
    const source = `package users

import (
  "net/http"
  "strconv"
  "github.com/gin-gonic/gin"
)

type CreateUserReq struct {
  Name string \`json:"name" validate:"required,min=2"\`
  Age *int \`json:"age,omitempty"\`
  Tags []string \`json:"tags,omitempty"\`
  Profile *Profile \`json:"profile,omitempty"\`
}

type Profile struct {
  Bio string \`json:"bio"\`
}

type UserResp struct {
  ID int \`json:"id"\`
  Name string \`json:"name"\`
}

func CreateUser(c *gin.Context) {
  var req CreateUserReq
  if err := c.ShouldBindJSON(&req); err != nil {
    c.JSON(400, gin.H{"error": "bad"})
    return
  }
  resp := UserResp{ID: 1, Name: req.Name}
  c.JSON(201, resp)
}

func GetUser(c *gin.Context) {
  id := c.Param("id")
  page, _ := strconv.Atoi(c.Query("page"))
  _, _ = id, page
  c.JSON(http.StatusOK, UserResp{ID: 1, Name: "x"})
}

func Register(r *gin.Engine) {
  api := r.Group("/api")
  api.GET("/users/:id", GetUser)
  api.POST("/users", CreateUser)
}
`;
    const result = analyzeRepository([{ path: 'internal/users/users.go', content: source }]);
    const create = findEndpoint(result, 'POST', '/api/users');
    expect(create).toBeTruthy();
    expect(create?.successCode).toBe(201);
    expect(create?.requestContentType).toBe('application/json');
    const request = create?.requestSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(request.properties).toHaveProperty('name');
    expect(request.properties).toHaveProperty('age');
    expect(request.properties).toHaveProperty('profile');
    expect(request.required).toEqual(['name']);
    expect(create?.responseSchema).toMatchObject({
      type: 'object',
      properties: { id: { type: 'integer' }, name: { type: 'string' } },
    });

    const get = findEndpoint(result, 'GET', '/api/users/{id}');
    expect(get).toBeTruthy();
    expect(
      get?.parameters.find((p) => p.name === 'page' && p.in === 'query')?.schema,
    ).toMatchObject({ type: 'integer' });
    expect(get?.parameters.find((p) => p.name === 'id' && p.in === 'path')).toBeTruthy();
  });

  it('extracts Axum extractors and Serde structs in Rust', () => {
    const source = `
use axum::{Json, Router, extract::{Path, Query}, routing::{get, post}};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateUser {
    user_name: String,
    age: Option<u32>,
}

#[derive(Deserialize)]
struct PageQuery {
    page: Option<u32>,
    keyword: String,
}

#[derive(Serialize)]
struct UserResp {
    id: i64,
    user_name: String,
}

async fn create_user(Json(req): Json<CreateUser>) -> Json<UserResp> {
    Json(UserResp { id: 1, user_name: req.user_name })
}

async fn get_user(Path(id): Path<i64>, Query(q): Query<PageQuery>) -> Json<UserResp> {
    Json(UserResp { id, user_name: "demo".into() })
}

pub fn routes() -> Router {
    Router::new()
        .route("/api/users", post(create_user))
        .route("/api/users/{id}", get(get_user))
}
`;
    const result = analyzeRepository([{ path: 'src/users.rs', content: source }]);
    const create = findEndpoint(result, 'POST', '/api/users');
    expect(create).toBeTruthy();
    const request = create?.requestSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(request.properties).toHaveProperty('userName');
    expect(request.properties).toHaveProperty('age');
    expect(request.required).toEqual(['userName']);
    expect(create?.responseSchema).toMatchObject({
      type: 'object',
      properties: { id: { type: 'integer' }, user_name: { type: 'string' } },
    });

    const get = findEndpoint(result, 'GET', '/api/users/{id}');
    expect(get).toBeTruthy();
    expect(get?.parameters.find((p) => p.name === 'id' && p.in === 'path')?.schema).toMatchObject({
      type: 'integer',
    });
    expect(get?.parameters.find((p) => p.name === 'keyword' && p.in === 'query')?.required).toBe(
      true,
    );
  });

  it('extracts Fastify route schemas in TypeScript', () => {
    const source = `
fastify.post('/api/users', {
  schema: {
    body: {
      type: 'object',
      properties: { name: { type: 'string' }, age: { type: 'integer' } },
      required: ['name'],
    },
    response: {
      201: { type: 'object', properties: { id: { type: 'integer' } } },
    },
  },
}, async (request, reply) => {
  return { id: 1 };
});
`;
    const result = analyzeRepository([{ path: 'src/routes.ts', content: source }]);
    const endpoint = findEndpoint(result, 'POST', '/api/users');
    expect(endpoint).toBeTruthy();
    expect(endpoint?.requestSchema).toMatchObject({
      type: 'object',
      required: ['name'],
    });
    expect(endpoint?.successCode).toBe(201);
    expect(endpoint?.analysis?.confidence).toBe('declared');
  });

  it('performs best-effort extraction for C++ httplib handlers', () => {
    const source = `
svr.Get("/cpp/users/{id}", [](const httplib::Request& req, httplib::Response& res) {
  auto expand = req.get_param_value("expand");
  auto body = nlohmann::json::parse(req.body);
  auto name = body["name"];
});
`;
    const result = analyzeRepository([{ path: 'src/server.cpp', content: source }]);
    const endpoint = findEndpoint(result, 'GET', '/cpp/users/{id}');
    expect(endpoint).toBeTruthy();
    expect(endpoint?.parameters.find((p) => p.name === 'expand' && p.in === 'query')).toBeTruthy();
    const schema = endpoint?.requestSchema as { properties?: Record<string, unknown> };
    expect(schema.properties).toHaveProperty('name');
    expect(endpoint?.analysis?.confidence).toBe('inferred');
  });

  it('resolves Java generics, DTO inheritance, wrappers and semantic body states', () => {
    const source = `
@RestController
@RequestMapping("/api/orders")
public class OrderController {
  @GetMapping("/{id}")
  public Result<OrderDto> get(@PathVariable Long id) {
    return Result.ok(new OrderDto());
  }

  @PostMapping
  public CommonResult<OrderDto> create(@RequestBody @Valid OrderQuery query) {
    return CommonResult.ok(new OrderDto());
  }

  @GetMapping("/page")
  public PageResult<OrderDto> page() {
    return null;
  }

  @DeleteMapping("/{id}")
  public ResponseEntity<Void> remove(@PathVariable Long id) {
    return ResponseEntity.noContent().build();
  }

  @PostMapping(value = "/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public Result<String> upload(
      @RequestParam("file") MultipartFile file,
      @RequestParam(value = "biz", required = false) String biz,
      @RequestPart("meta") OrderMeta meta) {
    return null;
  }

  @PostMapping("/dynamic")
  public Object dynamic(@RequestBody Object payload) {
    return null;
  }

  @GetMapping("/raw")
  public Result raw() {
    return null;
  }

  @GetMapping("/infer")
  public Result infer() {
    OrderDto dto = new OrderDto();
    return Result.ok(dto);
  }

  @GetMapping("/external")
  public ExternalResult<OrderDto> external() {
    return null;
  }
}
class OrderMeta {
  @NotBlank
  private String channel;
}
class OrderDto {
  private Long id;
  @JsonProperty("order_name")
  private String orderName;
  private List<UserDto> users;
}
class UserDto {
  private Long id;
  private String nickname;
}
class BaseQuery<T> {
  @NotNull
  private Long tenantId;
  private T payload;
}
class OrderQuery extends BaseQuery<OrderDto> {
  private String keyword;
}
class PageResult<T> {
  private List<T> list;
  private Long total;
}
`;
    const result = analyzeRepository([{ path: 'src/OrderController.java', content: source }]);

    const get = findEndpoint(result, 'GET', '/api/orders/{id}');
    expect(get?.analysis?.responseBodyKind).toBe('json');
    expect(get?.analysis?.requestBodyKind).toBe('none');
    const getProps = (get?.responseSchema as { properties?: Record<string, unknown> })?.properties;
    expect(getProps).toHaveProperty('order_name');
    expect(getProps).toHaveProperty('users');

    const create = findEndpoint(result, 'POST', '/api/orders');
    expect(create?.analysis?.requestBodyKind).toBe('json');
    const requestSchema = create?.requestSchema as {
      properties?: Record<string, { properties?: Record<string, unknown> }>;
      required?: string[];
    };
    expect(requestSchema.properties).toHaveProperty('tenantId');
    expect(requestSchema.properties).toHaveProperty('keyword');
    expect(requestSchema.properties?.payload?.properties).toHaveProperty('order_name');
    expect(requestSchema.required).toContain('tenantId');

    const page = findEndpoint(result, 'GET', '/api/orders/page');
    const pageSchema = page?.responseSchema as {
      properties?: {
        list?: { type?: string; items?: { properties?: Record<string, unknown> } };
        total?: { type?: string };
      };
    };
    expect(pageSchema.properties?.list?.type).toBe('array');
    expect(pageSchema.properties?.list?.items?.properties).toHaveProperty('order_name');
    expect(pageSchema.properties?.total?.type).toBe('integer');

    const remove = findEndpoint(result, 'DELETE', '/api/orders/{id}');
    expect(remove?.analysis?.requestBodyKind).toBe('none');
    expect(remove?.analysis?.responseBodyKind).toBe('none');
    expect(remove?.responseSchema).toBeUndefined();
    expect(remove?.successCode).toBe(204);

    const upload = findEndpoint(result, 'POST', '/api/orders/upload');
    expect(upload?.analysis?.requestBodyKind).toBe('multipart');
    expect(upload?.requestContentType).toBe('multipart/form-data');
    const uploadSchema = upload?.requestSchema as {
      properties?: Record<
        string,
        { type?: string; format?: string; properties?: Record<string, unknown> }
      >;
      required?: string[];
    };
    expect(uploadSchema.properties?.file).toMatchObject({ type: 'string', format: 'binary' });
    expect(uploadSchema.properties?.biz?.type).toBe('string');
    expect(uploadSchema.properties?.meta?.properties).toHaveProperty('channel');
    expect(uploadSchema.required).toEqual(expect.arrayContaining(['file', 'meta']));
    expect(uploadSchema.required).not.toContain('biz');

    const dynamic = findEndpoint(result, 'POST', '/api/orders/dynamic');
    expect(dynamic?.analysis?.requestBodyKind).toBe('unknown');
    expect(dynamic?.analysis?.responseBodyKind).toBe('unknown');
    expect(dynamic?.requestSchema).toBeUndefined();
    expect(dynamic?.analysis?.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'request', code: 'dynamic-request-body' }),
      ]),
    );

    const raw = findEndpoint(result, 'GET', '/api/orders/raw');
    expect(raw?.analysis?.responseBodyKind).toBe('unknown');
    expect(raw?.analysis?.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'response', code: 'raw-generic' }),
      ]),
    );

    const infer = findEndpoint(result, 'GET', '/api/orders/infer');
    expect(infer?.analysis?.responseBodyKind).toBe('json');
    expect(infer?.analysis?.confidence).toBe('inferred');
    expect(infer?.analysis?.notes?.join('；')).toContain('方法体返回推断');
    const inferProps = (infer?.responseSchema as { properties?: Record<string, unknown> })
      ?.properties;
    expect(inferProps).toHaveProperty('order_name');

    const external = findEndpoint(result, 'GET', '/api/orders/external');
    expect(external?.analysis?.responseBodyKind).toBe('json');
    expect(external?.analysis?.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'response', code: 'external-wrapper' }),
      ]),
    );
    const externalProps = (external?.responseSchema as { properties?: Record<string, unknown> })
      ?.properties;
    expect(externalProps).toHaveProperty('order_name');
  });

  it('records declared semantic body states from OpenAPI operations', () => {
    const spec = `openapi: 3.0.3
info:
  title: Demo
  version: 1.0.0
paths:
  /health:
    get:
      responses:
        '204':
          description: No content
  /upload:
    post:
      requestBody:
        content:
          multipart/form-data:
            schema:
              type: object
              properties:
                file:
                  type: string
                  format: binary
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  url:
                    type: string
  /xml:
    post:
      requestBody:
        content:
          application/xml:
            schema:
              type: object
      responses:
        '200':
          description: OK
          content:
            application/xml:
              schema:
                type: object
`;
    const result = analyzeRepository([{ path: 'openapi.yaml', content: spec }]);
    const health = findEndpoint(result, 'GET', '/health');
    expect(health?.analysis?.requestBodyKind).toBe('none');
    expect(health?.analysis?.responseBodyKind).toBe('none');

    const upload = findEndpoint(result, 'POST', '/upload');
    expect(upload?.analysis?.requestBodyKind).toBe('multipart');
    expect(upload?.requestContentType).toBe('multipart/form-data');
    expect(upload?.analysis?.responseBodyKind).toBe('json');

    const xml = findEndpoint(result, 'POST', '/xml');
    expect(xml?.analysis?.requestBodyKind).toBe('unknown');
    expect(xml?.analysis?.responseBodyKind).toBe('unknown');
    expect(xml?.analysis?.gaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'request', code: 'request-body-unresolved' }),
        expect.objectContaining({ target: 'response', code: 'response-unresolved' }),
      ]),
    );
  });
});

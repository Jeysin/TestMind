import {
  type ApiAssertion,
  type ApiCaseVariable,
  type GeneratedApiCase,
  resolveSchema,
} from '@testmind/core';
import { defaultPlanPassCriteria } from '@testmind/shared';
import { normalizeOutputLocale, type OutputLocale, pickLocale } from './locale';
import type { ManagedEnvironmentPromptInput } from './prompts';
import type { ManagedEnvironmentDraft, SystemModelLike, TestPlanDraft } from './types';

type SampleMode = 'positive' | 'boundary' | 'exception';

function sampleValue(
  schemas: Record<string, unknown>,
  rawSchema: unknown,
  mode: SampleMode,
  isFirstProperty = false,
): unknown {
  const schema = resolveSchema(schemas, rawSchema);
  if (!schema) return 'sample';

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return mode === 'boundary' ? schema.enum[schema.enum.length - 1] : schema.enum[0];
  }
  if (schema.type === 'object') {
    const result: Record<string, unknown> = {};
    const properties = (schema.properties ?? {}) as Record<string, unknown>;
    let first = true;
    for (const [name, propertySchema] of Object.entries(properties)) {
      result[name] = sampleValue(schemas, propertySchema, mode, Boolean(isFirstProperty && first));
      first = false;
    }
    return result;
  }
  if (schema.type === 'array') {
    return [sampleValue(schemas, schema.items, 'positive')];
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if (mode === 'exception' && isFirstProperty) return 'not-a-number';
    return typeof schema.minimum === 'number' ? schema.minimum : 1;
  }
  if (schema.type === 'boolean') {
    return mode === 'exception' && isFirstProperty ? 'yes' : true;
  }
  if (mode === 'exception' && isFirstProperty) return 12345;
  if (schema.format === 'email') return 'user@example.com';
  if (typeof schema.minLength === 'number' && schema.minLength >= 8) return 'password-123';
  if (mode === 'boundary' && typeof schema.maxLength === 'number') {
    return 'x'.repeat(Math.min(schema.maxLength, 24));
  }
  return 'sample';
}

function sampleBody(
  schemas: Record<string, unknown>,
  requestSchema: unknown,
  mode: SampleMode,
): unknown {
  const resolved = resolveSchema(schemas, requestSchema);
  if (resolved?.type !== 'object') {
    return sampleValue(schemas, requestSchema, mode);
  }
  if (mode === 'exception') {
    const properties = (resolved.properties ?? {}) as Record<string, unknown>;
    const entries = Object.entries(properties);
    const result: Record<string, unknown> = {};
    entries.forEach(([name, propertySchema], index) => {
      result[name] = sampleValue(schemas, propertySchema, 'positive', false);
      if (index === 0) {
        result[name] = sampleValue(schemas, propertySchema, 'exception', true);
      }
    });
    return result;
  }
  return sampleValue(schemas, resolved, mode);
}

function responseAssertions(
  schemas: Record<string, unknown>,
  responseSchema: unknown,
  successCode: number,
): ApiAssertion[] {
  const assertions: ApiAssertion[] = [{ type: 'status', expected: successCode }];
  const resolved = resolveSchema(schemas, responseSchema);
  if (!resolved) return assertions;
  if (resolved.type === 'array') {
    assertions.push({ type: 'jsonType', path: '$', expected: 'array' });
  } else if (resolved.type === 'object') {
    const required = Array.isArray(resolved.required) ? resolved.required.map(String) : [];
    if (required.length > 0) {
      assertions.push({ type: 'jsonRequired', path: '$', fields: required });
    } else {
      assertions.push({ type: 'jsonType', path: '$', expected: 'object' });
    }
  }
  return assertions;
}

function hasSchemaProperties(schema: Record<string, unknown> | undefined): boolean {
  return Boolean(
    schema && Object.keys((schema.properties ?? {}) as Record<string, unknown>).length,
  );
}

export function reviseFixtureTestPlan(
  currentPlan: TestPlanDraft,
  _prompt?: string,
  _locale?: OutputLocale | string | null,
): TestPlanDraft {
  // Fixture mode cannot semantically rewrite the plan; never persist revision prompts or
  // change history into asset fields — only the final plan state should be stored.
  return {
    ...currentPlan,
    scope: {
      endpoints: [...currentPlan.scope.endpoints],
      excluded: [...currentPlan.scope.excluded],
    },
    strategy: {
      ...currentPlan.strategy,
      scenarios: [...currentPlan.strategy.scenarios],
      notes: [...(currentPlan.strategy.notes ?? [])],
    },
    passCriteria: { ...currentPlan.passCriteria },
  };
}

export function generateFixtureTestPlan(
  model: SystemModelLike,
  locale?: OutputLocale | string | null,
): TestPlanDraft {
  const endpointRefs = model.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`);
  const riskLevel =
    model.riskProfile.high > 0 ? 'high' : model.riskProfile.medium > 0 ? 'medium' : 'low';
  const isZh = normalizeOutputLocale(locale) === 'zh-CN';
  return {
    name: pickLocale(locale, `${model.title} 测试计划`, `${model.title} Test Plan`),
    scope: { endpoints: endpointRefs, excluded: [] },
    riskLevel,
    strategy: {
      approach: pickLocale(
        locale,
        '风险优先：先覆盖高风险与核心业务流，再补充异常、边界、鉴权与幂等场景',
        'Risk-first: cover high-risk endpoints and core business flows, then add exception, boundary, auth and idempotency scenarios',
      ),
      scenarios: [
        'positive',
        'negative',
        'boundary',
        'auth',
        'exception',
        'idempotency',
        'not_found',
      ],
      notes: [
        pickLocale(
          locale,
          `共 ${model.endpoints.length} 个接口，${model.flows.length} 条业务流`,
          `${model.endpoints.length} endpoints and ${model.flows.length} business flows in total`,
        ),
        pickLocale(
          locale,
          `高风险接口 ${model.riskProfile.high} 个，需优先评审断言强度`,
          `${model.riskProfile.high} high-risk endpoints require priority review of assertion strength`,
        ),
      ],
    },
    passCriteria: defaultPlanPassCriteria(),
    summary: isZh
      ? `基于 ${model.title} v${model.version} 的测试计划：覆盖 ${model.endpoints.length} 个接口，${model.flows.length} 条业务流。`
      : `Test plan based on ${model.title} v${model.version}: covers ${model.endpoints.length} endpoints and ${model.flows.length} business flows.`,
  };
}

const SCENARIO_TEXT: Record<string, { zh: string; en: string }> = {
  positive: { zh: '正向用例', en: 'positive case' },
  auth: { zh: '未鉴权访问', en: 'unauthorized access' },
  negative: { zh: '缺少必填字段', en: 'missing required fields' },
  exception: { zh: '字段类型异常', en: 'invalid field type' },
  boundary: { zh: '边界值', en: 'boundary values' },
  not_found: { zh: '资源不存在', en: 'resource not found' },
  idempotency: { zh: '幂等性', en: 'idempotency' },
};

function scenarioLabel(scenario: string, locale?: OutputLocale | string | null): string {
  const entry = SCENARIO_TEXT[scenario];
  if (!entry) return scenario;
  return pickLocale(locale, entry.zh, entry.en);
}

export function generateFixtureApiCases(
  model: SystemModelLike,
  options: { endpointRefs?: string[]; locale?: OutputLocale | string | null } = {},
): GeneratedApiCase[] {
  const schemas = model.schemas ?? {};
  let endpoints = model.endpoints;
  if (options.endpointRefs?.length) {
    const wanted = new Set(options.endpointRefs.map((item) => item.toUpperCase()));
    endpoints = endpoints.filter((endpoint) =>
      wanted.has(`${endpoint.method} ${endpoint.path}`.toUpperCase()),
    );
  }

  const cases: GeneratedApiCase[] = [];

  for (const endpoint of endpoints) {
    const method = endpoint.method.toUpperCase();
    const hasPathParam = endpoint.path.includes('{');
    const requestSchema = resolveSchema(schemas, endpoint.requestSchema);
    const isWrite = ['POST', 'PUT', 'PATCH'].includes(method);
    const hasBodySchema = isWrite && Boolean(endpoint.requestSchema);
    const requiredFields = Array.isArray(requestSchema?.required)
      ? requestSchema?.required.map(String)
      : [];
    const baseAssertions = responseAssertions(
      schemas,
      endpoint.responseSchema,
      endpoint.successCode,
    );
    const positiveBody = hasBodySchema
      ? sampleBody(schemas, endpoint.requestSchema, 'positive')
      : undefined;
    const basePathParams: Record<string, string> = hasPathParam ? { id: '1' } : {};

    const push = (
      scenario: string,
      overrides: Partial<GeneratedApiCase> & { request?: GeneratedApiCase['request'] },
    ) => {
      const label = scenarioLabel(scenario, options.locale);
      cases.push({
        method,
        path: endpoint.path,
        scenario,
        title: `${method} ${endpoint.path} - ${label}`,
        description: pickLocale(
          options.locale,
          `确定性用例：针对 ${method} ${endpoint.path} 的${label}场景`,
          `Deterministic fixture case for the ${label} scenario on ${method} ${endpoint.path}`,
        ),
        request: {
          pathParams: basePathParams,
          query: {},
          body: positiveBody,
          auth: endpoint.requiresAuth,
          ...(overrides.request ?? {}),
        },
        assertions: overrides.assertions ?? baseAssertions,
        confidence: 0.86,
        rationale: pickLocale(
          options.locale,
          `确定性生成：基于接口定义推导的${label}场景。`,
          `Deterministic fixture: ${label} scenario derived from the API definition.`,
        ),
        variables: overrides.variables,
      });
    };

    // 1. positive
    push('positive', {});

    // 2. auth
    if (endpoint.requiresAuth) {
      push('auth', {
        request: { auth: false },
        assertions: [{ type: 'status', expected: 401 }],
      });
    }

    // 3. negative (missing required fields)
    if (isWrite && requiredFields.length > 0) {
      push('negative', {
        request: { body: {} },
        assertions: [{ type: 'status', expected: 400 }],
      });
    }

    // 4. exception (invalid field types)
    if (hasBodySchema && hasSchemaProperties(requestSchema)) {
      push('exception', {
        request: { body: sampleBody(schemas, endpoint.requestSchema, 'exception') },
        assertions: [{ type: 'status', expected: 400 }],
      });
    }

    // 5. boundary
    const queryParams = Array.isArray(endpoint.parameters)
      ? (endpoint.parameters as Array<{ name?: string; in?: string; schema?: unknown }>)
      : [];
    const enumQuery = queryParams.find((param) => {
      const schema = resolveSchema(schemas, param.schema);
      return param.in === 'query' && param.name && Array.isArray(schema?.enum);
    });
    if (hasBodySchema && hasSchemaProperties(requestSchema)) {
      push('boundary', {
        request: { body: sampleBody(schemas, endpoint.requestSchema, 'boundary') },
      });
    } else if (enumQuery?.name) {
      const schema = resolveSchema(schemas, enumQuery.schema) as { enum?: unknown[] };
      const values = schema.enum ?? [];
      push('boundary', {
        request: { query: { [enumQuery.name]: String(values[values.length - 1]) } },
      });
    } else if (hasPathParam) {
      push('boundary', { request: { pathParams: { id: '1' } } });
    }

    // 6. not_found
    if (hasPathParam) {
      push('not_found', {
        request: { pathParams: { id: '999999' } },
        assertions: [{ type: 'status', expected: 404 }],
      });
    }

    // 7. idempotency (write operations)
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const variables: ApiCaseVariable[] = [
        { name: 'idempotencyKey', source: 'generated', example: 'fixture-idempotency-key' },
      ];
      push('idempotency', {
        request: {
          headers: { 'Idempotency-Key': '{{idempotencyKey}}' },
        },
        variables,
      });
    }
  }

  return cases;
}

export interface DataFixtureFallbackInput {
  schemas?: Record<string, unknown>;
  endpoints: Array<{
    method: string;
    path: string;
    summary?: string | null;
    successCode?: number;
    requestSchema?: unknown;
    responseSchema?: unknown;
  }>;
  requirement?: { variable?: string; entity?: string; description?: string };
  caseId?: string;
}

function suffixUniqueField(key: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (key.toLowerCase().includes('email')) return 'qa+{{__run_suffix}}@example.com';
  if (/(phone|mobile)$/i.test(key)) return '1{{__run_suffix}}';
  if (/(name|username|nickname)$/i.test(key)) return `test-{{__run_suffix}}`;
  if (/(code|no|number)$/i.test(key)) return `code-{{__run_suffix}}`;
  return value;
}

function applyUniqueSuffixes(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    result[key] = suffixUniqueField(key, value);
  }
  return result;
}

function guessExtractionPath(schemas: Record<string, unknown>, responseSchema: unknown): string {
  const resolved = resolveSchema(schemas, responseSchema) as
    | { properties?: Record<string, unknown> }
    | undefined;
  const properties = resolved?.properties ?? {};
  if (Object.hasOwn(properties, 'id')) return '$.id';
  const dataSchema = resolveSchema(schemas, properties.data) as
    | { properties?: Record<string, unknown> }
    | undefined;
  if (dataSchema?.properties && Object.hasOwn(dataSchema.properties, 'id')) {
    return '$.data.id';
  }
  return '$.id';
}

function deriveVariableName(path: string, requirement?: { variable?: string; entity?: string }) {
  if (requirement?.variable && /^[A-Za-z_][A-Za-z0-9_]*$/.test(requirement.variable)) {
    return requirement.variable;
  }
  const entity = requirement?.entity?.trim();
  if (entity && /^[A-Za-z_][A-Za-z0-9_]*$/.test(entity)) {
    return `${entity.replace(/Id$/, '')}Id`;
  }
  const segment = path
    .split('/')
    .filter((part) => part && !part.startsWith('{') && !part.startsWith(':'))
    .pop();
  if (segment) {
    const singular = segment.replace(/ies$/, 'y').replace(/s$/, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(singular)) return `${singular}Id`;
  }
  return 'createdId';
}

export function generateFixtureDataFixtures(input: DataFixtureFallbackInput): {
  fixtures: Array<Record<string, unknown>>;
  unresolved: Array<Record<string, unknown>>;
} {
  const schemas = input.schemas ?? {};
  const requirement = input.requirement ?? {};
  const variable = requirement.variable?.trim() || '';
  const postEndpoints = input.endpoints.filter(
    (endpoint) => endpoint.method.toUpperCase() === 'POST',
  );
  if (postEndpoints.length === 0) {
    return {
      fixtures: [],
      unresolved: [
        {
          ...(input.caseId ? { caseId: input.caseId } : {}),
          variable: variable || 'data',
          reason: '系统模型中没有可用的 POST 创建接口，无法自动生成前置造数步骤',
          suggestions: ['绑定数据资源或数据集', '手工创建数据夹具'],
        },
      ],
    };
  }
  const entityHint = (requirement.entity ?? variable).toLowerCase();
  const selected =
    postEndpoints.find(
      (endpoint) =>
        (entityHint && endpoint.path.toLowerCase().includes(entityHint.replace(/id$/, ''))) ||
        (requirement.entity &&
          endpoint.path.toLowerCase().includes(requirement.entity.toLowerCase())),
    ) ?? postEndpoints[0];
  const varName = deriveVariableName(selected.path, requirement);
  const sample = sampleBody(schemas, selected.requestSchema, 'positive');
  const body = applyUniqueSuffixes(sample);
  const extractionPath = guessExtractionPath(schemas, selected.responseSchema);
  const setupStep = {
    name: `创建测试数据（${selected.method.toUpperCase()} ${selected.path}）`,
    method: 'POST',
    path: selected.path,
    request: {
      ...(body !== undefined ? { body } : {}),
      auth: true,
    },
    assertions: [{ type: 'status', expected: selected.successCode ?? 201 }],
    extractions: [{ name: varName, path: extractionPath, source: 'body' }],
  };
  const teardownSteps: Array<Record<string, unknown>> = [];
  const deleteEndpoint = input.endpoints.find((endpoint) => {
    if (endpoint.method.toUpperCase() !== 'DELETE') return false;
    const deleteParts = endpoint.path.split('/');
    const createParts = selected.path.split('/');
    if (deleteParts.length !== createParts.length + 1) return false;
    return createParts.every((part, index) => deleteParts[index] === part);
  });
  if (deleteEndpoint) {
    const paramMatch = /\{([^}]+)\}/.exec(deleteEndpoint.path.split('/').pop() ?? '');
    const paramName = paramMatch?.[1] ?? 'id';
    teardownSteps.push({
      name: `清理测试数据（DELETE ${deleteEndpoint.path}）`,
      method: 'DELETE',
      path: deleteEndpoint.path,
      request: { pathParams: { [paramName]: `{{${varName}}}` }, auth: true },
      assertions: [{ type: 'status', expected: deleteEndpoint.successCode ?? 200 }],
    });
  }
  return {
    fixtures: [
      {
        name: `创建测试数据（${selected.path}）`,
        description: `为变量 ${variable || varName} 自动生成的确定性命中夹具`,
        setupSteps: [setupStep],
        teardownSteps,
        provides: [varName],
        covers: [
          { ...(input.caseId ? { caseId: input.caseId } : {}), variable: variable || varName },
        ],
        confidence: 0.6,
        rationale: '确定性 fixture 生成器基于系统模型中的创建接口生成基础造数步骤',
        warnings: ['fixture 模式生成，建议人工审阅请求体字段与断言'],
      },
    ],
    unresolved: [],
  };
}

type RuntimeStack = 'java' | 'python' | 'go' | 'rust' | 'dotnet' | 'php' | 'ruby' | 'node';

const STACK_DEFAULTS: Record<RuntimeStack, { image: string; port: number; command: string[] }> = {
  java: { image: 'eclipse-temurin:21-jre', port: 8080, command: ['java', '-jar', 'app.jar'] },
  python: { image: 'python:3.12-slim', port: 8000, command: ['python', 'main.py'] },
  go: { image: 'golang:1.23-alpine', port: 8080, command: ['./main'] },
  rust: { image: 'debian:bookworm-slim', port: 8080, command: ['./app'] },
  dotnet: {
    image: 'mcr.microsoft.com/dotnet/aspnet:8.0',
    port: 8080,
    command: ['dotnet', 'app.dll'],
  },
  php: { image: 'php:8.3-cli', port: 8000, command: ['php', '-S', '0.0.0.0:8000'] },
  ruby: { image: 'ruby:3.2-slim', port: 3000, command: ['ruby', 'app.rb'] },
  node: { image: 'node:22-alpine', port: 3000, command: ['npm', 'start'] },
};

function detectRuntimeStack(paths: string[], contents: string, projectText: string): RuntimeStack {
  const blob = `${paths.join('\n')}\n${contents}\n${projectText}`.toLowerCase();
  if (/pom\.xml|build\.gradle|\.java\b|spring-boot|springframework/.test(blob)) return 'java';
  if (/requirements[^/]*\.txt|pyproject\.toml|\.py\b|manage\.py|fastapi|flask|django/.test(blob))
    return 'python';
  if (/go\.mod|\.go\b|gin-gonic|gofiber/.test(blob)) return 'go';
  if (/cargo\.toml|\.rs\b|actix-web|axum/.test(blob)) return 'rust';
  if (/\.csproj|\.sln\b|dotnet|aspnetcore/.test(blob)) return 'dotnet';
  if (/composer\.json|\.php\b|laravel/.test(blob)) return 'php';
  if (/gemfile|\.rb\b|rails/.test(blob)) return 'ruby';
  return 'node';
}

function splitShellArgs(text: string): string[] {
  const matches = text.match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
  return matches
    .map((item) => item.replace(/^["']|["']$/g, ''))
    .filter(Boolean)
    .slice(0, 50);
}

export function generateFixtureManagedEnvironment(
  input: ManagedEnvironmentPromptInput,
): ManagedEnvironmentDraft {
  const prompt = (input.prompt ?? '').trim();
  const sourceFiles = input.sourceFiles ?? [];
  const paths = sourceFiles.map((file) => file.path);
  const contents = sourceFiles.map((file) => file.content).join('\n');
  const projectText = `${input.project.name} ${input.project.description ?? ''} ${input.project.repoUrl ?? ''}`;
  const stack = detectRuntimeStack(paths, contents, projectText);
  const defaults = STACK_DEFAULTS[stack];

  const imageMatch =
    /(?:image|docker\s*image|镜像)\s*[:：=]?\s*([A-Za-z0-9][A-Za-z0-9._/:@-]{0,200})/i.exec(prompt);
  const image = imageMatch?.[1]?.replace(/[，,;；]+$/, '') || defaults.image;

  const portMatch = /(?:port|端口)\s*[:：=]?\s*(\d{1,5})/i.exec(prompt);
  const exposeMatch = /^\s*expose\s+(\d{1,5})/im.exec(contents);
  const rawPort = Number(portMatch?.[1] ?? exposeMatch?.[1] ?? defaults.port);
  const port =
    Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : defaults.port;

  const commandMatch = /(?:command|启动命令|运行命令)\s*[:：=]\s*([^\n]+)/i.exec(prompt);
  const command = commandMatch?.[1]
    ? splitShellArgs(commandMatch[1])
    : stack === 'python' && /\bmanage\.py\b/.test(contents)
      ? ['python', 'manage.py', 'runserver', `0.0.0.0:${port}`]
      : defaults.command;

  const healthMatch =
    /(?:health\s*path|healthpath|健康检查(?:路径)?)\s*[:：=]?\s*(\/[A-Za-z0-9._/-]*)/i.exec(prompt);
  const detectedHealthPath = ['/health', '/healthz', '/actuator/health', '/api/health'].find(
    (candidate) => contents.includes(candidate),
  );
  const healthPath = healthMatch?.[1] || detectedHealthPath || '/';

  const blob = `${contents}\n${projectText}\n${prompt}`.toLowerCase();
  const infra: Array<'postgres' | 'redis' | 'minio'> = [];
  if (
    /\bpostgres(?:ql)?\b|jdbc:postgresql|postgresql:\/\/|org\.postgresql|["']pg["']|prisma|drizzle/.test(
      blob,
    )
  ) {
    infra.push('postgres');
  }
  if (/\bredis\b|ioredis|lettuce|jedis/.test(blob)) infra.push('redis');
  if (/\bminio\b/.test(blob)) infra.push('minio');

  const env: Record<string, string> = {};
  if (['node', 'python', 'php', 'ruby'].includes(stack)) env.PORT = String(port);
  if (infra.includes('postgres')) env.DATABASE_URL = '${infra.postgres.url}';
  if (infra.includes('redis')) env.REDIS_URL = '${infra.redis.url}';
  if (infra.includes('minio')) {
    env.S3_ENDPOINT = '${infra.minio.endpoint}';
    env.S3_ACCESS_KEY = '${infra.minio.accessKey}';
    env.S3_SECRET_KEY = '${infra.minio.secretKey}';
    env.S3_BUCKET = '${infra.minio.bucket}';
  }

  const isolation = /封闭|无外网|离线|hermetic|air[\s-]?gap|offline|no external network/i.test(
    prompt,
  )
    ? 'hermetic'
    : 'ephemeral';
  const nameSuffix =
    normalizeOutputLocale(input.locale) === 'en-US' ? 'managed environment' : '托管环境';
  const name = `${input.project.name} ${nameSuffix}`.slice(0, 80);
  const summary = pickLocale(
    input.locale,
    `未配置 AI 模型，已根据项目代码与依赖推断默认托管环境配置（${stack}）；请根据实际镜像与启动方式核对调整。`,
    `No AI model is configured, so a default managed environment was inferred from project code and dependencies (${stack}); verify the image and start command before running.`,
  );
  const dataPolicy: Record<string, unknown> = {
    provisioningMode: /只读|read[\s_-]?only/i.test(prompt) ? 'read_only' : 'allow',
    allowSeedScripts: /允许.*seed|allowSeedScripts\s*[:=]?\s*true/i.test(prompt),
  };
  const cleanupMatch = /(?:cleanupDelaySeconds|清理延迟)\s*[:：=]?\s*(\d{1,5})/i.exec(prompt);
  if (cleanupMatch?.[1]) {
    dataPolicy.cleanupDelaySeconds = Math.max(0, Math.min(86400, Number(cleanupMatch[1])));
  }

  return {
    name,
    isolation,
    blueprint: {
      sut: {
        image,
        command,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        port,
        healthPath,
        startTimeoutSec: 60,
      },
      ...(infra.length > 0 ? { infra } : {}),
      keepAliveSeconds: 600,
    },
    doubleIds: [],
    variables: {},
    dataPolicy,
    summary,
  };
}

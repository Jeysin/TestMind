import YAML from 'yaml';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
export type RiskLevel = 'high' | 'medium' | 'low';

export interface NormalizedParameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: unknown;
}

export type RequestBodyKind = 'none' | 'json' | 'form' | 'multipart' | 'unknown';
export type ResponseBodyKind = 'none' | 'json' | 'unknown';

export interface EndpointGap {
  target: 'request' | 'response' | 'parameters';
  code: string;
  message: string;
}

export interface EndpointAnalysis {
  source?: 'openapi' | 'annotation' | 'ast' | 'ai' | 'manual' | 'none';
  confidence?: 'declared' | 'inferred' | 'unknown';
  analyzer?: string;
  sourceFile?: string;
  sourceLine?: number;
  notes?: string[];
  aiAssisted?: boolean;
  requestBodyKind?: RequestBodyKind;
  responseBodyKind?: ResponseBodyKind;
  gaps?: EndpointGap[];
}

export interface NormalizedEndpoint {
  method: HttpMethod;
  path: string;
  operationId?: string;
  summary?: string;
  tags: string[];
  parameters: NormalizedParameter[];
  requestSchema?: unknown;
  responseSchema?: unknown;
  requestContentType?: string;
  analysis?: EndpointAnalysis;
  successCode: number;
  requiresAuth: boolean;
  source: 'openapi' | 'git';
  riskLevel: RiskLevel;
}

export interface NormalizedFlow {
  name: string;
  description: string;
  endpointRefs: string[];
  riskLevel: RiskLevel;
}

export interface RiskProfile {
  high: number;
  medium: number;
  low: number;
}

export interface ParsedSystemModel {
  title: string;
  version: string;
  description: string;
  openapiVersion: string;
  schemas: Record<string, unknown>;
  endpoints: NormalizedEndpoint[];
  flows: NormalizedFlow[];
  riskProfile: RiskProfile;
  summary: string;
}

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const HIGH_RISK_PATTERN =
  /(auth|login|token|password|payment|pay|order|refund|transfer|admin|permission|role|delete|balance|account)/i;

export function classifyRisk(method: string, path: string): RiskLevel {
  if (HIGH_RISK_PATTERN.test(path) || method.toUpperCase() === 'DELETE') {
    return 'high';
  }
  if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
    return 'medium';
  }
  return 'low';
}

function maxRisk(levels: RiskLevel[]): RiskLevel {
  if (levels.includes('high')) return 'high';
  if (levels.includes('medium')) return 'medium';
  return 'low';
}

function buildFlows(endpoints: NormalizedEndpoint[]): NormalizedFlow[] {
  const groups = new Map<string, NormalizedEndpoint[]>();
  for (const endpoint of endpoints) {
    const groupName = endpoint.tags[0] ?? endpoint.path.split('/').filter(Boolean)[0] ?? 'default';
    const list = groups.get(groupName) ?? [];
    list.push(endpoint);
    groups.set(groupName, list);
  }

  return [...groups.entries()].map(([name, items]) => ({
    name,
    description: `${name} 相关接口：${items.map((item) => `${item.method} ${item.path}`).join('、')}`,
    endpointRefs: items.map((item) => `${item.method} ${item.path}`),
    riskLevel: maxRisk(items.map((item) => item.riskLevel)),
  }));
}

function extractResponseSchema(isSwagger2: boolean, response: unknown): unknown {
  if (!response || typeof response !== 'object') return undefined;
  const record = response as Record<string, unknown>;
  if (isSwagger2) {
    return record.schema;
  }
  const content = record.content as Record<string, { schema?: unknown }> | undefined;
  return content?.['application/json']?.schema ?? content?.['*/*']?.schema;
}

function extractRequestSchema(
  isSwagger2: boolean,
  operation: Record<string, unknown>,
  parameters: NormalizedParameter[],
): unknown {
  if (isSwagger2) {
    const bodyParam = parameters.find((param) => param.in === 'body');
    return bodyParam?.schema;
  }
  const requestBody = operation.requestBody as
    | { content?: Record<string, { schema?: unknown }> }
    | undefined;
  return (
    requestBody?.content?.['application/json']?.schema ??
    requestBody?.content?.['multipart/form-data']?.schema ??
    requestBody?.content?.['application/x-www-form-urlencoded']?.schema ??
    requestBody?.content?.['*/*']?.schema ??
    undefined
  );
}

function requestBodyContentType(
  isSwagger2: boolean,
  operation: Record<string, unknown>,
): string | undefined {
  if (isSwagger2) return undefined;
  const requestBody = operation.requestBody as { content?: Record<string, unknown> } | undefined;
  const content = requestBody?.content ?? {};
  const keys = Object.keys(content);
  if (keys.includes('application/json')) return 'application/json';
  return keys[0];
}

export function parseOpenApiDocument(input: string | Record<string, unknown>): ParsedSystemModel {
  const doc = (typeof input === 'string' ? YAML.parse(input) : input) as Record<string, unknown>;
  if (!doc || typeof doc !== 'object') {
    throw new Error('Invalid OpenAPI document: expected an object');
  }

  const isSwagger2 = String(doc.swagger ?? '').startsWith('2');
  const openapiVersion = String(doc.openapi ?? doc.swagger ?? '');
  if (!isSwagger2 && !doc.openapi) {
    throw new Error('Unsupported document: expected OpenAPI 3.x or Swagger 2.0');
  }

  const info = (doc.info ?? {}) as Record<string, unknown>;
  const paths = (doc.paths ?? {}) as Record<string, Record<string, unknown>>;
  const schemas = (
    isSwagger2
      ? ((doc.definitions ?? {}) as Record<string, unknown>)
      : ((doc.components as { schemas?: Record<string, unknown> } | undefined)?.schemas ?? {})
  ) as Record<string, unknown>;
  const basePath =
    isSwagger2 && typeof doc.basePath === 'string' ? doc.basePath.replace(/\/$/, '') : '';
  const globalSecurity = Array.isArray(doc.security) ? doc.security : [];

  const endpoints: NormalizedEndpoint[] = [];

  for (const [rawPath, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const path = `${basePath}${rawPath}`;
    const pathParameters = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method.toLowerCase()] as Record<string, unknown> | undefined;
      if (!operation) continue;

      const rawParameters = [
        ...pathParameters,
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ] as Array<Record<string, unknown>>;
      const parameters: NormalizedParameter[] = rawParameters
        .filter((param) => param && typeof param === 'object' && param.name)
        .map((param) => ({
          name: String(param.name),
          in: String(param.in ?? 'query'),
          required: Boolean(param.required),
          schema: param.schema,
        }));

      const requestSchema = extractRequestSchema(isSwagger2, operation, parameters);
      const responses = (operation.responses ?? {}) as Record<string, unknown>;
      const successKey = Object.keys(responses).find((code) => code.startsWith('2'));
      const successCode = successKey ? Number(successKey) : 200;
      const successResponse = successKey ? responses[successKey] : undefined;
      const responseSchema = successKey
        ? extractResponseSchema(isSwagger2, responses[successKey])
        : undefined;
      const security = Array.isArray(operation.security) ? operation.security : globalSecurity;
      const tags = Array.isArray(operation.tags) ? operation.tags.map(String) : [];
      const requestContentType =
        requestBodyContentType(isSwagger2, operation) ??
        (requestSchema ? 'application/json' : undefined);
      const hasRequestBody = isSwagger2
        ? rawParameters.some((param) => param?.in === 'body')
        : Boolean(operation.requestBody);
      const responseRecord =
        successResponse && typeof successResponse === 'object'
          ? (successResponse as Record<string, unknown>)
          : undefined;
      const responseContent =
        !isSwagger2 && responseRecord?.content && typeof responseRecord.content === 'object'
          ? (responseRecord.content as Record<string, unknown>)
          : undefined;
      const responseHasContent = isSwagger2
        ? Boolean(responseRecord?.schema)
        : Boolean(responseContent && Object.keys(responseContent).length > 0);
      const gaps: EndpointGap[] = [];
      let requestBodyKind: RequestBodyKind = 'none';
      if (requestSchema) {
        requestBodyKind = requestContentType?.includes('multipart/form-data')
          ? 'multipart'
          : requestContentType?.includes('application/x-www-form-urlencoded')
            ? 'form'
            : 'json';
      } else if (hasRequestBody) {
        requestBodyKind = 'unknown';
        gaps.push({
          target: 'request',
          code: 'request-body-unresolved',
          message: requestContentType
            ? `OpenAPI 声明了 ${requestContentType} 请求体，但未提供可解析的 Schema`
            : 'OpenAPI 声明了请求体，但未提供可解析的 Schema',
        });
      }
      let responseBodyKind: ResponseBodyKind = 'none';
      if (responseSchema) {
        responseBodyKind = 'json';
      } else if (successCode === 204) {
        responseBodyKind = 'none';
      } else if (responseHasContent) {
        responseBodyKind = 'unknown';
        gaps.push({
          target: 'response',
          code: 'response-unresolved',
          message: `OpenAPI 的 ${successCode} 响应声明了内容，但未能解析其 JSON Schema`,
        });
      }

      endpoints.push({
        method,
        path,
        operationId: typeof operation.operationId === 'string' ? operation.operationId : undefined,
        summary: typeof operation.summary === 'string' ? operation.summary : undefined,
        tags,
        parameters: parameters.map((param) => ({
          ...param,
          schema: param.schema ?? undefined,
        })),
        requestSchema,
        responseSchema,
        requestContentType,
        analysis: {
          source: 'openapi',
          confidence: 'declared',
          analyzer: 'openapi',
          requestBodyKind,
          responseBodyKind,
          ...(gaps.length > 0 ? { gaps } : {}),
        },
        successCode,
        requiresAuth: security.length > 0,
        source: 'openapi',
        riskLevel: classifyRisk(method, path),
      });
    }
  }

  if (endpoints.length === 0) {
    throw new Error('No endpoints found in OpenAPI document');
  }

  const flows = buildFlows(endpoints);
  const riskProfile: RiskProfile = { high: 0, medium: 0, low: 0 };
  for (const endpoint of endpoints) {
    riskProfile[endpoint.riskLevel] += 1;
  }

  const title = typeof info.title === 'string' ? info.title : 'Untitled API';
  const version = typeof info.version === 'string' ? info.version : '1.0.0';
  const description = typeof info.description === 'string' ? info.description : '';
  const summary = `${title} v${version}：${endpoints.length} 个接口，${flows.length} 条业务流（高风险 ${riskProfile.high}，中风险 ${riskProfile.medium}，低风险 ${riskProfile.low}）`;

  return {
    title,
    version,
    description,
    openapiVersion,
    schemas,
    endpoints,
    flows,
    riskProfile,
    summary,
  };
}

/** Resolves a local $ref against the document's schemas map. */
export function resolveSchema(
  schemas: Record<string, unknown>,
  schema: unknown,
): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const record = schema as Record<string, unknown>;
  if (typeof record.$ref === 'string') {
    const name = record.$ref.split('/').pop();
    if (name && schemas[name]) {
      return resolveSchema(schemas, schemas[name]);
    }
    return undefined;
  }
  return record;
}

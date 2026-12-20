import { resolveSchema } from './openapi';

export type ChangeSeverity = 'breaking' | 'non_breaking' | 'info';
export type ChangeLocation =
  'endpoint' | 'parameter' | 'request' | 'response' | 'security' | 'code' | 'other';

export type OpenApiChangeKind =
  | 'endpoint_removed'
  | 'endpoint_added'
  | 'status_code_changed'
  | 'security_changed'
  | 'parameter_added'
  | 'parameter_removed'
  | 'parameter_required'
  | 'parameter_changed'
  | 'request_field_added'
  | 'request_field_removed'
  | 'request_field_type_changed'
  | 'request_field_required_added'
  | 'request_field_required_removed'
  | 'request_field_enum_changed'
  | 'response_field_added'
  | 'response_field_removed'
  | 'response_field_type_changed'
  | 'response_field_required_added'
  | 'response_field_required_removed'
  | 'response_field_enum_changed'
  | 'schema_changed'
  | 'code_route_added'
  | 'code_route_removed'
  | 'code_file_changed'
  | 'degraded';

export interface OpenApiChange {
  id: string;
  kind: OpenApiChangeKind;
  severity: ChangeSeverity;
  breaking: boolean;
  location: ChangeLocation;
  method?: string;
  path?: string;
  field?: string;
  parameter?: string;
  parameterIn?: string;
  before?: unknown;
  after?: unknown;
  description: string;
}

export interface DiffEndpoint {
  method: string;
  path: string;
  parameters?: unknown[];
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode?: number;
  requiresAuth?: boolean;
}

export interface DiffModel {
  schemas: Record<string, unknown>;
  endpoints: DiffEndpoint[];
}

export interface OpenApiDiffResult {
  changes: OpenApiChange[];
  summary: { total: number; breaking: number; nonBreaking: number; info: number };
  endpoints: { added: string[]; removed: string[]; changed: string[] };
}

type DraftChange = Omit<OpenApiChange, 'id' | 'breaking'>;

interface SchemaField {
  type?: string;
  enum?: unknown[];
  required: boolean;
}

interface NormalizedParam {
  name: string;
  in: string;
  required: boolean;
  schema?: unknown;
}

function draft(change: DraftChange): DraftChange {
  return change;
}

function flattenSchema(
  schemas: Record<string, unknown>,
  schema: unknown,
  prefix = '',
  depth = 0,
): Map<string, SchemaField> {
  const result = new Map<string, SchemaField>();
  if (depth > 4) return result;
  const resolved = resolveSchema(schemas, schema);
  if (!resolved) return result;
  const type = typeof resolved.type === 'string' ? resolved.type : undefined;
  if (type === 'array') {
    const itemSchema = resolveSchema(schemas, resolved.items);
    const itemType = typeof itemSchema?.type === 'string' ? itemSchema.type : undefined;
    const itemFields = flattenSchema(
      schemas,
      resolved.items,
      prefix ? `${prefix}[]` : '[]',
      depth + 1,
    );
    if (itemFields.size > 0) {
      for (const [key, value] of itemFields) result.set(key, value);
    } else if (prefix) {
      result.set(prefix, {
        type: `array<${itemType ?? 'any'}>`,
        required: true,
      });
    }
    return result;
  }
  const properties = resolved.properties as Record<string, unknown> | undefined;
  if (!properties || typeof properties !== 'object') return result;
  const requiredFields = new Set(
    Array.isArray(resolved.required) ? resolved.required.map(String) : [],
  );
  for (const [name, rawProp] of Object.entries(properties)) {
    const path = prefix ? `${prefix}.${name}` : name;
    const prop = resolveSchema(schemas, rawProp) ?? {};
    const propType = typeof prop.type === 'string' ? prop.type : undefined;
    const isRequired = requiredFields.has(name);
    if (propType === 'object' && prop.properties && typeof prop.properties === 'object') {
      result.set(path, { type: 'object', required: isRequired });
      const children = flattenSchema(schemas, prop, path, depth + 1);
      for (const [key, value] of children) result.set(key, value);
      continue;
    }
    if (propType === 'array') {
      const itemSchema = resolveSchema(schemas, prop.items);
      const itemType = typeof itemSchema?.type === 'string' ? itemSchema.type : undefined;
      const children = flattenSchema(schemas, prop.items, `${path}[]`, depth + 1);
      if (children.size > 0) {
        for (const [key, value] of children) result.set(key, value);
      } else {
        result.set(path, {
          type: `array<${itemType ?? 'any'}>`,
          required: isRequired,
        });
      }
      continue;
    }
    result.set(path, {
      type: propType,
      enum: Array.isArray(prop.enum) ? prop.enum : undefined,
      required: isRequired,
    });
  }
  return result;
}

function normalizeParams(parameters: unknown[] | undefined): Map<string, NormalizedParam> {
  const map = new Map<string, NormalizedParam>();
  for (const item of parameters ?? []) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = String(record.name ?? '');
    if (!name) continue;
    const paramIn = String(record.in ?? 'query');
    map.set(`${paramIn}:${name}`, {
      name,
      in: paramIn,
      required: Boolean(record.required),
      schema: record.schema,
    });
  }
  return map;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function compareEnumValues(
  beforeEnum: unknown[] | undefined,
  afterEnum: unknown[] | undefined,
  side: 'request' | 'response' | 'parameter',
): { breaking: boolean; description: string } | null {
  if (!beforeEnum && !afterEnum) return null;
  if (beforeEnum && !afterEnum) {
    return { breaking: false, description: '移除枚举约束' };
  }
  if (!beforeEnum && afterEnum) {
    return {
      breaking: true,
      description: `新增枚举约束 [${afterEnum.map(String).join(', ')}]`,
    };
  }
  const beforeList = beforeEnum ?? [];
  const afterList = afterEnum ?? [];
  const removed = beforeList.filter((value) => !afterList.some((item) => sameJson(item, value)));
  const added = afterList.filter((value) => !beforeList.some((item) => sameJson(item, value)));
  if (removed.length === 0 && added.length === 0) return null;
  const parts: string[] = [];
  if (removed.length > 0) parts.push(`移除 ${removed.map(String).join(', ')}`);
  if (added.length > 0) parts.push(`新增 ${added.map(String).join(', ')}`);
  const breaking = removed.length > 0 || (side === 'response' && added.length > 0);
  return { breaking, description: parts.join('；') };
}

function hasMissingAncestor(
  field: string,
  selfMap: Map<string, SchemaField>,
  otherMap: Map<string, SchemaField>,
): boolean {
  const parts = field.split('.');
  for (let index = 1; index < parts.length; index += 1) {
    const ancestor = parts.slice(0, index).join('.');
    if (selfMap.has(ancestor) && !otherMap.has(ancestor)) return true;
  }
  return false;
}

function diffFields(options: {
  side: 'request' | 'response';
  beforeFields: Map<string, SchemaField>;
  afterFields: Map<string, SchemaField>;
  method: string;
  path: string;
  key: string;
}): DraftChange[] {
  const { side, beforeFields, afterFields, method, path, key } = options;
  const out: DraftChange[] = [];
  const location: ChangeLocation = side === 'request' ? 'request' : 'response';
  const sideLabel = side === 'request' ? '请求' : '响应';

  for (const [field, before] of beforeFields) {
    const after = afterFields.get(field);
    if (!after) {
      if (hasMissingAncestor(field, beforeFields, afterFields)) continue;
      if (side === 'request') {
        out.push(
          draft({
            kind: 'request_field_removed',
            severity: before.required ? 'breaking' : 'non_breaking',
            location,
            method,
            path,
            field,
            before: before.type,
            description: `请求字段已删除：${key} - ${field}${before.required ? '（原为必填）' : ''}`,
          }),
        );
      } else {
        out.push(
          draft({
            kind: 'response_field_removed',
            severity: 'breaking',
            location,
            method,
            path,
            field,
            before: before.type,
            description: `响应字段已删除：${key} - ${field}`,
          }),
        );
      }
      continue;
    }
    if (side === 'request') {
      if (!before.required && after.required) {
        out.push(
          draft({
            kind: 'request_field_required_added',
            severity: 'breaking',
            location,
            method,
            path,
            field,
            description: `请求字段变为必填：${key} - ${field}`,
          }),
        );
      } else if (before.required && !after.required) {
        out.push(
          draft({
            kind: 'request_field_required_removed',
            severity: 'non_breaking',
            location,
            method,
            path,
            field,
            description: `请求字段变为可选：${key} - ${field}`,
          }),
        );
      }
    } else if (!before.required && after.required) {
      out.push(
        draft({
          kind: 'response_field_required_added',
          severity: 'non_breaking',
          location,
          method,
          path,
          field,
          description: `响应字段变为必返：${key} - ${field}`,
        }),
      );
    } else if (before.required && !after.required) {
      out.push(
        draft({
          kind: 'response_field_required_removed',
          severity: 'non_breaking',
          location,
          method,
          path,
          field,
          description: `响应字段不再保证返回：${key} - ${field}`,
        }),
      );
    }

    if (before.type && after.type && before.type !== after.type) {
      out.push(
        draft({
          kind: side === 'request' ? 'request_field_type_changed' : 'response_field_type_changed',
          severity: 'breaking',
          location,
          method,
          path,
          field,
          before: before.type,
          after: after.type,
          description: `${sideLabel}字段类型变更：${key} - ${field}（${before.type} → ${after.type}）`,
        }),
      );
    }

    const enumChange = compareEnumValues(before.enum, after.enum, side);
    if (enumChange) {
      out.push(
        draft({
          kind: side === 'request' ? 'request_field_enum_changed' : 'response_field_enum_changed',
          severity: enumChange.breaking ? 'breaking' : 'non_breaking',
          location,
          method,
          path,
          field,
          before: before.enum,
          after: after.enum,
          description: `${sideLabel}字段枚举值变更：${key} - ${field}（${enumChange.description}）`,
        }),
      );
    }
  }

  for (const [field, after] of afterFields) {
    if (beforeFields.has(field)) continue;
    if (hasMissingAncestor(field, afterFields, beforeFields)) continue;
    if (side === 'request') {
      if (after.required) {
        out.push(
          draft({
            kind: 'request_field_required_added',
            severity: 'breaking',
            location,
            method,
            path,
            field,
            after: after.type,
            description: `新增必填请求字段：${key} - ${field}`,
          }),
        );
      } else {
        out.push(
          draft({
            kind: 'request_field_added',
            severity: 'non_breaking',
            location,
            method,
            path,
            field,
            after: after.type,
            description: `新增可选请求字段：${key} - ${field}`,
          }),
        );
      }
    } else {
      out.push(
        draft({
          kind: 'response_field_added',
          severity: 'non_breaking',
          location,
          method,
          path,
          field,
          after: after.type,
          description: `新增响应字段：${key} - ${field}`,
        }),
      );
    }
  }
  return out;
}

export function diffSystemModels(before: DiffModel, after: DiffModel): OpenApiDiffResult {
  const drafts: DraftChange[] = [];
  const keyOf = (endpoint: DiffEndpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`;
  const beforeMap = new Map(before.endpoints.map((endpoint) => [keyOf(endpoint), endpoint]));
  const afterMap = new Map(after.endpoints.map((endpoint) => [keyOf(endpoint), endpoint]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [key, endpoint] of beforeMap) {
    if (afterMap.has(key)) continue;
    removed.push(key);
    drafts.push(
      draft({
        kind: 'endpoint_removed',
        severity: 'breaking',
        location: 'endpoint',
        method: endpoint.method.toUpperCase(),
        path: endpoint.path,
        description: `删除接口：${key}`,
      }),
    );
  }
  for (const [key, endpoint] of afterMap) {
    if (beforeMap.has(key)) continue;
    added.push(key);
    drafts.push(
      draft({
        kind: 'endpoint_added',
        severity: 'non_breaking',
        location: 'endpoint',
        method: endpoint.method.toUpperCase(),
        path: endpoint.path,
        description: `新增接口：${key}`,
      }),
    );
  }

  for (const [key, beforeEp] of beforeMap) {
    const afterEp = afterMap.get(key);
    if (!afterEp) continue;
    const endpointDrafts: DraftChange[] = [];
    const method = beforeEp.method.toUpperCase();
    const path = beforeEp.path;

    if ((beforeEp.successCode ?? 200) !== (afterEp.successCode ?? 200)) {
      endpointDrafts.push(
        draft({
          kind: 'status_code_changed',
          severity: 'breaking',
          location: 'endpoint',
          method,
          path,
          before: beforeEp.successCode ?? 200,
          after: afterEp.successCode ?? 200,
          description: `成功状态码变更：${key}（${beforeEp.successCode ?? 200} → ${afterEp.successCode ?? 200}）`,
        }),
      );
    }

    const beforeAuth = Boolean(beforeEp.requiresAuth);
    const afterAuth = Boolean(afterEp.requiresAuth);
    if (beforeAuth !== afterAuth) {
      endpointDrafts.push(
        draft({
          kind: 'security_changed',
          severity: afterAuth ? 'breaking' : 'non_breaking',
          location: 'security',
          method,
          path,
          before: beforeAuth,
          after: afterAuth,
          description: `鉴权要求变更：${key}（${beforeAuth ? '需要鉴权' : '无需鉴权'} → ${afterAuth ? '需要鉴权' : '无需鉴权'}）`,
        }),
      );
    }

    const beforeParams = normalizeParams(beforeEp.parameters);
    const afterParams = normalizeParams(afterEp.parameters);
    for (const [paramKey, beforeParam] of beforeParams) {
      const afterParam = afterParams.get(paramKey);
      if (!afterParam) {
        endpointDrafts.push(
          draft({
            kind: 'parameter_removed',
            severity: beforeParam.required ? 'breaking' : 'non_breaking',
            location: 'parameter',
            method,
            path,
            parameter: beforeParam.name,
            parameterIn: beforeParam.in,
            description: `删除${beforeParam.required ? '必填' : ''}参数：${key}（${beforeParam.in}:${beforeParam.name}）`,
          }),
        );
        continue;
      }
      if (!beforeParam.required && afterParam.required) {
        endpointDrafts.push(
          draft({
            kind: 'parameter_required',
            severity: 'breaking',
            location: 'parameter',
            method,
            path,
            parameter: afterParam.name,
            parameterIn: afterParam.in,
            description: `参数变为必填：${key}（${afterParam.in}:${afterParam.name}）`,
          }),
        );
      } else if (beforeParam.required && !afterParam.required) {
        endpointDrafts.push(
          draft({
            kind: 'parameter_required',
            severity: 'non_breaking',
            location: 'parameter',
            method,
            path,
            parameter: afterParam.name,
            parameterIn: afterParam.in,
            description: `参数变为可选：${key}（${afterParam.in}:${afterParam.name}）`,
          }),
        );
      }
      const beforeSchema = resolveSchema(before.schemas, beforeParam.schema) ?? {};
      const afterSchema = resolveSchema(after.schemas, afterParam.schema) ?? {};
      const beforeType = typeof beforeSchema.type === 'string' ? beforeSchema.type : undefined;
      const afterType = typeof afterSchema.type === 'string' ? afterSchema.type : undefined;
      if (beforeType && afterType && beforeType !== afterType) {
        endpointDrafts.push(
          draft({
            kind: 'parameter_changed',
            severity: 'breaking',
            location: 'parameter',
            method,
            path,
            parameter: afterParam.name,
            parameterIn: afterParam.in,
            before: beforeType,
            after: afterType,
            description: `参数类型变更：${key}（${afterParam.in}:${afterParam.name}，${beforeType} → ${afterType}）`,
          }),
        );
      }
      const beforeEnum = Array.isArray(beforeSchema.enum) ? beforeSchema.enum : undefined;
      const afterEnum = Array.isArray(afterSchema.enum) ? afterSchema.enum : undefined;
      const enumChange = compareEnumValues(beforeEnum, afterEnum, 'parameter');
      if (enumChange) {
        endpointDrafts.push(
          draft({
            kind: 'parameter_changed',
            severity: enumChange.breaking ? 'breaking' : 'non_breaking',
            location: 'parameter',
            method,
            path,
            parameter: afterParam.name,
            parameterIn: afterParam.in,
            before: beforeEnum,
            after: afterEnum,
            description: `参数枚举值变更：${key}（${afterParam.in}:${afterParam.name}，${enumChange.description}）`,
          }),
        );
      }
    }
    for (const [paramKey, afterParam] of afterParams) {
      if (beforeParams.has(paramKey)) continue;
      endpointDrafts.push(
        draft({
          kind: 'parameter_added',
          severity: afterParam.required ? 'breaking' : 'non_breaking',
          location: 'parameter',
          method,
          path,
          parameter: afterParam.name,
          parameterIn: afterParam.in,
          after: afterParam.schema,
          description: `新增${afterParam.required ? '必填' : ''}参数：${key}（${afterParam.in}:${afterParam.name}）`,
        }),
      );
    }

    endpointDrafts.push(
      ...diffFields({
        side: 'request',
        beforeFields: flattenSchema(before.schemas, beforeEp.requestSchema),
        afterFields: flattenSchema(after.schemas, afterEp.requestSchema),
        method,
        path,
        key,
      }),
      ...diffFields({
        side: 'response',
        beforeFields: flattenSchema(before.schemas, beforeEp.responseSchema),
        afterFields: flattenSchema(after.schemas, afterEp.responseSchema),
        method,
        path,
        key,
      }),
    );

    if (endpointDrafts.length > 0) {
      changed.push(key);
      drafts.push(...endpointDrafts);
    }
  }

  const changes: OpenApiChange[] = drafts.map((item, index) => ({
    id: `chg-${index + 1}`,
    breaking: item.severity === 'breaking',
    ...item,
  }));
  const summary = {
    total: changes.length,
    breaking: changes.filter((item) => item.severity === 'breaking').length,
    nonBreaking: changes.filter((item) => item.severity === 'non_breaking').length,
    info: changes.filter((item) => item.severity === 'info').length,
  };
  return { changes, summary, endpoints: { added, removed, changed } };
}

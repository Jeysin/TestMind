import { type DiffEndpoint, type OpenApiChange, resolveSchema } from '@testmind/core';

export interface CaseSnapshotLike {
  name?: string;
  description?: string;
  method?: string;
  path?: string;
  scenario?: string;
  request?: Record<string, unknown>;
  assertions?: Array<Record<string, unknown>>;
  variables?: unknown[];
  tags?: string[];
  scripts?: Record<string, unknown>;
  extractions?: unknown[];
  confidence?: number;
  [key: string]: unknown;
}

export interface FixtureProposalResult {
  rationale: string;
  changeSummary: string;
  proposedCase: CaseSnapshotLike;
}

interface PathSegment {
  key: string;
  array: boolean;
}

function parseFieldPath(field: string): PathSegment[] {
  return field
    .split('.')
    .filter(Boolean)
    .map((raw) => ({
      key: raw.replace(/\[\]$/, ''),
      array: raw.endsWith('[]'),
    }));
}

function getAtPath(body: unknown, field: string): { exists: boolean; value?: unknown } {
  const segments = parseFieldPath(field);
  let current: unknown = body;
  for (const segment of segments) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return { exists: false };
    }
    if (segment.array) {
      if (!Array.isArray(current) || current.length === 0) return { exists: false };
      current = current[0];
    }
    if (segment.key) {
      if (current === null || typeof current !== 'object' || Array.isArray(current)) {
        return { exists: false };
      }
      if (!(segment.key in (current as Record<string, unknown>))) return { exists: false };
      current = (current as Record<string, unknown>)[segment.key];
    }
  }
  return { exists: true, value: current };
}

function setAtPath(body: Record<string, unknown>, field: string, value: unknown): void {
  const segments = parseFieldPath(field);
  if (segments.length === 0) return;
  let current: unknown = body;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (current === null || typeof current !== 'object') return;
    if (segment.array) {
      if (!Array.isArray(current) || current.length === 0) return;
      if (index === segments.length - 1) {
        current[0] = value;
        return;
      }
      current = current[0];
      continue;
    }
    const record = current as Record<string, unknown>;
    if (index === segments.length - 1) {
      record[segment.key] = value;
      return;
    }
    if (!(segment.key in record) || record[segment.key] === null) {
      record[segment.key] = {};
    }
    current = record[segment.key];
  }
}

function deleteAtPath(body: Record<string, unknown>, field: string): void {
  const segments = parseFieldPath(field);
  if (segments.length === 0) return;
  let current: unknown = body;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (current === null || typeof current !== 'object') return;
    if (segment.array) {
      if (!Array.isArray(current) || current.length === 0) return;
      current = current[0];
      continue;
    }
    const record = current as Record<string, unknown>;
    if (index === segments.length - 1) {
      delete record[segment.key];
      return;
    }
    if (!(segment.key in record)) return;
    current = record[segment.key];
  }
}

export function convertToType(value: unknown, type: string): unknown {
  if (type === 'string') return typeof value === 'string' ? value : String(value ?? 'sample');
  if (type === 'integer' || type === 'number') {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 1;
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    return String(value) === 'true';
  }
  if (type === 'array') return Array.isArray(value) ? value : [];
  if (type === 'object') {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  if (type === 'null') return null;
  return value;
}

function sampleValue(schemas: Record<string, unknown>, schema: unknown, depth = 0): unknown {
  if (depth > 4) return 'sample';
  const resolved = resolveSchema(schemas, schema);
  if (!resolved) return 'sample';
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];
  const type = typeof resolved.type === 'string' ? resolved.type : undefined;
  if (type === 'object' || (resolved.properties && typeof resolved.properties === 'object')) {
    const result: Record<string, unknown> = {};
    const properties = (resolved.properties ?? {}) as Record<string, unknown>;
    for (const [key, propSchema] of Object.entries(properties)) {
      result[key] = sampleValue(schemas, propSchema, depth + 1);
    }
    return result;
  }
  if (type === 'array') return [sampleValue(schemas, resolved.items, depth + 1)];
  if (type === 'integer' || type === 'number') {
    return typeof resolved.minimum === 'number' ? resolved.minimum : 1;
  }
  if (type === 'boolean') return true;
  return 'sample';
}

function fieldLeaf(field: string): string {
  const segments = field.split('.').filter(Boolean);
  return (segments[segments.length - 1] ?? field).replace(/\[\]$/, '');
}

function assertionReferences(assertion: Record<string, unknown>, field: string): boolean {
  const leaf = fieldLeaf(field);
  const type = String(assertion.type ?? '');
  if (type === 'jsonField' || type === 'jsonType') {
    const path = String(assertion.path ?? '');
    return path.includes(leaf) || path.includes(field);
  }
  if (type === 'jsonRequired') {
    const fields = Array.isArray(assertion.fields) ? assertion.fields.map(String) : [];
    return fields.includes(leaf) || fields.includes(field);
  }
  if (type === 'schema') return JSON.stringify(assertion.schema ?? {}).includes(leaf);
  if (type === 'businessRule') return String(assertion.expression ?? '').includes(leaf);
  return false;
}

function appendNote(caseSnapshot: CaseSnapshotLike, note: string): void {
  const current = typeof caseSnapshot.description === 'string' ? caseSnapshot.description : '';
  if (current.includes(note)) return;
  caseSnapshot.description = current ? `${current}\n${note}` : note;
}

function addTag(caseSnapshot: CaseSnapshotLike, tag: string): void {
  const tags = Array.isArray(caseSnapshot.tags) ? [...caseSnapshot.tags] : [];
  if (!tags.includes(tag)) tags.push(tag);
  caseSnapshot.tags = tags;
}

export function buildFixtureProposal(
  currentCase: CaseSnapshotLike,
  changes: OpenApiChange[],
  reasons: string[],
  options: { needsReview?: boolean; locale?: string | null } = {},
): FixtureProposalResult {
  const isEn = typeof options.locale === 'string' && options.locale.toLowerCase().startsWith('en');
  const sep = isEn ? '; ' : '；';
  const proposed = JSON.parse(JSON.stringify(currentCase)) as CaseSnapshotLike;
  const request = (
    proposed.request && typeof proposed.request === 'object' ? proposed.request : {}
  ) as Record<string, unknown>;
  if (!request.query || typeof request.query !== 'object') request.query = {};
  if (!request.headers || typeof request.headers !== 'object') request.headers = {};
  if (!request.pathParams || typeof request.pathParams !== 'object') request.pathParams = {};
  proposed.request = request;
  const assertions = Array.isArray(proposed.assertions)
    ? (proposed.assertions as Array<Record<string, unknown>>).map((item) => ({ ...item }))
    : [];
  const method = String(proposed.method ?? '').toUpperCase();
  const path = String(proposed.path ?? '');
  const relevant = changes.filter(
    (change) => change.method?.toUpperCase() === method && change.path === path,
  );
  const notes: string[] = [];

  for (const change of relevant) {
    const field = change.field ?? '';
    switch (change.kind) {
      case 'endpoint_removed':
        addTag(proposed, 'deprecated');
        notes.push(`接口已删除，用例已标记 deprecated（${change.description}）`);
        break;
      case 'status_code_changed': {
        let updated = false;
        for (const assertion of assertions) {
          if (assertion.type === 'status' && typeof change.after === 'number') {
            assertion.expected = change.after;
            updated = true;
          }
        }
        if (!updated && typeof change.after === 'number') {
          assertions.push({ type: 'status', expected: change.after });
        }
        notes.push(`成功状态码由 ${String(change.before)} 更新为 ${String(change.after)}`);
        break;
      }
      case 'security_changed':
        if (change.after === true) request.auth = true;
        notes.push('根据鉴权变更调整 request.auth');
        break;
      case 'parameter_added':
      case 'parameter_required': {
        const paramIn = change.parameterIn ?? 'query';
        const name = change.parameter ?? '';
        if (!name) break;
        const bucket =
          paramIn === 'header' ? 'headers' : paramIn === 'path' ? 'pathParams' : 'query';
        const target = request[bucket] as Record<string, unknown>;
        if (!(name in target)) {
          target[name] = paramIn === 'path' ? '1' : 'sample';
          notes.push(`补充${paramIn}参数 ${name}`);
        }
        break;
      }
      case 'parameter_removed': {
        const paramIn = change.parameterIn ?? 'query';
        const name = change.parameter ?? '';
        const bucket =
          paramIn === 'header' ? 'headers' : paramIn === 'path' ? 'pathParams' : 'query';
        const target = request[bucket] as Record<string, unknown>;
        if (name in target) {
          delete target[name];
          notes.push(`移除已删除的${paramIn}参数 ${name}`);
        }
        break;
      }
      case 'parameter_changed': {
        const paramIn = change.parameterIn ?? 'query';
        const name = change.parameter ?? '';
        const bucket =
          paramIn === 'header' ? 'headers' : paramIn === 'path' ? 'pathParams' : 'query';
        const target = request[bucket] as Record<string, unknown>;
        if (!(name in target)) break;
        if (Array.isArray(change.after) && change.after.length > 0) {
          if (!change.after.some((item) => String(item) === String(target[name]))) {
            target[name] = String(change.after[0]);
            notes.push(`更新${paramIn}参数 ${name} 为 ${String(change.after[0])}`);
          }
        } else if (typeof change.after === 'string') {
          target[name] = String(convertToType(target[name], change.after));
          notes.push(`调整${paramIn}参数 ${name} 类型`);
        }
        break;
      }
      case 'request_field_required_added':
      case 'request_field_added': {
        if (!field) break;
        const body = (
          request.body && typeof request.body === 'object' && !Array.isArray(request.body)
            ? request.body
            : {}
        ) as Record<string, unknown>;
        request.body = body;
        const found = getAtPath(body, field);
        if (!found.exists && typeof change.after === 'string') {
          setAtPath(body, field, convertToType(undefined, change.after));
          notes.push(`补充请求字段 ${field}`);
        } else if (change.kind === 'request_field_required_added') {
          notes.push(`请求字段 ${field} 变为必填，确认用例已提供`);
        }
        break;
      }
      case 'request_field_type_changed': {
        if (!field || typeof change.after !== 'string') break;
        const body = (
          request.body && typeof request.body === 'object' && !Array.isArray(request.body)
            ? request.body
            : {}
        ) as Record<string, unknown>;
        const found = getAtPath(body, field);
        if (found.exists) {
          const next = convertToType(found.value, change.after);
          setAtPath(body, field, next);
          notes.push(`请求字段 ${field} 类型调整为 ${change.after}`);
        }
        break;
      }
      case 'request_field_enum_changed': {
        if (!field || !Array.isArray(change.after) || change.after.length === 0) break;
        const body = (
          request.body && typeof request.body === 'object' && !Array.isArray(request.body)
            ? request.body
            : {}
        ) as Record<string, unknown>;
        const found = getAtPath(body, field);
        if (
          found.exists &&
          !change.after.some((item) => JSON.stringify(item) === JSON.stringify(found.value))
        ) {
          setAtPath(body, field, change.after[0]);
          notes.push(`请求字段 ${field} 更新为合法枚举值 ${String(change.after[0])}`);
        }
        break;
      }
      case 'request_field_removed': {
        if (!field) break;
        const body = (
          request.body && typeof request.body === 'object' && !Array.isArray(request.body)
            ? request.body
            : {}
        ) as Record<string, unknown>;
        if (getAtPath(body, field).exists) {
          deleteAtPath(body, field);
          notes.push(`移除已删除的请求字段 ${field}`);
        }
        break;
      }
      case 'response_field_type_changed': {
        if (!field || typeof change.after !== 'string') break;
        for (const assertion of assertions) {
          if (!assertionReferences(assertion, field)) continue;
          if (assertion.type === 'jsonType') {
            assertion.expected = change.after;
          } else if (assertion.type === 'jsonField' && assertion.expected !== undefined) {
            assertion.expected = convertToType(assertion.expected, change.after);
          }
        }
        notes.push(`响应字段 ${field} 类型变更，更新相关断言`);
        break;
      }
      case 'response_field_enum_changed': {
        if (!field || !Array.isArray(change.after) || change.after.length === 0) break;
        for (const assertion of assertions) {
          if (assertion.type !== 'jsonField' || !assertionReferences(assertion, field)) continue;
          if (
            !change.after.some(
              (item) => JSON.stringify(item) === JSON.stringify(assertion.expected),
            )
          ) {
            assertion.expected = change.after[0];
          }
        }
        notes.push(`响应字段 ${field} 枚举值变更，更新断言预期`);
        break;
      }
      case 'response_field_removed': {
        if (!field) break;
        for (let index = assertions.length - 1; index >= 0; index -= 1) {
          const assertion = assertions[index];
          if (assertion.type === 'jsonRequired') {
            const fields = Array.isArray(assertion.fields)
              ? assertion.fields
                  .map(String)
                  .filter((item) => item !== fieldLeaf(field) && item !== field)
              : [];
            if (fields.length === 0) {
              assertions.splice(index, 1);
            } else {
              assertion.fields = fields;
            }
          } else if (
            (assertion.type === 'jsonField' || assertion.type === 'jsonType') &&
            assertionReferences(assertion, field)
          ) {
            assertions.splice(index, 1);
          }
        }
        notes.push(`响应字段 ${field} 已删除，移除相关断言`);
        break;
      }
      case 'response_field_required_removed': {
        if (!field) break;
        for (const assertion of assertions) {
          if (assertion.type !== 'jsonRequired' || !Array.isArray(assertion.fields)) continue;
          assertion.fields = assertion.fields
            .map(String)
            .filter((item) => item !== fieldLeaf(field) && item !== field);
        }
        notes.push(`响应字段 ${field} 不再保证返回，调整必填断言`);
        break;
      }
      case 'degraded':
      case 'code_file_changed':
      case 'schema_changed':
        notes.push(change.description);
        break;
      default:
        break;
    }
  }

  if (notes.length === 0) {
    notes.push(
      ...(reasons.length > 0
        ? reasons
        : [isEn ? 'Sync case with API changes' : '根据接口变更同步用例']),
    );
  }
  addTag(proposed, 'change-sync');
  if (options.needsReview) addTag(proposed, 'needs-review');
  appendNote(
    proposed,
    `${isEn ? '[Change sync]' : '[变更同步]'} ${isEn ? notes.join(sep) : notes.join(sep)}`,
  );
  if (assertions.length > 0) proposed.assertions = assertions;
  const relevantCount = relevant.length || changes.length;
  const rationale = isEn
    ? reasons.length > 0
      ? `Update suggestions generated from ${relevantCount} changes: ${reasons.join(sep)}`
      : `Update suggestions generated from ${relevantCount} API changes`
    : reasons.length > 0
      ? `根据 ${relevantCount} 项变更生成更新建议：${reasons.join(sep)}`
      : `根据 ${relevantCount} 项接口变更生成更新建议`;
  return {
    rationale,
    changeSummary: isEn
      ? `Change sync: ${reasons[0] ?? notes[0] ?? 'Adapt to API changes'}`
      : `变更同步：${reasons[0] ?? notes[0] ?? '适配接口变更'}`,
    proposedCase: proposed,
  };
}

export function buildNewCaseProposal(
  endpoint: DiffEndpoint,
  schemas: Record<string, unknown>,
  reason: string,
  locale?: string | null,
): FixtureProposalResult & { title: string } {
  const isEn = typeof locale === 'string' && locale.toLowerCase().startsWith('en');
  const method = endpoint.method.toUpperCase();
  const path = endpoint.path;
  const pathParams: Record<string, string> = {};
  for (const match of path.matchAll(/\{([^}]+)\}/g)) {
    pathParams[match[1]] = '1';
  }
  const body =
    ['POST', 'PUT', 'PATCH'].includes(method) && endpoint.requestSchema
      ? sampleValue(schemas, endpoint.requestSchema)
      : undefined;
  const request: Record<string, unknown> = {
    pathParams,
    query: {},
    headers: {},
    auth: Boolean(endpoint.requiresAuth),
  };
  if (body !== undefined) request.body = body;
  const successCode =
    endpoint.successCode ?? (method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200);
  const assertions: Array<Record<string, unknown>> = [{ type: 'status', expected: successCode }];
  const responseSchema = resolveSchema(schemas, endpoint.responseSchema);
  if (responseSchema) {
    if (responseSchema.type === 'array') {
      assertions.push({ type: 'jsonType', path: '$', expected: 'array' });
    } else if (responseSchema.type === 'object') {
      const required = Array.isArray(responseSchema.required)
        ? responseSchema.required.map(String)
        : [];
      if (required.length > 0) {
        assertions.push({ type: 'jsonRequired', path: '$', fields: required });
      } else {
        assertions.push({ type: 'jsonType', path: '$', expected: 'object' });
      }
    }
  }
  const proposedCase: CaseSnapshotLike = {
    name: isEn ? `${method} ${path} - New endpoint coverage` : `${method} ${path} - 新增接口覆盖`,
    description: reason,
    method,
    path,
    scenario: 'positive',
    request,
    assertions,
    variables: [],
    tags: ['change-sync', 'positive'],
    scripts: {},
    extractions: [],
    confidence: 0.75,
    source: 'ai',
  };
  return {
    title: isEn ? `New case: ${method} ${path}` : `新增用例：${method} ${path}`,
    rationale: reason,
    changeSummary: isEn
      ? `Change sync new case: ${method} ${path}`
      : `变更同步新增用例：${method} ${path}`,
    proposedCase,
  };
}

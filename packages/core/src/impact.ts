import type { OpenApiChange } from './openapi-diff';

export type ImpactCategory =
  'will_fail' | 'assertion_update' | 'coverage_gap' | 'needs_review' | 'unaffected';

export interface ImpactCaseLike {
  id: string;
  name: string;
  method: string;
  path: string;
  scenario?: string;
  version?: number;
  request?: {
    pathParams?: Record<string, unknown>;
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    body?: unknown;
    auth?: boolean;
    [key: string]: unknown;
  };
  assertions?: Array<Record<string, unknown>>;
}

export interface CaseImpactResult {
  category: ImpactCategory | null;
  confidence: number;
  reasons: string[];
  changeIds: string[];
  needsReview: boolean;
}

export interface CoverageGapSuggestion {
  method: string;
  path: string;
  reason: string;
  confidence: number;
  changeIds: string[];
  needsReview: boolean;
}

const CATEGORY_PRIORITY: Record<'will_fail' | 'assertion_update' | 'needs_review', number> = {
  will_fail: 4,
  assertion_update: 3,
  needs_review: 2,
};

interface Trigger {
  category: 'will_fail' | 'assertion_update' | 'needs_review';
  confidence: number;
  reason: string;
  changeId: string;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function matchesType(value: unknown, type: string): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'array') return Array.isArray(value);
  if (type === 'object')
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'null') return value === null;
  return true;
}

export function getFieldValue(body: unknown, field: string): { exists: boolean; value?: unknown } {
  if (!field) return { exists: false };
  const parts = field.split('.').filter(Boolean);
  let current: unknown = body;
  for (const rawPart of parts) {
    if (rawPart === '[]') {
      if (!Array.isArray(current) || current.length === 0) return { exists: false };
      current = current[0];
      continue;
    }
    const isArray = rawPart.endsWith('[]');
    const part = isArray ? rawPart.slice(0, -2) : rawPart;
    if (current === null || current === undefined || typeof current !== 'object') {
      return { exists: false };
    }
    if (Array.isArray(current)) {
      if (current.length === 0) return { exists: false };
      current = current[0];
    }
    if (typeof current !== 'object' || current === null) return { exists: false };
    if (!(part in (current as Record<string, unknown>))) return { exists: false };
    current = (current as Record<string, unknown>)[part];
    if (isArray) {
      if (!Array.isArray(current) || current.length === 0) return { exists: false };
      current = current[0];
    }
  }
  return { exists: true, value: current };
}

function expectsClientError(testCase: ImpactCaseLike): boolean {
  return (testCase.assertions ?? []).some((assertion) => {
    if (String(assertion.type) !== 'status') return false;
    const expected = Number(assertion.expected);
    return expected >= 400 && expected < 500;
  });
}

function assertionsReferenceField(
  assertions: Array<Record<string, unknown>>,
  field: string,
): boolean {
  if (!field) return false;
  const segments = field
    .split('.')
    .map((segment) => segment.replace(/\[\]/g, ''))
    .filter(Boolean);
  const leaf = segments[segments.length - 1] ?? field;
  const top = segments[0] ?? field;
  for (const assertion of assertions) {
    const type = String(assertion.type ?? '');
    if (type === 'jsonField' || type === 'jsonType') {
      const path = String(assertion.path ?? '');
      if (path.includes(leaf) || path.includes(field)) return true;
    } else if (type === 'jsonRequired') {
      const fields = Array.isArray(assertion.fields) ? assertion.fields.map(String) : [];
      if (fields.includes(top) || fields.includes(leaf) || fields.includes(field)) return true;
    } else if (type === 'schema') {
      if (JSON.stringify(assertion.schema ?? {}).includes(leaf)) return true;
    } else if (type === 'businessRule') {
      if (String(assertion.expression ?? '').includes(leaf)) return true;
    } else if (type === 'header') {
      if (String(assertion.path ?? '').toLowerCase() === leaf.toLowerCase()) return true;
    }
  }
  return false;
}

function caseRequestHasParameter(
  testCase: ImpactCaseLike,
  parameterIn: string,
  name: string,
): boolean {
  if (!name) return false;
  const request = testCase.request ?? {};
  if (parameterIn === 'path') {
    return (
      Boolean(request.pathParams && name in request.pathParams) ||
      testCase.path.includes(`{${name}}`)
    );
  }
  if (parameterIn === 'header') {
    return Object.keys(request.headers ?? {}).some(
      (key) => key.toLowerCase() === name.toLowerCase(),
    );
  }
  if (parameterIn === 'query') {
    return Boolean(request.query && name in request.query);
  }
  return false;
}

function caseRequestParameterValue(
  testCase: ImpactCaseLike,
  parameterIn: string,
  name: string,
): unknown {
  const request = testCase.request ?? {};
  if (parameterIn === 'path') return request.pathParams?.[name];
  if (parameterIn === 'query') return request.query?.[name];
  if (parameterIn === 'header') {
    const key = Object.keys(request.headers ?? {}).find(
      (item) => item.toLowerCase() === name.toLowerCase(),
    );
    return key ? request.headers?.[key] : undefined;
  }
  return undefined;
}

export function classifyCaseImpact(
  testCase: ImpactCaseLike,
  changes: OpenApiChange[],
): CaseImpactResult {
  const method = testCase.method.toUpperCase();
  const relevant = changes.filter(
    (change) => change.method?.toUpperCase() === method && change.path === testCase.path,
  );
  if (relevant.length === 0) {
    return { category: null, confidence: 0, reasons: [], changeIds: [], needsReview: false };
  }
  const assertions = testCase.assertions ?? [];
  const clientErrorCase = expectsClientError(testCase);
  const triggers: Trigger[] = [];
  const add = (
    category: Trigger['category'],
    confidence: number,
    reason: string,
    changeId: string,
  ) => {
    triggers.push({ category, confidence, reason, changeId });
  };

  for (const change of relevant) {
    switch (change.kind) {
      case 'endpoint_removed':
        add('will_fail', 0.95, `接口已删除（${change.description}），用例执行将失败`, change.id);
        break;
      case 'status_code_changed': {
        const statusAssertions = assertions.filter((assertion) => assertion.type === 'status');
        if (statusAssertions.length === 0) {
          add('needs_review', 0.5, change.description, change.id);
          break;
        }
        const affected = statusAssertions.some((assertion) => {
          const expected = Number(assertion.expected);
          return expected === Number(change.before) || (expected >= 200 && expected < 300);
        });
        if (affected) {
          add(
            'assertion_update',
            0.85,
            `成功状态码变更（${String(change.before)} → ${String(change.after)}），状态码断言需更新`,
            change.id,
          );
        }
        break;
      }
      case 'security_changed':
        if (change.after === true && testCase.request?.auth !== false && !clientErrorCase) {
          add('will_fail', 0.75, '接口新增鉴权要求，用例未关闭鉴权', change.id);
        }
        break;
      case 'parameter_added':
        if (
          change.severity === 'breaking' &&
          !caseRequestHasParameter(testCase, change.parameterIn ?? 'query', change.parameter ?? '')
        ) {
          add(
            'will_fail',
            0.8,
            `新增必填参数（${change.parameterIn}:${change.parameter}），用例未提供`,
            change.id,
          );
        }
        break;
      case 'parameter_required':
        if (
          change.severity === 'breaking' &&
          !caseRequestHasParameter(testCase, change.parameterIn ?? 'query', change.parameter ?? '')
        ) {
          add(
            'will_fail',
            0.8,
            `参数变为必填（${change.parameterIn}:${change.parameter}），用例未提供`,
            change.id,
          );
        }
        break;
      case 'parameter_removed':
        if (
          caseRequestHasParameter(testCase, change.parameterIn ?? 'query', change.parameter ?? '')
        ) {
          add(
            'needs_review',
            0.55,
            `参数已删除（${change.parameterIn}:${change.parameter}），用例仍传递该参数，需人工确认`,
            change.id,
          );
        }
        break;
      case 'parameter_changed':
        if (
          change.severity === 'breaking' &&
          caseRequestHasParameter(testCase, change.parameterIn ?? 'query', change.parameter ?? '')
        ) {
          if (Array.isArray(change.before) && Array.isArray(change.after)) {
            const value = caseRequestParameterValue(
              testCase,
              change.parameterIn ?? 'query',
              change.parameter ?? '',
            );
            const allowed = change.after.some(
              (item) => sameJson(item, value) || String(item) === String(value),
            );
            if (!allowed) {
              add(
                'will_fail',
                0.8,
                `参数枚举值变更，用例值 ${String(value)} 不在新枚举中`,
                change.id,
              );
            }
          } else {
            add('will_fail', 0.7, change.description, change.id);
          }
        }
        break;
      case 'request_field_required_added': {
        if (clientErrorCase) break;
        const field = change.field ?? '';
        if (!getFieldValue(testCase.request?.body, field).exists) {
          add('will_fail', 0.85, `新增必填请求字段 ${field}，用例请求体未提供`, change.id);
        }
        break;
      }
      case 'request_field_type_changed': {
        if (clientErrorCase) break;
        const field = change.field ?? '';
        const found = getFieldValue(testCase.request?.body, field);
        if (
          found.exists &&
          typeof change.after === 'string' &&
          !matchesType(found.value, change.after)
        ) {
          add(
            'will_fail',
            0.8,
            `请求字段类型变更（${field}: ${String(change.before)} → ${String(change.after)}），用例值类型不匹配`,
            change.id,
          );
        }
        break;
      }
      case 'request_field_enum_changed': {
        if (clientErrorCase) break;
        const field = change.field ?? '';
        const found = getFieldValue(testCase.request?.body, field);
        if (
          found.exists &&
          Array.isArray(change.after) &&
          !change.after.some((item) => sameJson(item, found.value))
        ) {
          add(
            'will_fail',
            0.85,
            `请求字段枚举值变更（${field}），用例值 ${JSON.stringify(found.value)} 不在新枚举中`,
            change.id,
          );
        }
        break;
      }
      case 'request_field_removed': {
        if (clientErrorCase) break;
        const field = change.field ?? '';
        if (getFieldValue(testCase.request?.body, field).exists) {
          add(
            'needs_review',
            0.55,
            `请求字段已删除（${field}），用例仍发送该字段，需人工确认`,
            change.id,
          );
        }
        break;
      }
      case 'response_field_removed':
      case 'response_field_type_changed':
      case 'response_field_enum_changed':
      case 'response_field_required_removed': {
        if (clientErrorCase) break;
        const field = change.field ?? '';
        if (assertionsReferenceField(assertions, field)) {
          add(
            'assertion_update',
            change.kind === 'response_field_required_removed' ? 0.75 : 0.85,
            `${change.description}，用例断言引用了该字段，需更新断言`,
            change.id,
          );
        } else {
          add(
            'needs_review',
            0.45,
            `${change.description}，用例未直接断言该字段，需人工确认`,
            change.id,
          );
        }
        break;
      }
      case 'schema_changed':
      case 'degraded':
        add('needs_review', 0.4, change.description, change.id);
        break;
      default:
        break;
    }
  }

  if (triggers.length === 0) {
    return { category: null, confidence: 0, reasons: [], changeIds: [], needsReview: false };
  }
  const sorted = [...triggers].sort(
    (a, b) =>
      CATEGORY_PRIORITY[b.category] - CATEGORY_PRIORITY[a.category] || b.confidence - a.confidence,
  );
  const top = sorted[0];
  const confidence = Math.max(...sorted.map((item) => item.confidence));
  return {
    category: top.category,
    confidence: Number(confidence.toFixed(2)),
    reasons: [...new Set(sorted.map((item) => item.reason))],
    changeIds: [...new Set(sorted.map((item) => item.changeId))],
    needsReview: top.category === 'needs_review' || confidence < 0.7,
  };
}

export function deriveCoverageGaps(changes: OpenApiChange[]): CoverageGapSuggestion[] {
  const gaps: CoverageGapSuggestion[] = [];
  for (const change of changes) {
    if (!change.method || !change.path) continue;
    const method = change.method.toUpperCase();
    if (change.kind === 'endpoint_added') {
      gaps.push({
        method,
        path: change.path,
        reason: `新增接口 ${method} ${change.path}，建议补充用例覆盖`,
        confidence: 0.75,
        changeIds: [change.id],
        needsReview: false,
      });
    } else if (change.kind === 'response_field_added') {
      gaps.push({
        method,
        path: change.path,
        reason: `响应新增字段 ${change.field}，建议补充断言覆盖`,
        confidence: 0.6,
        changeIds: [change.id],
        needsReview: true,
      });
    } else if (change.kind === 'request_field_added') {
      gaps.push({
        method,
        path: change.path,
        reason: `请求新增可选字段 ${change.field}，可补充边界覆盖`,
        confidence: 0.55,
        changeIds: [change.id],
        needsReview: true,
      });
    }
  }
  return gaps;
}

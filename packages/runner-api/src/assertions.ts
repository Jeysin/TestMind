import { isDeepStrictEqual } from 'node:util';
import vm from 'node:vm';
import Ajv from 'ajv';
import { JSONPath } from 'jsonpath-plus';
import type { AssertionResult, RunnerAssertion } from './types';

const ajv = new Ajv({ allErrors: true, strict: false });

export interface AssertionContext {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  durationMs: number;
}

function getJsonPath(body: unknown, path: string): unknown {
  try {
    return JSONPath({ path: path || '$', json: body as object, wrap: false });
  } catch {
    return undefined;
  }
}

function checkType(value: unknown, expected: string): boolean {
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object')
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (expected === 'integer') return Number.isInteger(value);
  if (expected === 'null') return value === null;
  return typeof value === expected;
}

function evaluateBusinessRule(expression: string, context: AssertionContext): boolean {
  const sandbox = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
  });
  const payload = JSON.stringify({
    status: context.status,
    body: context.body ?? null,
    headers: context.headers ?? {},
    durationMs: context.durationMs,
  });
  const source = `(function () {
    const __input = JSON.parse(${JSON.stringify(payload)});
    const status = __input.status;
    const body = __input.body;
    const headers = __input.headers;
    const durationMs = __input.durationMs;
    return Boolean(${expression});
  })()`;
  return Boolean(vm.runInContext(source, sandbox, { timeout: 100 }));
}

export function evaluateAssertion(
  assertion: RunnerAssertion,
  context: AssertionContext,
): AssertionResult {
  const { status, headers, body, durationMs } = context;
  try {
    switch (assertion.type) {
      case 'status': {
        const expected = Number(assertion.expected);
        const passed = status === expected;
        return {
          type: assertion.type,
          passed,
          expected,
          actual: status,
          ...(passed ? {} : { message: `expected status ${expected}, got ${status}` }),
        };
      }
      case 'header': {
        const name = String(assertion.path ?? '').toLowerCase();
        const key = Object.keys(headers).find((item) => item.toLowerCase() === name);
        const actual = key ? headers[key] : undefined;
        if (assertion.exists === false || assertion.operator === 'notExists') {
          return {
            type: assertion.type,
            passed: actual === undefined,
            expected: 'absent',
            actual,
            ...(actual === undefined ? {} : { message: `unexpected header ${name}` }),
          };
        }
        if (assertion.expected === undefined) {
          const passed = actual !== undefined;
          return {
            type: assertion.type,
            passed,
            expected: 'present',
            actual,
            ...(passed ? {} : { message: `missing header ${name}` }),
          };
        }
        const passed = String(actual ?? '') === String(assertion.expected);
        return {
          type: assertion.type,
          passed,
          expected: assertion.expected,
          actual,
          ...(passed ? {} : { message: `header ${name} mismatch` }),
        };
      }
      case 'jsonField': {
        const path = String(assertion.path ?? '$');
        const actual = getJsonPath(body, path);
        const operator = assertion.operator;
        if (operator === 'notExists') {
          const passed = actual === undefined;
          return { type: assertion.type, passed, expected: 'absent', actual };
        }
        if (
          operator === 'exists' ||
          (assertion.exists === true && assertion.expected === undefined)
        ) {
          const passed = actual !== undefined;
          return { type: assertion.type, passed, expected: 'exists', actual };
        }
        if (operator === 'contains') {
          const passed = Array.isArray(actual)
            ? actual.includes(assertion.expected)
            : String(actual ?? '').includes(String(assertion.expected));
          return {
            type: assertion.type,
            passed,
            expected: assertion.expected,
            actual,
            ...(passed ? {} : { message: `${path} does not contain expected value` }),
          };
        }
        if (operator === 'regex') {
          const pattern = new RegExp(String(assertion.expected ?? assertion.pattern ?? ''));
          const passed = pattern.test(String(actual ?? ''));
          return {
            type: assertion.type,
            passed,
            expected: String(assertion.expected ?? assertion.pattern),
            actual,
            ...(passed ? {} : { message: `${path} does not match regex` }),
          };
        }
        if (operator === 'type') {
          const passed = checkType(actual, String(assertion.expected));
          return {
            type: assertion.type,
            passed,
            expected: assertion.expected,
            actual,
            ...(passed ? {} : { message: `${path} type mismatch` }),
          };
        }
        if (operator === 'gte' || operator === 'lte' || operator === 'gt' || operator === 'lt') {
          const left = Number(actual);
          const right = Number(assertion.expected);
          const passed =
            operator === 'gte'
              ? left >= right
              : operator === 'lte'
                ? left <= right
                : operator === 'gt'
                  ? left > right
                  : left < right;
          return {
            type: assertion.type,
            passed,
            expected: `${operator} ${right}`,
            actual,
            ...(passed ? {} : { message: `${path} ${operator} check failed` }),
          };
        }
        const expected = assertion.expected ?? assertion.value;
        const passed = isDeepStrictEqual(actual, expected);
        return {
          type: assertion.type,
          passed,
          expected,
          actual,
          ...(passed ? {} : { message: `${path} value mismatch` }),
        };
      }
      case 'jsonRequired': {
        const path = String(assertion.path ?? '$');
        const value = getJsonPath(body, path);
        if (value === null || typeof value !== 'object') {
          return {
            type: assertion.type,
            passed: false,
            expected: assertion.fields,
            actual: value,
            message: `expected object at ${path}`,
          };
        }
        const missing = (assertion.fields ?? []).filter(
          (field) => !(field in (value as Record<string, unknown>)),
        );
        return {
          type: assertion.type,
          passed: missing.length === 0,
          expected: assertion.fields,
          actual: Object.keys(value as Record<string, unknown>),
          ...(missing.length > 0 ? { message: `missing fields: ${missing.join(', ')}` } : {}),
        };
      }
      case 'jsonType': {
        const path = String(assertion.path ?? '$');
        const actual = getJsonPath(body, path);
        const expected = String(assertion.expected);
        const passed = checkType(actual, expected);
        return {
          type: assertion.type,
          passed,
          expected,
          actual: Array.isArray(actual) ? 'array' : typeof actual,
          ...(passed ? {} : { message: `expected ${expected} at ${path}` }),
        };
      }
      case 'schema': {
        const schema = assertion.schema ?? assertion.jsonSchema;
        if (!schema || typeof schema !== 'object') {
          return { type: assertion.type, passed: false, message: 'missing schema in assertion' };
        }
        const validate = ajv.compile(schema as object);
        const passed = validate(body) as boolean;
        return {
          type: assertion.type,
          passed,
          ...(passed
            ? {}
            : {
                message: `schema validation failed: ${(validate.errors ?? [])
                  .map((item) => `${item.instancePath} ${item.message}`)
                  .join('; ')}`,
                actual: validate.errors,
              }),
        };
      }
      case 'responseTime': {
        const expected = Number(assertion.expected);
        const passed = durationMs <= expected;
        return {
          type: assertion.type,
          passed,
          expected,
          actual: durationMs,
          ...(passed ? {} : { message: `response time ${durationMs}ms exceeds ${expected}ms` }),
        };
      }
      case 'businessRule': {
        const expression = String(assertion.expression ?? assertion.description ?? '');
        const passed = evaluateBusinessRule(expression, context);
        return {
          type: assertion.type,
          passed,
          expected: expression,
          actual: passed,
          ...(passed ? {} : { message: `business rule failed: ${expression}` }),
        };
      }
      default:
        return {
          type: assertion.type,
          passed: false,
          message: `unsupported assertion type: ${assertion.type}`,
        };
    }
  } catch (error) {
    return {
      type: assertion.type,
      passed: false,
      message: `assertion error: ${(error as Error).message}`,
    };
  }
}

export function evaluateAssertions(
  assertions: RunnerAssertion[],
  context: AssertionContext,
): AssertionResult[] {
  return assertions.map((assertion) => evaluateAssertion(assertion, context));
}

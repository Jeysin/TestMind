import { JSONPath } from 'jsonpath-plus';
import type { RunnerExtraction } from './types';

export class UnresolvedVariableError extends Error {
  constructor(
    public readonly variable: string,
    message: string,
    public readonly isSecret = false,
  ) {
    super(message);
    this.name = 'UnresolvedVariableError';
  }
}

export function buildVariables(
  caseVariables: Array<{ name: string; example?: string }> | undefined,
  envVariables: Record<string, string> | undefined,
  extraVariables: Record<string, string> | undefined,
  datasetRow: Record<string, unknown> | undefined,
  explicitVariables?: Record<string, string>,
  builtins?: Record<string, string>,
): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const variable of caseVariables ?? []) {
    if (variable.name && variable.example !== undefined) {
      variables[variable.name] = String(variable.example);
    }
  }
  Object.assign(variables, envVariables ?? {});
  Object.assign(variables, extraVariables ?? {});
  for (const [key, value] of Object.entries(datasetRow ?? {})) {
    if (value !== undefined && value !== null) {
      variables[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
    }
  }
  Object.assign(variables, explicitVariables ?? {});
  // Built-in variables are reserved and always win over user-provided values.
  Object.assign(variables, builtins ?? {});
  return variables;
}

export function renderTemplate(
  value: unknown,
  variables: Record<string, string>,
  secrets: Record<string, string>,
): unknown {
  if (typeof value === 'string') {
    return value.replace(
      /\{\{\s*(secret:)?([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,
      (_, secretFlag, name) => {
        if (secretFlag) {
          if (secrets[name] !== undefined) return secrets[name];
          throw new UnresolvedVariableError(name, `Unresolved secret reference: ${name}`, true);
        }
        if (variables[name] !== undefined) return variables[name];
        if (secrets[name] !== undefined) return secrets[name];
        throw new UnresolvedVariableError(name, `Unresolved variable: ${name}`);
      },
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderTemplate(item, variables, secrets));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = renderTemplate(item, variables, secrets);
    }
    return result;
  }
  return value;
}

/**
 * Renders only reserved built-in tokens (e.g. dataset row values containing {{__run_suffix}}).
 * Other placeholders are left untouched so dataset rows cannot reference arbitrary variables.
 */
export function renderBuiltinsOnly(
  value: unknown,
  builtins: Record<string, string> | undefined,
): unknown {
  if (!builtins || Object.keys(builtins).length === 0) return value;
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (token, name: string) =>
      builtins[name] !== undefined ? builtins[name] : token,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderBuiltinsOnly(item, builtins));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = renderBuiltinsOnly(item, builtins);
    }
    return result;
  }
  return value;
}

const SENSITIVE_KEY = /(password|passwd|secret|token|authorization|cookie|api[-_]?key)/i;

export function redactValue(value: unknown, secretValues: string[]): unknown {
  if (typeof value === 'string') {
    let result = value;
    for (const secret of secretValues) {
      if (secret && secret.length >= 4) {
        result = result.split(secret).join('***');
      }
    }
    return result;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secretValues));
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = '***';
      } else {
        result[key] = redactValue(item, secretValues);
      }
    }
    return result;
  }
  return value;
}

export function extractFromResponse(
  extractions: RunnerExtraction[] | undefined,
  body: unknown,
  headers: Record<string, string>,
  status: number,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const extraction of extractions ?? []) {
    try {
      if (extraction.source === 'header') {
        const key = Object.keys(headers).find(
          (name) => name.toLowerCase() === extraction.path.toLowerCase(),
        );
        if (key && headers[key] !== undefined) {
          result[extraction.name] = headers[key];
        }
      } else if (extraction.source === 'status') {
        result[extraction.name] = String(status);
      } else {
        const value = JSONPath({ path: extraction.path, json: body as object, wrap: false });
        if (value !== undefined && value !== null) {
          result[extraction.name] =
            typeof value === 'object' ? JSON.stringify(value) : String(value);
        }
      }
    } catch {
      // Ignore failed extraction; assertions/report will reflect missing variables.
    }
  }
  return result;
}

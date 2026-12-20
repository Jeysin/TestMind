import { JSONPath } from 'jsonpath-plus';
import type { RunnerExtraction } from './types';

export function buildVariables(
  caseVariables: Array<{ name: string; example?: string }> | undefined,
  envVariables: Record<string, string> | undefined,
  extraVariables: Record<string, string> | undefined,
  datasetRow: Record<string, unknown> | undefined,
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
          throw new Error(`Unresolved secret reference: ${name}`);
        }
        if (variables[name] !== undefined) return variables[name];
        if (secrets[name] !== undefined) return secrets[name];
        throw new Error(`Unresolved variable: ${name}`);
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

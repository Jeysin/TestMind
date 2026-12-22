import type { EndpointAnalysis, NormalizedParameter } from '@testmind/core';

export interface RepoFile {
  path: string;
  content: string;
}

export interface AnalyzedEndpoint {
  method: string;
  path: string;
  parameters?: NormalizedParameter[];
  requestSchema?: unknown;
  responseSchema?: unknown;
  requestContentType?: string;
  successCode?: number;
  requiresAuth?: boolean;
  summary?: string;
  operationId?: string;
  tags?: string[];
  requestBodyKind?: EndpointAnalysis['requestBodyKind'];
  responseBodyKind?: EndpointAnalysis['responseBodyKind'];
  gaps?: NonNullable<EndpointAnalysis['gaps']>;
  analysis?: EndpointAnalysis;
}

export interface LanguageAnalyzer {
  name: string;
  analyze(files: RepoFile[]): AnalyzedEndpoint[];
}

/** Normalize a route path the same way as the repository route scanner. */
export function normalizeAnalyzedPath(rawPath: string): string {
  let path = rawPath
    .trim()
    .replace(/<(?:\w+:)?(\w+)>/g, '{$1}')
    .replace(/\(\?P<(\w+)>[^)]+\)/g, '{$1}')
    .replace(/\[([^\]]+)\]/g, '{$1}');
  if (!path) return '/';
  const queryIndex = path.indexOf('?');
  if (queryIndex >= 0) path = path.slice(0, queryIndex);
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
  path = path.replace(/\/+/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path;
}

export function joinRoutePath(prefix: string, subPath: string): string {
  const cleanPrefix = prefix.trim().replace(/\/+$/, '');
  const cleanSub = subPath.trim();
  if (!cleanPrefix && !cleanSub) return '/';
  if (!cleanSub || cleanSub === '/') return cleanPrefix || '/';
  const normalizedSub = cleanSub.startsWith('/') ? cleanSub : `/${cleanSub}`;
  return `${cleanPrefix}${normalizedSub}` || '/';
}

export function endpointKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${normalizeAnalyzedPath(path)}`;
}

export function pathParameters(path: string): NormalizedParameter[] {
  const names = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  return names
    .filter((name): name is string => Boolean(name))
    .map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

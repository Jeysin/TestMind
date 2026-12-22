import {
  type EndpointAnalysis,
  type NormalizedEndpoint,
  type NormalizedParameter,
  parseOpenApiDocument,
} from '@testmind/core';
import type { AnalyzedEndpoint, LanguageAnalyzer, RepoFile } from './analyzers/analyzer-types';
import { endpointKey } from './analyzers/analyzer-types';
import { cppAnalyzer } from './analyzers/cpp-analyzer';
import { goAnalyzer } from './analyzers/go-analyzer';
import { javaAnalyzer } from './analyzers/java-analyzer';
import { jsAnalyzer } from './analyzers/js-analyzer';
import { pythonAnalyzer } from './analyzers/python-analyzer';
import { rustAnalyzer } from './analyzers/rust-analyzer';
import { parseRoutesFromFiles } from './git-parser';

export interface RepositoryAnalysis {
  endpoints: NormalizedEndpoint[];
  schemas: Record<string, unknown>;
  openapiSpecFiles: string[];
  analyzers: string[];
  stats: {
    total: number;
    withParameters: number;
    withRequestSchema: number;
    withResponseSchema: number;
  };
}

const ANALYZERS: LanguageAnalyzer[] = [
  javaAnalyzer,
  pythonAnalyzer,
  goAnalyzer,
  rustAnalyzer,
  jsAnalyzer,
  cppAnalyzer,
];

export function isOpenApiSpecFile(file: RepoFile): boolean {
  const lower = file.path.toLowerCase();
  if (!/\.(ya?ml|json)$/.test(lower)) return false;
  const base = lower.split('/').pop() ?? lower;
  const hasName =
    /(^|[._-])(openapi|swagger)([._-]|$)/.test(base) ||
    base.startsWith('openapi') ||
    base.startsWith('swagger');
  if (hasName) return true;
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return /^\s*(openapi|swagger)\s*:/m.test(file.content.slice(0, 4000));
  }
  return /^\s*\{\s*"(openapi|swagger)"\s*:/.test(file.content.slice(0, 4000));
}

function extractOpenApi(files: RepoFile[]): {
  endpoints: NormalizedEndpoint[];
  schemas: Record<string, unknown>;
  specFiles: string[];
} {
  const specFiles: string[] = [];
  const endpoints: NormalizedEndpoint[] = [];
  const schemas: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const file of files) {
    if (!isOpenApiSpecFile(file)) continue;
    if (file.content.length > 5 * 1024 * 1024) continue;
    try {
      const parsed = parseOpenApiDocument(file.content);
      specFiles.push(file.path);
      for (const [name, schema] of Object.entries(parsed.schemas ?? {})) {
        if (!(name in schemas)) schemas[name] = schema;
      }
      for (const endpoint of parsed.endpoints) {
        const key = endpointKey(endpoint.method, endpoint.path);
        if (seen.has(key)) continue;
        seen.add(key);
        endpoints.push({
          ...endpoint,
          analysis: {
            ...(endpoint.analysis ?? {}),
            source: 'openapi',
            confidence: 'declared',
            analyzer: 'openapi',
            sourceFile: file.path,
          },
        });
      }
    } catch {
      // Ignore non-OpenAPI or invalid spec-like files; source analysis still runs.
    }
  }
  return { endpoints, schemas, specFiles };
}

function schemaScore(route: AnalyzedEndpoint): number {
  let score = 0;
  if (route.requestSchema) score += 4;
  if (route.responseSchema) score += 3;
  if (route.parameters && route.parameters.length > 0) score += 2;
  if (route.analysis?.source === 'annotation') score += 1;
  if (route.summary) score += 1;
  return score;
}

function mergeParameters(
  base: NormalizedParameter[],
  extra: NormalizedParameter[] | undefined,
): NormalizedParameter[] {
  const merged = new Map<string, NormalizedParameter>();
  for (const param of base) merged.set(`${param.in}:${param.name}`, param);
  for (const param of extra ?? []) {
    if (!param?.name) continue;
    const key = `${param.in}:${param.name}`;
    const existing = merged.get(key);
    merged.set(
      key,
      existing ? { ...existing, ...param, schema: param.schema ?? existing.schema } : param,
    );
  }
  return [...merged.values()];
}

function applyAnalyzed(
  endpoint: NormalizedEndpoint,
  analyzed: AnalyzedEndpoint,
): NormalizedEndpoint {
  const hasSpecSchema = Boolean(
    endpoint.requestSchema || endpoint.responseSchema || endpoint.parameters.length > 0,
  );
  const next: NormalizedEndpoint = {
    ...endpoint,
    parameters: mergeParameters(endpoint.parameters, analyzed.parameters),
    ...(analyzed.requestSchema && !endpoint.requestSchema
      ? { requestSchema: analyzed.requestSchema }
      : {}),
    ...(analyzed.responseSchema && !endpoint.responseSchema
      ? { responseSchema: analyzed.responseSchema }
      : {}),
    ...(analyzed.requestContentType && !endpoint.requestContentType
      ? { requestContentType: analyzed.requestContentType }
      : {}),
    ...(analyzed.successCode && !hasSpecSchema ? { successCode: analyzed.successCode } : {}),
    ...(analyzed.requiresAuth ? { requiresAuth: true } : {}),
    ...(analyzed.operationId && !endpoint.operationId ? { operationId: analyzed.operationId } : {}),
    ...(analyzed.summary &&
    (!endpoint.summary || endpoint.summary === `${endpoint.method} ${endpoint.path}`)
      ? { summary: analyzed.summary }
      : {}),
    ...(analyzed.tags && analyzed.tags.length > 0 && endpoint.tags.every((tag) => tag === 'default')
      ? { tags: analyzed.tags }
      : {}),
  };

  if (endpoint.analysis?.source === 'openapi') {
    const addedFromSource = Boolean(
      analyzed.requestSchema || analyzed.responseSchema || (analyzed.parameters?.length ?? 0) > 0,
    );
    if (addedFromSource) {
      next.analysis = {
        ...endpoint.analysis,
        notes: [...(endpoint.analysis.notes ?? []), '部分字段由源码分析补充'],
      };
    }
    return next;
  }

  const hasAnySchema = Boolean(
    analyzed.requestSchema ||
      analyzed.responseSchema ||
      (analyzed.parameters?.length ?? 0) > 0 ||
      analyzed.summary ||
      analyzed.operationId,
  );
  const analysis: EndpointAnalysis =
    analyzed.analysis && hasAnySchema
      ? {
          ...analyzed.analysis,
          source: analyzed.analysis.source ?? 'ast',
          confidence: analyzed.analysis.confidence ?? 'inferred',
          analyzer: analyzed.analysis.analyzer ?? 'source-analyzer',
        }
      : (endpoint.analysis ?? {
          source: 'none',
          confidence: 'unknown',
          analyzer: 'route-scan',
        });
  next.analysis = analysis;
  return next;
}

/**
 * Analyze a repository snapshot:
 * 1. Prefer OpenAPI/Swagger specs found in the repo (declared schemas).
 * 2. Run per-language AST/DTO analyzers to enrich route parameters and models.
 * 3. Keep baseline route scanner result for routes not covered by either.
 */
export function analyzeRepository(files: RepoFile[]): RepositoryAnalysis {
  const sourceFiles = files.filter((file) => !isOpenApiSpecFile(file));
  const openapi = extractOpenApi(files);
  const sourceRoutes = parseRoutesFromFiles(sourceFiles);

  const analyzerResults = new Map<string, AnalyzedEndpoint[]>();
  const activeAnalyzers: string[] = [];
  for (const analyzer of ANALYZERS) {
    let results: AnalyzedEndpoint[] = [];
    try {
      results = analyzer.analyze(sourceFiles);
    } catch {
      results = [];
    }
    if (results.length > 0) activeAnalyzers.push(analyzer.name);
    for (const route of results) {
      if (!route?.method || !route?.path) continue;
      const key = endpointKey(route.method, route.path);
      const list = analyzerResults.get(key) ?? [];
      list.push(route);
      analyzerResults.set(key, list);
    }
  }

  const merged = new Map<string, NormalizedEndpoint>();
  for (const endpoint of openapi.endpoints) {
    merged.set(endpointKey(endpoint.method, endpoint.path), endpoint);
  }
  for (const endpoint of sourceRoutes) {
    const key = endpointKey(endpoint.method, endpoint.path);
    if (!merged.has(key)) merged.set(key, endpoint);
  }

  for (const [key, endpoint] of merged) {
    const candidates = analyzerResults.get(key);
    if (!candidates || candidates.length === 0) {
      if (!endpoint.analysis) {
        endpoint.analysis = { source: 'none', confidence: 'unknown', analyzer: 'route-scan' };
      }
      continue;
    }
    candidates.sort((a, b) => schemaScore(b) - schemaScore(a));
    const best = candidates[0];
    if (!best) continue;
    merged.set(key, applyAnalyzed(endpoint, best));
  }

  const endpoints = [...merged.values()];
  const stats = {
    total: endpoints.length,
    withParameters: endpoints.filter((endpoint) => endpoint.parameters.length > 0).length,
    withRequestSchema: endpoints.filter((endpoint) => Boolean(endpoint.requestSchema)).length,
    withResponseSchema: endpoints.filter((endpoint) => Boolean(endpoint.responseSchema)).length,
  };

  return {
    endpoints,
    schemas: openapi.schemas,
    openapiSpecFiles: openapi.specFiles,
    analyzers: activeAnalyzers,
    stats,
  };
}

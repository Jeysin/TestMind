import {
  type EndpointAnalysis,
  type EndpointGap,
  type NormalizedEndpoint,
  type NormalizedParameter,
  parseOpenApiDocument,
  type RequestBodyKind,
  type ResponseBodyKind,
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
    requestNone: number;
    requestUnknown: number;
    responseNone: number;
    responseUnknown: number;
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
  const analyzedRequestKind = analyzed.requestBodyKind ?? analyzed.analysis?.requestBodyKind;
  const analyzedResponseKind = analyzed.responseBodyKind ?? analyzed.analysis?.responseBodyKind;
  const analyzedGaps = analyzed.gaps ?? analyzed.analysis?.gaps;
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

  const analysis: EndpointAnalysis = analyzed.analysis
    ? {
        ...analyzed.analysis,
        source: analyzed.analysis.source ?? 'ast',
        confidence: analyzed.analysis.confidence ?? 'inferred',
        analyzer: analyzed.analysis.analyzer ?? 'source-analyzer',
        ...(analyzedRequestKind ? { requestBodyKind: analyzedRequestKind } : {}),
        ...(analyzedResponseKind ? { responseBodyKind: analyzedResponseKind } : {}),
        ...(analyzedGaps && analyzedGaps.length > 0 ? { gaps: analyzedGaps } : {}),
      }
    : (endpoint.analysis ?? {
        source: 'none',
        confidence: 'unknown',
        analyzer: 'route-scan',
      });
  next.analysis = analysis;
  return next;
}

function deriveRequestKindFromContentType(contentType?: string): RequestBodyKind {
  if (!contentType) return 'json';
  const lower = contentType.toLowerCase();
  if (lower.includes('multipart/form-data')) return 'multipart';
  if (lower.includes('application/x-www-form-urlencoded')) return 'form';
  return 'json';
}

function dedupeGaps(gaps: EndpointGap[]): EndpointGap[] {
  const seen = new Set<string>();
  const result: EndpointGap[] = [];
  for (const gap of gaps) {
    if (!gap || typeof gap.code !== 'string' || typeof gap.message !== 'string') continue;
    const key = `${gap.target}:${gap.code}:${gap.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(gap);
  }
  return result;
}

/**
 * Normalize request/response semantic state and gap reasons for every endpoint,
 * including ones produced only by OpenAPI parsing, other language analyzers or
 * the baseline route scanner.
 */
export function finalizeEndpointSemantics<
  T extends {
    method: string;
    requestSchema?: unknown;
    responseSchema?: unknown;
    requestContentType?: string;
    successCode: number;
    source?: string;
    analysis?: EndpointAnalysis;
  },
>(endpoint: T): T & { analysis: EndpointAnalysis } {
  const existing = endpoint.analysis ?? {
    source: endpoint.source === 'openapi' ? 'openapi' : 'none',
    confidence: 'unknown',
    analyzer: endpoint.source === 'openapi' ? 'openapi' : 'route-scan',
  };
  const declaredSource = existing.source === 'openapi' || existing.source === 'manual';
  const contentType = endpoint.requestContentType;
  let gaps = [...(existing.gaps ?? [])];

  let requestKind: RequestBodyKind;
  if (endpoint.requestSchema) {
    requestKind =
      existing.requestBodyKind &&
      existing.requestBodyKind !== 'unknown' &&
      existing.requestBodyKind !== 'none'
        ? existing.requestBodyKind
        : deriveRequestKindFromContentType(contentType);
  } else if (existing.requestBodyKind) {
    requestKind = existing.requestBodyKind;
  } else if (contentType?.toLowerCase().includes('multipart/form-data')) {
    requestKind = 'unknown';
  } else if (contentType?.toLowerCase().includes('application/x-www-form-urlencoded')) {
    requestKind = 'unknown';
  } else if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(endpoint.method)) {
    requestKind = 'none';
  } else if (declaredSource) {
    requestKind = 'none';
  } else {
    requestKind = 'unknown';
  }

  if (requestKind !== 'unknown') {
    const stale = new Set([
      'request-body-unresolved',
      'dynamic-request-body',
      'raw-generic',
      'external-type',
    ]);
    gaps = gaps.filter((gap) => !(gap.target === 'request' && stale.has(gap.code)));
  } else if (!gaps.some((gap) => gap.target === 'request')) {
    gaps.push({
      target: 'request',
      code: 'request-body-unresolved',
      message: '检测到请求体但未能解析其数据结构（可能为动态类型、外部类型或缺少声明）',
    });
  }

  let responseKind: ResponseBodyKind;
  if (endpoint.responseSchema) {
    responseKind =
      existing.responseBodyKind && existing.responseBodyKind !== 'unknown'
        ? existing.responseBodyKind === 'none'
          ? 'json'
          : existing.responseBodyKind
        : 'json';
  } else if (existing.responseBodyKind) {
    responseKind = existing.responseBodyKind;
  } else if (endpoint.successCode === 204) {
    responseKind = 'none';
  } else if (declaredSource) {
    responseKind = 'none';
  } else {
    responseKind = 'unknown';
  }

  if (responseKind !== 'unknown') {
    const stale = new Set(['response-unresolved', 'raw-generic', 'dynamic-type', 'external-type']);
    gaps = gaps.filter((gap) => !(gap.target === 'response' && stale.has(gap.code)));
  } else if (!gaps.some((gap) => gap.target === 'response')) {
    gaps.push({
      target: 'response',
      code: 'response-unresolved',
      message: '未能解析响应数据结构（可能为 void、动态类型或外部包装类）',
    });
  }

  const finalizedGaps = dedupeGaps(gaps);
  const nextAnalysis: EndpointAnalysis = {
    ...existing,
    requestBodyKind: requestKind,
    responseBodyKind: responseKind,
  };
  if (finalizedGaps.length > 0) nextAnalysis.gaps = finalizedGaps;
  else delete nextAnalysis.gaps;
  return {
    ...endpoint,
    analysis: nextAnalysis,
  } as T & { analysis: EndpointAnalysis };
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

  const endpoints = [...merged.values()].map((endpoint) => finalizeEndpointSemantics(endpoint));
  const stats = {
    total: endpoints.length,
    withParameters: endpoints.filter((endpoint) => endpoint.parameters.length > 0).length,
    withRequestSchema: endpoints.filter((endpoint) => Boolean(endpoint.requestSchema)).length,
    withResponseSchema: endpoints.filter((endpoint) => Boolean(endpoint.responseSchema)).length,
    requestNone: endpoints.filter((endpoint) => endpoint.analysis?.requestBodyKind === 'none')
      .length,
    requestUnknown: endpoints.filter((endpoint) => endpoint.analysis?.requestBodyKind === 'unknown')
      .length,
    responseNone: endpoints.filter((endpoint) => endpoint.analysis?.responseBodyKind === 'none')
      .length,
    responseUnknown: endpoints.filter(
      (endpoint) => endpoint.analysis?.responseBodyKind === 'unknown',
    ).length,
  };

  return {
    endpoints,
    schemas: openapi.schemas,
    openapiSpecFiles: openapi.specFiles,
    analyzers: activeAnalyzers,
    stats,
  };
}

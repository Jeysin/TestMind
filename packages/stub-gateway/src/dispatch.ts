import { buildTemplateResponse, scenarioDelayMs, selectScenario } from './templates';
import type {
  GatewayDouble,
  GatewayRequest,
  GatewayResponse,
  GatewayState,
  InvocationEvent,
  StubOutcome,
} from './types';

const STUB_PATH_PATTERN = /^\/api\/stub\/[^/]+\/([^/]+)(\/.*)?$/;

const SENSITIVE_HEADER = /^(authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i;

function stripPort(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith('[')) return value;
  return value.replace(/:\d+$/, '');
}

function sanitizeHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(headers)) {
    if (count >= 30) break;
    const raw = Array.isArray(value) ? value.join(', ') : value;
    if (typeof raw !== 'string') continue;
    result[key.toLowerCase()] = SENSITIVE_HEADER.test(key) ? '[redacted]' : raw.slice(0, 500);
    count += 1;
  }
  return result;
}

function truncateValue(value: unknown, maxChars: number): unknown {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    return value.length > maxChars ? `${value.slice(0, maxChars)}…[truncated]` : value;
  }
  try {
    const serialized = JSON.stringify(value);
    if (serialized && serialized.length > maxChars) {
      return `${serialized.slice(0, maxChars)}…[truncated]`;
    }
  } catch {
    // ignore
  }
  return value;
}

export function parseRequestTarget(input: {
  url: string;
  host?: string;
  headers?: Record<string, string | string[] | undefined>;
}): {
  host: string;
  path: string;
  query: Record<string, string>;
  url: URL | null;
} {
  let pathname = input.url;
  const query: Record<string, string> = {};
  let host = '';
  let parsed: URL | null = null;
  if (/^https?:\/\//i.test(input.url)) {
    try {
      parsed = new URL(input.url);
      host = parsed.hostname.toLowerCase();
      pathname = parsed.pathname;
      parsed.searchParams.forEach((value, key) => {
        query[key] = value;
      });
    } catch {
      pathname = '/';
    }
  } else {
    const [pathPart, queryPart = ''] = input.url.split('?');
    pathname = pathPart || '/';
    if (queryPart) {
      new URLSearchParams(queryPart).forEach((value, key) => {
        query[key] = value;
      });
    }
    const headerHost = input.headers?.host ?? input.headers?.Host ?? input.host ?? '';
    host = stripPort(Array.isArray(headerHost) ? (headerHost[0] ?? '') : String(headerHost));
  }
  return { host, path: pathname || '/', query, url: parsed };
}

export function findDoubleForRequest(
  doubles: GatewayDouble[],
  target: { host: string; path: string },
): { double: GatewayDouble; matchedBy: 'slug' | 'host'; path: string } | null {
  const stubMatch = STUB_PATH_PATTERN.exec(target.path);
  if (stubMatch?.[1]) {
    const slug = stubMatch[1];
    const double = doubles.find((item) => item.slug === slug);
    if (double) {
      let rest = stubMatch[2] ?? '/';
      if (!rest.startsWith('/')) rest = `/${rest}`;
      return { double, matchedBy: 'slug', path: rest };
    }
  }
  if (target.host) {
    const host = stripPort(target.host);
    const double = doubles.find((item) => item.hosts.some((h) => h.toLowerCase() === host));
    if (double) return { double, matchedBy: 'host', path: target.path };
  }
  return null;
}

export interface DispatchInput {
  doubles: GatewayDouble[];
  state?: GatewayState;
  method: string;
  /** Absolute or relative request URL. */
  url: string;
  host?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  rawBody?: string;
  fetchImpl?: typeof fetch;
  recordTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface DispatchResult {
  matched: boolean;
  matchedBy: 'slug' | 'host' | null;
  double?: GatewayDouble;
  outcome?: StubOutcome;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function sleepInterruptible(ms: number, sleep: (ms: number) => Promise<void>): Promise<void> {
  if (ms <= 0) return;
  await sleep(Math.min(ms, 65000));
}

export async function dispatchRequest(input: DispatchInput): Promise<DispatchResult> {
  const method = input.method.toUpperCase();
  const target = parseRequestTarget({
    url: input.url,
    ...(input.host ? { host: input.host } : {}),
    ...(input.headers ? { headers: input.headers } : {}),
  });
  const found = findDoubleForRequest(input.doubles, target);
  if (!found) {
    return { matched: false, matchedBy: null };
  }
  const { double, matchedBy } = found;
  const state: GatewayState = input.state ?? { counters: new Map() };
  const sleep = input.sleep ?? defaultSleep;
  const now = input.now ?? Date.now;
  const startedAt = now();

  const request: GatewayRequest = {
    method,
    path: found.path,
    query: target.query,
    headers: input.headers ?? {},
    body: input.body,
    ...(input.rawBody !== undefined ? { rawBody: input.rawBody } : {}),
    host: double.hosts[0] ?? target.host,
  };

  const baseEvent: InvocationEvent = {
    kind: 'stub',
    doubleSlug: double.slug,
    host: target.host || double.hosts[0] || '',
    method,
    path: found.path,
    query: target.query,
    requestHeaders: sanitizeHeaders(request.headers),
    ...(input.body !== undefined ? { requestBody: truncateValue(input.body, 4000) } : {}),
    template: double.template,
    durationMs: 0,
    timestamp: new Date().toISOString(),
  };

  const recordMode = Boolean(double.config.record && double.config.upstream);
  const selection = selectScenario(double, request, state, { skipImplicitFallback: recordMode });

  if (recordMode && !selection.explicit && double.config.upstream) {
    const upstreamOutcome = await forwardToUpstream(double, request, input);
    const durationMs = now() - startedAt;
    return {
      matched: true,
      matchedBy,
      double,
      outcome: {
        response: upstreamOutcome.response,
        event: {
          ...baseEvent,
          kind: 'recorded',
          matchedScenario: 'recorded',
          statusCode: upstreamOutcome.response.status,
          responseHeaders: upstreamOutcome.responseHeaders,
          responseBody: truncateValue(upstreamOutcome.response.body, 8000),
          result: upstreamOutcome.result,
          durationMs,
        },
      },
    };
  }

  const scenario = selection.scenario;
  const delayMs = scenarioDelayMs(scenario);
  if (delayMs > 0) {
    await sleepInterruptible(delayMs, sleep);
  }
  const built = buildTemplateResponse(double, request, scenario);
  const durationMs = now() - startedAt;
  const responseHeaders = { ...built.response.headers };
  return {
    matched: true,
    matchedBy,
    double,
    outcome: {
      response: built.response,
      event: {
        ...baseEvent,
        kind: 'stub',
        ...(scenario ? { matchedScenario: scenario.id } : {}),
        matchedFault: built.matchedFault,
        statusCode: built.response.status,
        responseHeaders,
        responseBody: truncateValue(built.response.body, 8000),
        result: built.result,
        durationMs,
      },
    },
  };
}

async function forwardToUpstream(
  double: GatewayDouble,
  request: GatewayRequest,
  input: DispatchInput,
): Promise<{
  response: GatewayResponse;
  responseHeaders: Record<string, string>;
  result: Record<string, unknown>;
}> {
  const upstream = (double.config.upstream ?? '').replace(/\/$/, '');
  const search = new URLSearchParams(request.query).toString();
  const url = `${upstream}${request.path.startsWith('/') ? request.path : `/${request.path}`}${search ? `?${search}` : ''}`;
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    const lower = key.toLowerCase();
    if (
      ['host', 'content-length', 'connection', 'accept-encoding', 'proxy-connection'].includes(
        lower,
      )
    ) {
      continue;
    }
    const raw = Array.isArray(value) ? value.join(', ') : value;
    if (typeof raw === 'string') headers[key] = raw;
  }
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  let payload: string | undefined;
  if (hasBody) {
    if (typeof input.rawBody === 'string' && input.rawBody.length > 0) payload = input.rawBody;
    else if (input.body !== undefined) payload = JSON.stringify(input.body);
    if (payload && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'application/json';
    }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.recordTimeoutMs ?? 15000);
  try {
    const res = await fetchImpl(url, {
      method: request.method,
      headers,
      body: payload,
      signal: controller.signal,
      redirect: 'manual',
    });
    const text = await res.text();
    let body: unknown = text;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      if (['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(key)) {
        return;
      }
      responseHeaders[key] = value;
    });
    const response: GatewayResponse = { status: res.status, headers: responseHeaders, body };
    return {
      response,
      responseHeaders,
      result: { upstream: url, upstreamStatus: res.status },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      response: {
        status: 502,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: { error: 'upstream_unreachable', message },
      },
      responseHeaders: {},
      result: { upstream: url, upstreamError: message },
    };
  } finally {
    clearTimeout(timer);
  }
}

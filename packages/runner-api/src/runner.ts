import { fetch } from 'undici';
import { evaluateAssertions } from './assertions';
import { runSandboxScript } from './scripts';
import { assertUrlAllowed } from './ssrf';
import type { ExecuteCaseInput, ExecutionResult, ResponseSnapshot } from './types';
import {
  buildVariables,
  extractFromResponse,
  redactValue,
  renderTemplate,
  UnresolvedVariableError,
} from './variables';

function joinUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = baseUrl.replace(/\/$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
}

function truncateBody(body: unknown, maxBytes: number): { body: unknown; truncated: boolean } {
  const serialized = typeof body === 'string' ? body : JSON.stringify(body ?? null);
  if (serialized && Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    return {
      body: `${serialized.slice(0, maxBytes)}…[truncated]`,
      truncated: true,
    };
  }
  return { body, truncated: false };
}

async function fetchWithRetry(
  url: string,
  init: Parameters<typeof fetch>[1],
  timeoutMs: number,
  retries: number,
): Promise<Awaited<ReturnType<typeof fetch>>> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      lastError = error;
      if (attempt >= retries) break;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError instanceof Error && lastError.name === 'AbortError') {
    throw new Error(`Request timed out after ${timeoutMs}ms`);
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function executeApiCase(input: ExecuteCaseInput): Promise<ExecutionResult> {
  const startedAt = Date.now();
  const testCase = input.case;
  const secrets = input.secrets ?? {};
  const variables = buildVariables(
    testCase.variables,
    input.environment.variables,
    input.extraVariables,
    input.datasetRow,
    input.explicitVariables,
    input.builtins,
  );
  const secretValues = Object.values(secrets);
  const requestState: Record<string, unknown> = {
    method: testCase.method.toUpperCase(),
    path: testCase.path,
    headers: { ...(testCase.request?.headers ?? {}) },
    query: { ...(testCase.request?.query ?? {}) },
    body: testCase.request?.body,
  };

  try {
    // Pre-script (restricted sandbox)
    if (testCase.scripts?.pre) {
      const scriptResult = runSandboxScript(testCase.scripts.pre, {
        variables,
        request: requestState,
      });
      if (scriptResult.error) {
        throw new Error(`pre-script failed: ${scriptResult.error}`);
      }
      Object.assign(variables, scriptResult.changedVariables);
    }

    const method = String(requestState.method ?? testCase.method).toUpperCase();
    let path = String(requestState.path ?? testCase.path);
    for (const [key, rawValue] of Object.entries(testCase.request?.pathParams ?? {})) {
      const value = renderTemplate(String(rawValue), variables, secrets);
      path = path.replace(`{${key}}`, encodeURIComponent(String(value)));
    }
    path = String(renderTemplate(path, variables, secrets));

    const url = new URL(joinUrl(input.environment.baseUrl, path));
    for (const [key, rawValue] of Object.entries(
      (requestState.query as Record<string, string> | undefined) ?? {},
    )) {
      const value = renderTemplate(String(rawValue), variables, secrets);
      url.searchParams.set(key, String(value));
    }
    await assertUrlAllowed(url.toString(), {
      allowPrivateNetwork: input.allowPrivateNetwork,
    });

    const headers: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(
      (requestState.headers as Record<string, string> | undefined) ?? {},
    )) {
      headers[key] = String(renderTemplate(String(rawValue), variables, secrets));
    }
    const hasAuthHeader = Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
    if (testCase.request?.auth !== false && !hasAuthHeader) {
      const token =
        variables.authToken ?? variables.token ?? secrets.AUTH_TOKEN ?? secrets.authToken;
      if (token) headers.authorization = `Bearer ${token}`;
    }

    let body = requestState.body;
    if (['GET', 'HEAD'].includes(method)) {
      body = undefined;
    }
    if (body !== undefined) {
      body = renderTemplate(body, variables, secrets);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
        headers['content-type'] = 'application/json';
      }
    }

    const requestSnapshot = redactValue(
      {
        method,
        url: url.toString(),
        headers,
        body,
      },
      secretValues,
    ) as Record<string, unknown>;

    const response = await fetchWithRetry(
      url.toString(),
      {
        method,
        headers,
        body:
          body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      input.timeoutMs ?? 15_000,
      input.retries ?? 0,
    );
    const durationMs = Date.now() - startedAt;
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    const rawText = await response.text();
    let responseBody: unknown = rawText;
    const contentType = responseHeaders['content-type'] ?? '';
    if (
      contentType.includes('json') ||
      rawText.trim().startsWith('{') ||
      rawText.trim().startsWith('[')
    ) {
      try {
        responseBody = rawText ? JSON.parse(rawText) : undefined;
      } catch {
        responseBody = rawText;
      }
    }
    const truncated = truncateBody(responseBody, input.maxResponseBytes ?? 64 * 1024);
    const redactedResponse = redactValue(
      { status: response.status, headers: responseHeaders, body: truncated.body },
      secretValues,
    ) as Record<string, unknown>;
    const responseSnapshot: ResponseSnapshot = {
      status: response.status,
      headers: (redactedResponse.headers as Record<string, string>) ?? {},
      body: redactedResponse.body,
      truncated: truncated.truncated,
    };

    // Post-script (restricted sandbox)
    let scriptChangedVariables: Record<string, string> = {};
    if (testCase.scripts?.post) {
      const scriptResult = runSandboxScript(testCase.scripts.post, {
        variables,
        response: {
          status: response.status,
          headers: responseHeaders,
          body: responseBody,
        },
        status: response.status,
        durationMs,
      });
      if (scriptResult.error) {
        throw new Error(`post-script failed: ${scriptResult.error}`);
      }
      scriptChangedVariables = scriptResult.changedVariables;
    }

    const assertions = evaluateAssertions(testCase.assertions ?? [], {
      status: response.status,
      headers: responseHeaders,
      body: responseBody,
      durationMs,
    });
    const extracted = extractFromResponse(
      testCase.extractions,
      responseBody,
      responseHeaders,
      response.status,
    );
    const passed = assertions.every((item) => item.passed);

    return {
      status: passed ? 'passed' : 'failed',
      durationMs,
      request: requestSnapshot,
      response: responseSnapshot,
      assertions,
      extractedVariables: { ...extracted, ...scriptChangedVariables },
    };
  } catch (error) {
    const base = {
      durationMs: Date.now() - startedAt,
      request: redactValue(
        {
          method: testCase.method,
          path: testCase.path,
          headers: testCase.request?.headers ?? {},
          body: testCase.request?.body,
        },
        secretValues,
      ) as Record<string, unknown>,
      response: null,
      assertions: [],
      error: error instanceof Error ? error.message : String(error),
      extractedVariables: {},
    };
    if (error instanceof UnresolvedVariableError) {
      return {
        ...base,
        status: 'blocked',
        blockedReason: {
          code: 'unresolved_variable',
          variable: error.variable,
          message: error.message,
        },
      };
    }
    return {
      ...base,
      status: 'error',
    };
  }
}

export function snapshotForArtifact(result: ExecutionResult) {
  return {
    request: result.request,
    response: result.response,
    assertions: result.assertions,
    error: result.error ?? null,
    blockedReason: result.blockedReason ?? null,
    durationMs: result.durationMs,
  };
}

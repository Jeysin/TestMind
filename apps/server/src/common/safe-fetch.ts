import { assertUrlAllowed } from '@testmind/runner-api';

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowPrivateNetwork?: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readLimitedText(response: FetchResponse, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`Response too large (max ${Math.floor(maxBytes / 1024)}KB)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/**
 * 安全拉取文本资源（OpenAPI URL 等）：
 * - 仅允许 http/https，默认阻止内网/回环/云元数据地址（SSRF 防护）；
 * - 手动跟随重定向并逐跳校验目标地址；
 * - 限制超时与响应体积。
 */
export async function fetchTextSafely(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<{ text: string; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 3;
  const deadline = Date.now() + timeoutMs;
  let currentUrl = rawUrl;

  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    const url = await assertUrlAllowed(currentUrl, {
      ...(options.allowPrivateNetwork !== undefined
        ? { allowPrivateNetwork: options.allowPrivateNetwork }
        : {}),
    });
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error('Request timed out');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: 'application/json, application/yaml, text/yaml, text/plain, */*' },
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new Error('Redirect response missing Location header');
        }
        if (redirects === maxRedirects) {
          throw new Error('Too many redirects');
        }
        currentUrl = new URL(location, url).toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`HTTP ${response.status}`);
      }
      const contentLength = Number(response.headers.get('content-length') ?? 0);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Response too large (max ${Math.floor(maxBytes / 1024)}KB)`);
      }
      const text = await readLimitedText(response, maxBytes);
      return { text, finalUrl: url.toString() };
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        throw new Error('Request timed out');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects');
}

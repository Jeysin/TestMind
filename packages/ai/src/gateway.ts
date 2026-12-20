import { createHash } from 'node:crypto';
import { createProvider, type ModelConfigLikeInput } from './providers';
import type { AiCallRecord, AiProvider, ChatRequest, ChatResponse } from './types';

export interface AiGatewayOptions {
  provider: AiProvider;
  maxRetries?: number;
  timeoutMs?: number;
  cacheEnabled?: boolean;
  onCall?: (record: AiCallRecord) => void | Promise<void>;
}

function isRetryable(error: unknown): boolean {
  const status = (error as { status?: number })?.status;
  if (!status) return true;
  return status === 429 || status >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AiGateway {
  private readonly cache = new Map<string, ChatResponse>();

  constructor(private readonly options: AiGatewayOptions) {}

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const cacheKey = createHash('sha256')
      .update(
        JSON.stringify({
          model: request.model,
          messages: request.messages,
          temperature: request.temperature,
          responseFormat: request.responseFormat,
        }),
      )
      .digest('hex');

    if (this.options.cacheEnabled !== false && this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey) as ChatResponse;
      await this.options.onCall?.({
        provider: this.options.provider.kind,
        model: cached.model,
        purpose: request.purpose ?? 'unknown',
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        durationMs: 0,
        status: 'success',
        cacheHit: true,
      });
      return cached;
    }

    const maxRetries = this.options.maxRetries ?? 2;
    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const response = await this.options.provider.complete(request, {
          timeoutMs: this.options.timeoutMs ?? 60_000,
        });
        if (this.options.cacheEnabled !== false) {
          this.cache.set(cacheKey, response);
        }
        await this.options.onCall?.({
          provider: this.options.provider.kind,
          model: response.model,
          purpose: request.purpose ?? 'unknown',
          promptTokens: response.usage?.promptTokens ?? 0,
          completionTokens: response.usage?.completionTokens ?? 0,
          totalTokens: response.usage?.totalTokens ?? 0,
          durationMs: Date.now() - startedAt,
          status: 'success',
        });
        return response;
      } catch (error) {
        lastError = error;
        if (attempt === maxRetries || !isRetryable(error)) {
          break;
        }
        await sleep(250 * 2 ** attempt);
      }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError);
    await this.options.onCall?.({
      provider: this.options.provider.kind,
      model: request.model ?? 'unknown',
      purpose: request.purpose ?? 'unknown',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      durationMs: Date.now() - startedAt,
      status: 'error',
      error: message,
    });
    throw lastError instanceof Error ? lastError : new Error(message);
  }

  async completeJson<T>(
    request: ChatRequest,
    options?: { parseRetries?: number },
  ): Promise<{ data: T; raw: string; model: string }> {
    const parseRetries = options?.parseRetries ?? 2;
    let lastError: unknown;
    for (let attempt = 0; attempt <= parseRetries; attempt += 1) {
      const response = await this.complete({ ...request, responseFormat: 'json' });
      try {
        const data = extractJson<T>(response.content);
        return { data, raw: response.content, model: response.model };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(
      `Failed to parse JSON from AI response: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }
}

export function extractJson<T>(text: string): T {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.search(/[[{]/);
    if (start >= 0) {
      const openChar = candidate[start];
      const closeChar = openChar === '{' ? '}' : ']';
      const end = candidate.lastIndexOf(closeChar);
      if (end > start) {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      }
    }
    throw new Error('AI response is not valid JSON');
  }
}

export function createGateway(
  config: ModelConfigLikeInput & {
    maxRetries?: number;
    timeoutMs?: number;
    cacheEnabled?: boolean;
    onCall?: (record: AiCallRecord) => void | Promise<void>;
  },
): AiGateway {
  return new AiGateway({
    provider: createProvider(config),
    maxRetries: config.maxRetries,
    timeoutMs: config.timeoutMs,
    cacheEnabled: config.cacheEnabled,
    onCall: config.onCall,
  });
}

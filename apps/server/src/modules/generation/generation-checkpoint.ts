import { createHash } from 'node:crypto';
import type { ChatRequest } from '@testmind/ai';
import { AppError } from '../../common/errors';

/** 初次执行 + 最多 3 次自动恢复/重试。 */
export const MAX_GENERATION_ATTEMPTS = 4;
export const AUTO_RETRY_DELAYS_MS = [3000, 8000, 15000];

export interface CachedAiResponse {
  data: unknown;
  model: string;
}

export interface GenerationCheckpoint {
  version: 1;
  aiResponses: Record<string, CachedAiResponse>;
}

export interface JsonAiGatewayLike {
  completeJson<T>(
    request: ChatRequest,
    options?: { parseRetries?: number },
  ): Promise<{ data: T; raw: string; model: string }>;
}

export function normalizeGenerationCheckpoint(raw: unknown): GenerationCheckpoint {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const responses = record.aiResponses;
    if (
      record.version === 1 &&
      responses &&
      typeof responses === 'object' &&
      !Array.isArray(responses)
    ) {
      return {
        version: 1,
        aiResponses: responses as Record<string, CachedAiResponse>,
      };
    }
  }
  return { version: 1, aiResponses: {} };
}

export function hasResumableCheckpoint(raw: unknown): boolean {
  const checkpoint = normalizeGenerationCheckpoint(raw);
  return Object.keys(checkpoint.aiResponses).length > 0;
}

export function aiRequestCacheKey(
  request: Pick<ChatRequest, 'messages' | 'temperature' | 'purpose' | 'model'>,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        model: request.model ?? '',
        purpose: request.purpose ?? '',
        temperature: request.temperature ?? null,
        messages: request.messages,
      }),
    )
    .digest('hex');
}

/**
 * Wraps a task gateway so every successfully parsed AI response is persisted in the task's
 * checkpoint. When a task is retried or resumed after a restart/failure, requests with the same
 * messages are served from the checkpoint instead of being billed to the model provider again.
 */
export function wrapGatewayWithAiCache<T extends JsonAiGatewayLike>(
  gateway: T,
  checkpoint: GenerationCheckpoint,
  persist: (checkpoint: GenerationCheckpoint) => Promise<void>,
): T {
  const wrapped = Object.create(gateway) as T;
  wrapped.completeJson = async <R>(request: ChatRequest, options?: { parseRetries?: number }) => {
    const key = aiRequestCacheKey(request);
    const cached = checkpoint.aiResponses[key];
    if (cached) {
      return { data: cached.data as R, raw: '', model: cached.model };
    }
    const result = await gateway.completeJson<R>(request, options);
    checkpoint.aiResponses[key] = { data: result.data, model: result.model };
    await persist(checkpoint);
    return result;
  };
  return wrapped;
}

const NON_RETRYABLE_ERROR_PATTERNS = [
  /^AI 未生成有效/,
  /^托管环境配置校验失败/,
  /^未生成有效的/,
  /^当前项目还没有接口/,
  /^测试计划范围内没有/,
  /^所选接口在当前系统模型中不存在/,
  /^当前项目未配置可用/,
  /^No system model found/,
  /^没有可用于/,
  /^没有可分析/,
  /^没有可补全/,
  /^所选用例没有/,
  /^暂无可用于/,
  /^项目不存在/,
  /^Unsupported task type/,
  /^Task has already finished/,
  /^Only failed or cancelled/,
];

/** 输入不满足或 AI 输出校验失败等确定性错误：自动重试无意义，并丢弃缓存以便手工重试重新生成。 */
export function isNonRetryableGenerationError(error: unknown): boolean {
  if (error instanceof AppError && error.status < 500) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return NON_RETRYABLE_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function autoRetryDelayMs(nextAttempt: number): number {
  const index = Math.max(0, Math.min(AUTO_RETRY_DELAYS_MS.length - 1, nextAttempt - 2));
  return AUTO_RETRY_DELAYS_MS[index] ?? 15_000;
}

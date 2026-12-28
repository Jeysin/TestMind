import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../common/errors';
import {
  aiRequestCacheKey,
  autoRetryDelayMs,
  type GenerationCheckpoint,
  hasResumableCheckpoint,
  isNonRetryableGenerationError,
  normalizeGenerationCheckpoint,
  wrapGatewayWithAiCache,
} from './generation-checkpoint';

describe('generation checkpoint helpers', () => {
  it('normalizes invalid checkpoint payloads to an empty cache', () => {
    expect(normalizeGenerationCheckpoint(null)).toEqual({ version: 1, aiResponses: {} });
    expect(normalizeGenerationCheckpoint({ version: 2, aiResponses: {} })).toEqual({
      version: 1,
      aiResponses: {},
    });
    expect(hasResumableCheckpoint({})).toBe(false);
    expect(
      hasResumableCheckpoint({
        version: 1,
        aiResponses: { key: { data: {}, model: 'm' } },
      }),
    ).toBe(true);
  });

  it('builds stable request cache keys that change with request content', () => {
    const base = {
      messages: [{ role: 'user' as const, content: 'hello' }],
      purpose: 'api_cases',
      temperature: 0.2,
    };
    expect(aiRequestCacheKey(base)).toBe(aiRequestCacheKey({ ...base }));
    expect(aiRequestCacheKey(base)).not.toBe(aiRequestCacheKey({ ...base, temperature: 0.3 }));
    expect(aiRequestCacheKey(base)).not.toBe(aiRequestCacheKey({ ...base, purpose: 'test_plan' }));
    expect(aiRequestCacheKey(base)).not.toBe(
      aiRequestCacheKey({ ...base, messages: [{ role: 'user', content: 'other' }] }),
    );
  });

  it('replays cached AI responses without calling the gateway again', async () => {
    let gatewayCalls = 0;
    const gateway = {
      completeJson: async <T>(
        _request: unknown,
      ): Promise<{ data: T; raw: string; model: string }> => {
        gatewayCalls += 1;
        return {
          data: { cases: [{ title: 'case' }] } as unknown as T,
          raw: '{"cases":[{"title":"case"}]}',
          model: 'deepseek',
        };
      },
    };
    const checkpoint: GenerationCheckpoint = { version: 1, aiResponses: {} };
    const persist = vi.fn(async () => undefined);
    const wrapped = wrapGatewayWithAiCache(gateway, checkpoint, persist);
    const request = {
      messages: [{ role: 'user' as const, content: 'generate' }],
      purpose: 'api_cases',
      temperature: 0.2,
    };

    const first = await wrapped.completeJson<{ cases: Array<{ title: string }> }>(request);
    expect(first.data.cases[0]?.title).toBe('case');
    expect(gatewayCalls).toBe(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(Object.keys(checkpoint.aiResponses)).toHaveLength(1);

    const second = await wrapped.completeJson<{ cases: Array<{ title: string }> }>(request);
    expect(second.data).toEqual(first.data);
    expect(second.model).toBe('deepseek');
    expect(gatewayCalls).toBe(1);
    expect(persist).toHaveBeenCalledTimes(1);

    await wrapped.completeJson({ ...request, temperature: 0.5 });
    expect(gatewayCalls).toBe(2);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it('classifies deterministic generation errors as non-retryable', () => {
    expect(
      isNonRetryableGenerationError(new Error('AI 未生成有效的业务流，请补充提示词后重试')),
    ).toBe(true);
    expect(isNonRetryableGenerationError(new Error('fetch failed'))).toBe(false);
    expect(isNonRetryableGenerationError(new AppError('VALIDATION_ERROR', 'bad input', 400))).toBe(
      true,
    );
    expect(
      isNonRetryableGenerationError(new AppError('INTERNAL_ERROR', 'temporary outage', 503)),
    ).toBe(false);
  });

  it('uses increasing backoff delays capped at the last step', () => {
    expect(autoRetryDelayMs(2)).toBe(3000);
    expect(autoRetryDelayMs(3)).toBe(8000);
    expect(autoRetryDelayMs(4)).toBe(15000);
    expect(autoRetryDelayMs(5)).toBe(15000);
  });
});

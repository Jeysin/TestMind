import { describe, expect, it, vi } from 'vitest';
import { AiGateway } from './gateway';
import type { AiProvider } from './types';

function fakeProvider(handler: () => Promise<{ content: string; model: string }>): AiProvider {
  return {
    kind: 'openai-compatible',
    complete: vi.fn(handler),
  } as unknown as AiProvider;
}

describe('AiGateway', () => {
  it('retries transient errors and records token usage', async () => {
    let calls = 0;
    const provider = fakeProvider(async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('rate limited') as Error & { status?: number };
        error.status = 429;
        throw error;
      }
      return {
        content: '{"ok":true}',
        model: 'fake-model',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      };
    });
    const records: unknown[] = [];
    const gateway = new AiGateway({
      provider,
      maxRetries: 2,
      onCall: (record) => {
        records.push(record);
      },
    });
    const result = await gateway.completeJson<{ ok: boolean }>({
      messages: [{ role: 'user', content: 'hello' }],
      purpose: 'test',
    });
    expect(result.data).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'success', totalTokens: 15 });
  });

  it('caches identical requests', async () => {
    const provider = fakeProvider(async () => ({ content: 'cached', model: 'fake-model' }));
    const gateway = new AiGateway({ provider, maxRetries: 0 });
    const request = { messages: [{ role: 'user' as const, content: 'same' }] };
    await gateway.complete(request);
    await gateway.complete(request);
    expect((provider.complete as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('throws after exhausting retries', async () => {
    const provider = fakeProvider(async () => {
      const error = new Error('server error') as Error & { status?: number };
      error.status = 500;
      throw error;
    });
    const gateway = new AiGateway({ provider, maxRetries: 1 });
    await expect(gateway.complete({ messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(
      'server error',
    );
  });
});

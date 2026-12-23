import type { AiProvider, AiProviderConfig, ChatRequest, ChatResponse } from './types';

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 60_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function formatProviderError(status: number, raw: string): string {
  const detail = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  const base = `AI provider error ${status}${detail ? `: ${detail}` : ''}`;
  if (status === 404) {
    return `${base}（请检查模型 Base URL 是否包含正确路径，例如 /v1，以及模型名称是否正确）`;
  }
  if (status === 401 || status === 403) {
    return `${base}（请检查模型 API Key 是否有效）`;
  }
  if (status === 429) {
    return `${base}（请求频率或额度受限，请稍后重试）`;
  }
  return base;
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly kind = 'openai-compatible' as const;

  constructor(private readonly config: Omit<AiProviderConfig, 'provider'>) {}

  async complete(request: ChatRequest, options?: { timeoutMs?: number }): Promise<ChatResponse> {
    const baseUrl = this.config.baseUrl.replace(/\/$/, '');
    const response = await fetchWithTimeout(
      `${baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model ?? this.config.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.2,
          ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
          ...(request.responseFormat === 'json'
            ? { response_format: { type: 'json_object' } }
            : {}),
        }),
      },
      options?.timeoutMs,
    );

    if (!response.ok) {
      const error = new Error(formatProviderError(response.status, await response.text()));
      (error as Error & { status?: number }).status = response.status;
      throw error;
    }

    const payload = (await response.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const content = payload.choices?.[0]?.message?.content ?? '';
    const promptTokens = payload.usage?.prompt_tokens ?? 0;
    const completionTokens = payload.usage?.completion_tokens ?? 0;
    return {
      content,
      model: payload.model ?? request.model ?? this.config.model,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: payload.usage?.total_tokens ?? promptTokens + completionTokens,
      },
    };
  }
}

export class AnthropicProvider implements AiProvider {
  readonly kind = 'anthropic' as const;

  constructor(private readonly config: Omit<AiProviderConfig, 'provider'>) {}

  async complete(request: ChatRequest, options?: { timeoutMs?: number }): Promise<ChatResponse> {
    const baseUrl = (this.config.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
    const system = request.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const messages = request.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({ role: message.role, content: message.content }));

    const response = await fetchWithTimeout(
      `${baseUrl}/v1/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.config.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: request.model ?? this.config.model,
          max_tokens: request.maxTokens ?? 4096,
          temperature: request.temperature ?? 0.2,
          ...(system ? { system } : {}),
          messages,
        }),
      },
      options?.timeoutMs,
    );

    if (!response.ok) {
      const error = new Error(formatProviderError(response.status, await response.text()));
      (error as Error & { status?: number }).status = response.status;
      throw error;
    }

    const payload = (await response.json()) as {
      model?: string;
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const content = (payload.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('');
    const promptTokens = payload.usage?.input_tokens ?? 0;
    const completionTokens = payload.usage?.output_tokens ?? 0;
    return {
      content,
      model: payload.model ?? request.model ?? this.config.model,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
    };
  }
}

export function createProvider(config: ModelConfigLikeInput): AiProvider {
  if (config.provider === 'anthropic') {
    return new AnthropicProvider({
      baseUrl: config.baseUrl || 'https://api.anthropic.com',
      apiKey: config.apiKey,
      model: config.model,
    });
  }
  return new OpenAiCompatibleProvider({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
  });
}

export interface ModelConfigLikeInput {
  provider: 'openai-compatible' | 'anthropic' | 'deepseek' | 'qwen';
  baseUrl: string;
  apiKey: string;
  model: string;
}

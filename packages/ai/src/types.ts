import type { ManagedBlueprint } from '@testmind/core';

export type AiProviderKind = 'openai-compatible' | 'anthropic';

export interface AiProviderConfig {
  provider: AiProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'text' | 'json';
  purpose?: string;
}

export interface ChatResponse {
  content: string;
  model: string;
  usage?: TokenUsage;
}

export interface AiProvider {
  readonly kind: AiProviderKind;
  complete(request: ChatRequest, options?: { timeoutMs?: number }): Promise<ChatResponse>;
}

export interface AiCallRecord {
  provider: AiProviderKind;
  model: string;
  purpose: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  status: 'success' | 'error';
  error?: string;
  cacheHit?: boolean;
}

export interface ModelConfigLike {
  provider: 'openai-compatible' | 'anthropic' | 'deepseek' | 'qwen';
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface SystemModelLike {
  title: string;
  version: string;
  description?: string;
  summary: string;
  riskProfile: { high: number; medium: number; low: number };
  schemas: Record<string, unknown>;
  endpoints: Array<{
    method: string;
    path: string;
    operationId?: string | null;
    summary?: string | null;
    tags: string[];
    parameters: unknown;
    requestSchema?: unknown;
    responseSchema?: unknown;
    successCode: number;
    requiresAuth: boolean;
    riskLevel: string;
  }>;
  flows: Array<{
    name: string;
    description: string;
    endpointRefs: string[];
    riskLevel: string;
  }>;
}

export interface TestPlanDraft {
  name: string;
  scope: {
    endpoints: string[];
    excluded: string[];
  };
  riskLevel: 'high' | 'medium' | 'low';
  strategy: {
    approach: string;
    scenarios: string[];
    notes?: string[];
  };
  passCriteria: {
    minPassRate: number;
    minCoverage: number;
    maxHighRiskFailures: number;
  };
  summary?: string;
}

export interface ApiCasesGenerationResult {
  cases: Array<Record<string, unknown>>;
  summary?: string;
}

export interface ManagedEnvironmentDraft {
  name?: string;
  isolation?: string;
  blueprint?: ManagedBlueprint;
  doubleIds?: string[];
  variables?: Record<string, unknown>;
  dataPolicy?: Record<string, unknown>;
  summary?: string;
}

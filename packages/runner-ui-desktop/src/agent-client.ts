import type { UiLocator, UiStepAction } from '@testmind/runner-ui-web';
import type {
  AgentActionResponse,
  AgentAssertResponse,
  AgentResolveResult,
  AgentSessionInfo,
  AgentSnapshotResponse,
  DesktopWindowInfo,
} from './types';

export class WindowsAgentError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'WindowsAgentError';
  }
}

export interface WindowsAgentClientOptions {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
}

export interface StartAgentSessionInput {
  appPath: string;
  args?: string[];
  workingDirectory?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface AgentActionInput {
  locator: UiLocator;
  action: UiStepAction;
  value?: string;
  timeoutMs?: number;
}

export interface AgentAssertInput {
  locator: UiLocator;
  action: UiStepAction;
  expected?: string;
  match?: 'exact' | 'contains';
  timeoutMs?: number;
}

/**
 * HTTP client for the TestMind Windows UI Agent (FlaUI/UIA3 based, or the protocol-compatible simulator).
 * The runner only depends on this local HTTP protocol, so the agent implementation can be replaced.
 */
export class WindowsAgentClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;

  constructor(options: WindowsAgentClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.token ? { 'x-agent-token': this.token } : {}),
      ...extra,
    };
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = this.timeoutMs,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: this.headers({
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...((init.headers as Record<string, string> | undefined) ?? {}),
        }),
        signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WindowsAgentError(`Windows Agent 不可达（${this.baseUrl}）：${message}`);
    }
    const text = await response.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }
    if (!response.ok) {
      const message =
        data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `Windows Agent 请求失败（${response.status}）`;
      throw new WindowsAgentError(message, response.status);
    }
    return data as T;
  }

  async health(timeoutMs = 5000): Promise<{ status: string; engine?: string; version?: string }> {
    return this.requestJson('/health', { method: 'GET' }, timeoutMs);
  }

  async startSession(input: StartAgentSessionInput): Promise<AgentSessionInfo> {
    return this.requestJson<AgentSessionInfo>(
      '/sessions',
      { method: 'POST', body: JSON.stringify(input) },
      input.timeoutMs ?? 30_000,
    );
  }

  async snapshot(sessionId: string, timeoutMs = this.timeoutMs): Promise<AgentSnapshotResponse> {
    return this.requestJson<AgentSnapshotResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/snapshot`,
      { method: 'GET' },
      timeoutMs,
    );
  }

  async resolve(
    sessionId: string,
    locator: UiLocator,
    action: UiStepAction,
    timeoutMs = this.timeoutMs,
  ): Promise<AgentResolveResult> {
    return this.requestJson<AgentResolveResult>(
      `/sessions/${encodeURIComponent(sessionId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ locator, action, timeoutMs }),
      },
      timeoutMs + 2000,
    );
  }

  async action(sessionId: string, input: AgentActionInput): Promise<AgentActionResponse> {
    return this.requestJson<AgentActionResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/action`,
      { method: 'POST', body: JSON.stringify(input) },
      (input.timeoutMs ?? this.timeoutMs) + 2000,
    );
  }

  async assert(sessionId: string, input: AgentAssertInput): Promise<AgentAssertResponse> {
    return this.requestJson<AgentAssertResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/assert`,
      { method: 'POST', body: JSON.stringify(input) },
      (input.timeoutMs ?? this.timeoutMs) + 2000,
    );
  }

  async screenshot(sessionId: string, timeoutMs = 10_000): Promise<Buffer> {
    let response: Response;
    try {
      response = await fetch(
        `${this.baseUrl}/sessions/${encodeURIComponent(sessionId)}/screenshot`,
        {
          method: 'GET',
          headers: this.headers(),
          signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WindowsAgentError(`Windows Agent 截图失败：${message}`);
    }
    if (!response.ok) {
      throw new WindowsAgentError(`Windows Agent 截图失败（${response.status}）`, response.status);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async currentWindow(
    sessionId: string,
    timeoutMs = this.timeoutMs,
  ): Promise<{ windowTitle: string; windows: DesktopWindowInfo[] }> {
    return this.requestJson<{ windowTitle: string; windows: DesktopWindowInfo[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/window`,
      { method: 'GET' },
      timeoutMs,
    );
  }

  async focusWindow(
    sessionId: string,
    title: string,
    timeoutMs = this.timeoutMs,
  ): Promise<{ windowTitle: string; windows: DesktopWindowInfo[] }> {
    return this.requestJson<{ windowTitle: string; windows: DesktopWindowInfo[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/window`,
      { method: 'POST', body: JSON.stringify({ title, timeoutMs }) },
      timeoutMs + 2000,
    );
  }

  async stopSession(sessionId: string, timeoutMs = 10_000): Promise<void> {
    try {
      await this.requestJson(
        `/sessions/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
        timeoutMs,
      );
    } catch {
      // best-effort cleanup
    }
  }
}

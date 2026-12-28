export const RUNNER_TYPE = 'api' as const;

export interface RunnerAssertion {
  type: string;
  expected?: unknown;
  path?: string;
  fields?: string[];
  operator?: string;
  schema?: unknown;
  expression?: string;
  description?: string;
  exists?: boolean;
  [key: string]: unknown;
}

export interface RunnerCaseRequest {
  pathParams?: Record<string, string>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  auth?: boolean;
}

export interface RunnerVariable {
  name: string;
  source?: string;
  example?: string;
}

export interface RunnerExtraction {
  name: string;
  path: string;
  source?: 'body' | 'header' | 'status';
}

export interface RunnerCase {
  id?: string;
  name?: string;
  method: string;
  path: string;
  scenario?: string;
  request?: RunnerCaseRequest;
  assertions?: RunnerAssertion[];
  variables?: RunnerVariable[];
  scripts?: { pre?: string; post?: string };
  extractions?: RunnerExtraction[];
}

export interface RunnerEnvironment {
  baseUrl: string;
  variables?: Record<string, string>;
}

export interface ExecuteCaseInput {
  case: RunnerCase;
  environment: RunnerEnvironment;
  secrets?: Record<string, string>;
  datasetRow?: Record<string, unknown>;
  extraVariables?: Record<string, string>;
  /** Explicit variable bindings resolved by the server; override implicit layers (except builtins). */
  explicitVariables?: Record<string, string>;
  /** Reserved built-in variables (e.g. __run_id / __run_suffix) injected last and never overridden. */
  builtins?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  allowPrivateNetwork?: boolean;
  maxResponseBytes?: number;
}

export interface AssertionResult {
  type: string;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
  message?: string;
}

export interface ResponseSnapshot {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  truncated?: boolean;
}

export interface BlockedReason {
  code: string;
  message: string;
  variable?: string;
}

export interface ExecutionResult {
  status: 'passed' | 'failed' | 'error' | 'blocked';
  durationMs: number;
  request: Record<string, unknown>;
  response: ResponseSnapshot | null;
  assertions: AssertionResult[];
  error?: string;
  blockedReason?: BlockedReason;
  extractedVariables: Record<string, string>;
}

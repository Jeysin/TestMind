export type GatewayTemplate = 'http_stub' | 'sms' | 'email' | 'wechat';

export type GatewayFault = 'none' | 'timeout' | 'error_5xx' | 'rate_limit' | 'invalid';

export interface GatewayScenarioWhen {
  jsCode?: string;
  contains?: string;
  header?: string;
  headerValue?: string;
  query?: string;
  queryValue?: string;
  method?: string;
  path?: string;
}

export interface GatewayScenario {
  id: string;
  name?: string;
  when?: GatewayScenarioWhen;
  fault?: GatewayFault;
  delayMs?: number;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  times?: number;
  default?: boolean;
}

export interface GatewayDoubleConfig {
  scenarios?: GatewayScenario[];
  defaultCode?: string;
  upstream?: string;
  record?: boolean;
  users?: Array<{ jsCode: string; openid: string; unionid?: string }>;
}

export interface GatewayDouble {
  slug: string;
  name?: string;
  template: GatewayTemplate;
  hosts: string[];
  config: GatewayDoubleConfig;
}

export interface GatewayTlsCertRef {
  host: string;
  certPath: string;
  keyPath: string;
}

export interface GatewayConfig {
  doubles: GatewayDouble[];
  caCertPath?: string;
  caKeyPath?: string;
  caCertPem?: string;
  /** Leaf certificates pre-issued on the host (avoids requiring openssl inside the gateway container). */
  tlsCerts?: GatewayTlsCertRef[];
}

export interface GatewayRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody?: string;
  host: string;
}

export interface GatewayResponse {
  status: number;
  headers: Record<string, string>;
  /** Objects are serialized as JSON; strings are sent as-is. */
  body: unknown;
}

export interface GatewayState {
  /** Scenario usage counters keyed by `${doubleSlug}:${scenarioId}`. */
  counters: Map<string, number>;
}

export interface InvocationEvent {
  kind: 'stub' | 'recorded' | 'egress_blocked';
  doubleSlug?: string;
  host: string;
  method: string;
  path: string;
  query: Record<string, string>;
  requestHeaders?: Record<string, string>;
  requestBody?: unknown;
  statusCode?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
  matchedScenario?: string;
  matchedFault?: string;
  template?: string;
  result?: Record<string, unknown>;
  durationMs: number;
  timestamp: string;
}

export interface StubOutcome {
  response: GatewayResponse;
  event: InvocationEvent;
}

export function createGatewayState(): GatewayState {
  return { counters: new Map() };
}

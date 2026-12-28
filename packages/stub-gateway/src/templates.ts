import { createHash, randomBytes } from 'node:crypto';
import type {
  GatewayDouble,
  GatewayFault,
  GatewayRequest,
  GatewayResponse,
  GatewayScenario,
  GatewayState,
} from './types';

function stableHash(input: string, length = 16): string {
  return createHash('sha256').update(input).digest('hex').slice(0, length);
}

function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const found = headers[name.toLowerCase()] ?? headers[name];
  if (typeof found === 'string') return found;
  if (Array.isArray(found)) return found[0];
  return undefined;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim()) return item.trim();
      }
    }
  }
  return undefined;
}

function extractCode(text: string): string | undefined {
  const contextual = /(?:验证码|校验码|code|verification)[^0-9]{0,8}(\d{4,8})/i.exec(text);
  if (contextual?.[1]) return contextual[1];
  const plain = /(?:^|[^0-9])(\d{6})(?:[^0-9]|$)/.exec(text);
  return plain?.[1];
}

export function bodyContains(req: GatewayRequest, needle: string): boolean {
  if (!needle) return false;
  const parts: string[] = [];
  try {
    if (typeof req.rawBody === 'string') parts.push(req.rawBody);
    if (req.body !== undefined) parts.push(JSON.stringify(req.body));
  } catch {
    // ignore
  }
  parts.push(req.path);
  for (const [key, value] of Object.entries(req.query)) parts.push(`${key}=${value}`);
  for (const value of Object.values(req.headers)) {
    if (typeof value === 'string') parts.push(value);
  }
  const haystack = parts.join('\n').toLowerCase();
  return haystack.includes(needle.toLowerCase());
}

/** Checks whether a scenario trigger matches the incoming request. */
export function scenarioMatches(
  scenario: GatewayScenario,
  req: GatewayRequest,
  reqBody: Record<string, unknown>,
): boolean {
  const when = scenario.when;
  if (!when) return true;
  if (when.method && when.method.toUpperCase() !== req.method.toUpperCase()) return false;
  if (when.path) {
    if (when.path.endsWith('*')) {
      if (!req.path.startsWith(when.path.slice(0, -1))) return false;
    } else if (req.path !== when.path) {
      return false;
    }
  }
  if (when.header) {
    const value = headerValue(req.headers, when.header);
    if (when.headerValue !== undefined) {
      if (value !== when.headerValue) return false;
    } else if (value === undefined) {
      return false;
    }
  }
  if (when.query) {
    const value = req.query[when.query];
    if (when.queryValue !== undefined) {
      if (value !== when.queryValue) return false;
    } else if (value === undefined) {
      return false;
    }
  }
  if (when.jsCode) {
    const jsCode = firstString(reqBody.js_code, reqBody.jsCode, req.query.js_code, req.query.code);
    if (jsCode !== when.jsCode) return false;
  }
  if (when.contains && !bodyContains(req, when.contains)) return false;
  return true;
}

function scenarioAvailable(scenario: GatewayScenario, slug: string, state: GatewayState): boolean {
  if (scenario.times === undefined) return true;
  const key = `${slug}:${scenario.id}`;
  return (state.counters.get(key) ?? 0) < scenario.times;
}

function markScenarioUsed(scenario: GatewayScenario, slug: string, state: GatewayState): void {
  if (scenario.times === undefined) return;
  const key = `${slug}:${scenario.id}`;
  state.counters.set(key, (state.counters.get(key) ?? 0) + 1);
}

export interface ScenarioSelection {
  scenario?: GatewayScenario;
  /** True when a scenario with explicit triggers matched; false when falling back. */
  explicit: boolean;
}

/**
 * Selects the scenario for a request. Order: explicit triggers first, then fallback
 * (`default: true` or a scenario without triggers). Record-mode doubles skip the implicit
 * fallback so unmatched calls can be forwarded upstream and captured.
 */
export function selectScenario(
  double: GatewayDouble,
  req: GatewayRequest,
  state: GatewayState,
  options?: { skipImplicitFallback?: boolean },
): ScenarioSelection {
  const scenarios = double.config.scenarios ?? [];
  const body = asRecord(req.body);
  for (const scenario of scenarios) {
    if (!scenario.when) continue;
    if (!scenarioAvailable(scenario, double.slug, state)) continue;
    if (scenarioMatches(scenario, req, body)) {
      markScenarioUsed(scenario, double.slug, state);
      return { scenario, explicit: true };
    }
  }
  if (options?.skipImplicitFallback) return { explicit: false };
  const fallback =
    scenarios.find(
      (item) => !item.when && item.default && scenarioAvailable(item, double.slug, state),
    ) ?? scenarios.find((item) => !item.when && scenarioAvailable(item, double.slug, state));
  if (fallback) {
    markScenarioUsed(fallback, double.slug, state);
    return { scenario: fallback, explicit: false };
  }
  return { explicit: false };
}

export interface TemplateResult {
  response: GatewayResponse;
  result: Record<string, unknown>;
  matchedFault: GatewayFault;
}

function faultHttpStatus(fault: GatewayFault): number | undefined {
  switch (fault) {
    case 'error_5xx':
      return 500;
    case 'rate_limit':
      return 429;
    case 'invalid':
      return 400;
    default:
      return undefined;
  }
}

function smsResult(double: GatewayDouble, req: GatewayRequest): Record<string, unknown> {
  const body = asRecord(req.body);
  const phone =
    firstString(
      body.phone,
      body.mobile,
      body.to,
      body.phoneNumber,
      body.phone_number,
      body.phoneNumbers,
      body.phone_numbers,
      body.recipient,
      req.query.phone,
      req.query.mobile,
    ) ?? '';
  const content =
    firstString(
      body.content,
      body.text,
      body.message,
      body.templateParam,
      body.template_param,
      body.params,
      body.code && typeof body.code === 'string' && /\d{4,8}/.test(body.code)
        ? body.code
        : undefined,
    ) ?? '';
  let code = firstString(body.code, body.verifyCode, body.verify_code);
  if (!code || !/^\d{4,8}$/.test(code)) {
    code =
      extractCode(`${content} ${JSON.stringify(body)}`) ?? double.config.defaultCode ?? undefined;
  }
  if (!code) code = String(Math.floor(100000 + Math.random() * 900000));
  return {
    phone,
    code,
    content,
    templateId:
      firstString(body.templateId, body.templateCode, body.template_code, body.template) ?? '',
  };
}

function emailResult(double: GatewayDouble, req: GatewayRequest): Record<string, unknown> {
  const body = asRecord(req.body);
  const to =
    firstString(
      body.to,
      body.recipient,
      body.toAddress,
      body.to_address,
      body.email,
      req.query.to,
    ) ?? '';
  const subject = firstString(body.subject, body.title) ?? '';
  const text = firstString(body.text, body.content, body.plain, body.body) ?? '';
  const html = firstString(body.html) ?? '';
  const links = [...new Set(`${text}\n${html}`.match(/https?:\/\/[^\s"'<>)]+/g) ?? [])].map(
    (link) => link.replace(/[.,;]+$/, ''),
  );
  const code = extractCode(`${subject} ${text} ${html}`) ?? double.config.defaultCode ?? undefined;
  return { to, subject, text, html, code: code ?? '', links };
}

function wechatResult(double: GatewayDouble, req: GatewayRequest): Record<string, unknown> {
  const body = asRecord(req.body);
  const params: Record<string, unknown> = { ...req.query, ...body };
  const jsCode = firstString(params.js_code, params.jsCode, params.code) ?? '';
  const user = (double.config.users ?? []).find((item) => item.jsCode === jsCode);
  const openid = user?.openid ?? `openid_${stableHash(jsCode || 'anonymous')}`;
  const sessionKey = `sk_${stableHash(`session:${jsCode || 'anonymous'}`, 24)}`;
  const suffix = req.path.replace(/\/+$/, '');
  const accessToken = `tm_at_${stableHash(`token:${jsCode || 'app'}`, 24)}`;
  return {
    openid,
    jsCode,
    unionid: user?.unionid,
    sessionKey,
    accessToken,
    path: suffix,
  };
}

function wechatBody(result: Record<string, unknown>, req: GatewayRequest): unknown {
  const path = String(result.path ?? '');
  const openid = String(result.openid ?? '');
  const accessToken = String(result.accessToken ?? '');
  if (path.endsWith('/sns/jscode2session')) {
    return {
      openid,
      session_key: String(result.sessionKey ?? ''),
      ...(result.unionid ? { unionid: result.unionid } : {}),
    };
  }
  if (path.endsWith('/sns/oauth2/access_token')) {
    return {
      access_token: accessToken,
      expires_in: 7200,
      refresh_token: `tm_rt_${accessToken.slice(6)}`,
      openid,
      scope: 'snsapi_userinfo',
    };
  }
  if (path.endsWith('/sns/oauth2/refresh_token')) {
    return {
      access_token: accessToken,
      expires_in: 7200,
      refresh_token: `tm_rt_${accessToken.slice(6)}`,
      openid,
      scope: 'snsapi_userinfo',
    };
  }
  if (path.endsWith('/sns/auth')) {
    return { errcode: 0, errmsg: 'ok' };
  }
  if (path.endsWith('/cgi-bin/token') || path.endsWith('/sns/oauth2/component/access_token')) {
    return { access_token: `tm_at_app_${stableHash('app', 24)}`, expires_in: 7200 };
  }
  if (path.endsWith('/cgi-bin/user/info') || path.endsWith('/sns/userinfo')) {
    return {
      subscribe: 1,
      openid,
      nickname: 'TestMind 测试用户',
      sex: 0,
      province: '',
      city: '',
      headimgurl: '',
      privilege: [],
    };
  }
  if (path.endsWith('/msg_sec_check')) {
    return { errcode: 0, errmsg: 'ok' };
  }
  void req;
  return { errcode: 0, errmsg: 'ok' };
}

/**
 * Builds the HTTP response for a template double without delay handling.
 * `fault` overrides the scenario fault for wechat semantics (HTTP 200 + errcode).
 */
export function buildTemplateResponse(
  double: GatewayDouble,
  req: GatewayRequest,
  scenario?: GatewayScenario,
): TemplateResult {
  const fault: GatewayFault = scenario?.fault ?? 'none';
  const explicitBody = scenario?.body;
  const baseHeaders: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
  const headers = { ...baseHeaders, ...(scenario?.headers ?? {}) };
  const explicitStatus = scenario?.status;

  if (double.template === 'wechat') {
    let status = explicitStatus ?? 200;
    let body: unknown;
    if (fault === 'error_5xx') {
      status = explicitStatus ?? 500;
      body = explicitBody ?? { errcode: -1, errmsg: 'system error' };
    } else if (fault === 'rate_limit') {
      body = explicitBody ?? { errcode: 45011, errmsg: 'api minute-quota reach limit' };
    } else if (fault === 'invalid') {
      body = explicitBody ?? { errcode: 40029, errmsg: 'invalid code' };
    } else {
      const result = wechatResult(double, req);
      body = explicitBody ?? wechatBody(result, req);
    }
    const result = wechatResult(double, req);
    return {
      response: { status, headers, body },
      result: {
        host: req.host,
        openid: result.openid,
        jsCode: result.jsCode,
        sessionKey: result.sessionKey,
        accessToken: result.accessToken,
        path: result.path,
      },
      matchedFault: fault,
    };
  }

  if (double.template === 'sms') {
    const result = smsResult(double, req);
    let status = explicitStatus ?? 200;
    let body: unknown;
    if (fault === 'error_5xx') {
      status = explicitStatus ?? 500;
      body = explicitBody ?? { code: 'PROVIDER_ERROR', message: '短信服务商异常' };
    } else if (fault === 'rate_limit') {
      status = explicitStatus ?? 429;
      body = explicitBody ?? { code: 'BUSINESS_LIMIT_CONTROL', message: '触发业务流控' };
    } else if (fault === 'invalid') {
      status = explicitStatus ?? 400;
      body = explicitBody ?? { code: 'isv.INVALID_PARAMETERS', message: '参数无效' };
    } else {
      body =
        explicitBody ??
        ({ code: 0, message: 'OK', requestId: randomId('req'), bizId: randomId('biz') } as const);
    }
    return {
      response: { status, headers, body },
      result: { ...result, host: req.host },
      matchedFault: fault,
    };
  }

  if (double.template === 'email') {
    const result = emailResult(double, req);
    let status = explicitStatus ?? 200;
    let body: unknown;
    if (fault === 'error_5xx') {
      status = explicitStatus ?? 500;
      body = explicitBody ?? { code: 'MAIL_PROVIDER_ERROR', message: '邮件服务异常' };
    } else if (fault === 'rate_limit') {
      status = explicitStatus ?? 429;
      body = explicitBody ?? { code: 'MAIL_RATE_LIMITED', message: '发信频率超限' };
    } else if (fault === 'invalid') {
      status = explicitStatus ?? 400;
      body = explicitBody ?? { code: 'INVALID_RECIPIENT', message: '收件人无效' };
    } else {
      body = explicitBody ?? ({ code: 0, message: 'OK', messageId: randomId('mail') } as const);
    }
    return {
      response: { status, headers, body },
      result: { ...result, host: req.host },
      matchedFault: fault,
    };
  }

  // Generic HTTP stub
  const defaultStatus = explicitStatus ?? faultHttpStatus(fault) ?? 200;
  let body: unknown;
  if (explicitBody !== undefined) {
    body = explicitBody;
  } else if (fault === 'none') {
    body = { ok: true, stub: double.slug };
  } else {
    body = { error: fault, message: `注入的故障场景：${fault}`, stub: double.slug };
  }
  return {
    response: { status: defaultStatus, headers, body },
    result: { host: req.host, path: req.path },
    matchedFault: fault,
  };
}

export function scenarioDelayMs(scenario?: GatewayScenario): number {
  if (!scenario) return 0;
  if (typeof scenario.delayMs === 'number' && scenario.delayMs > 0) return scenario.delayMs;
  if (scenario.fault === 'timeout') return 60000;
  return 0;
}

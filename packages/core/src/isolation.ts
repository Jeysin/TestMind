import {
  type DoubleStatus,
  type DoubleTemplate,
  type EnvironmentKind,
  ISOLATION,
  type IsolationLevel,
} from '@testmind/shared';

export type {
  DoubleStatus,
  DoubleTemplate,
  EnvironmentKind,
  IsolationLevel,
} from '@testmind/shared';

export const DOUBLE_FAULTS = ['none', 'timeout', 'error_5xx', 'rate_limit', 'invalid'] as const;
export type DoubleFault = (typeof DOUBLE_FAULTS)[number];

export interface DoubleScenarioWhen {
  jsCode?: string;
  contains?: string;
  header?: string;
  headerValue?: string;
  query?: string;
  queryValue?: string;
  method?: string;
  path?: string;
}

export interface DoubleScenario {
  id: string;
  name: string;
  when?: DoubleScenarioWhen;
  fault: DoubleFault;
  delayMs?: number;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  times?: number;
  default?: boolean;
}

export interface DoubleUserMapping {
  jsCode: string;
  openid: string;
  unionid?: string;
}

export interface DoubleConfig {
  scenarios: DoubleScenario[];
  /** Default verification code returned by sms / email templates and inbox side channel. */
  defaultCode?: string;
  /** Upstream base URL used in record mode. */
  upstream?: string;
  /** When true, unmatched requests are forwarded to upstream and captured as recorded scenarios. */
  record?: boolean;
  users?: DoubleUserMapping[];
}

export interface DoubleRecord {
  id?: string;
  projectId?: string;
  name: string;
  slug: string;
  template: DoubleTemplate;
  hosts: string[];
  config: DoubleConfig;
  status: DoubleStatus;
}

export const DOUBLE_TEMPLATE_META: Record<
  DoubleTemplate,
  { label: string; summary: string; defaultHosts: string[]; defaultPathHint: string }
> = {
  http_stub: {
    label: '通用 HTTP 替身',
    summary: '按场景返回自定义状态码、响应体与延迟；未匹配时返回默认成功响应。',
    defaultHosts: [],
    defaultPathHint: '/',
  },
  sms: {
    label: '短信服务',
    summary: '模拟短信发送接口，记录短信并可从侧信道提取验证码。',
    defaultHosts: ['sms.example.com'],
    defaultPathHint: '/sms/send',
  },
  email: {
    label: '邮件服务',
    summary: '模拟邮件发送接口，记录收件人、主题、正文与链接，可提取验证码。',
    defaultHosts: ['mail.example.com'],
    defaultPathHint: '/email/send',
  },
  wechat: {
    label: '微信登录',
    summary: '模拟微信登录（code2session / oauth2 access_token / cgi-bin token / userinfo）。',
    defaultHosts: ['api.weixin.qq.com'],
    defaultPathHint: '/sns/jscode2session',
  },
};

const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function isValidDoubleSlug(value: string): boolean {
  return SLUG_PATTERN.test(value);
}

export function normalizeSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** Accepts an array of hosts (or comma separated string) and returns normalized hosts. */
export function normalizeHosts(input: unknown): string[] {
  const raw: string[] = [];
  if (typeof input === 'string') {
    raw.push(...input.split(/[\s,;]+/));
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') raw.push(...item.split(/[\s,;]+/));
    }
  }
  const hosts: string[] = [];
  for (const item of raw) {
    let host = item.trim().toLowerCase();
    if (!host) continue;
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    host = host.split('/')[0] ?? '';
    host = host.split('@').pop() ?? '';
    if (host.startsWith('[')) continue;
    host = host.replace(/:\d+$/, '').replace(/\.$/, '');
    if (!HOST_PATTERN.test(host) || host.length > 253) continue;
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) continue;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) continue;
    if (!hosts.includes(host)) hosts.push(host);
    if (hosts.length >= ISOLATION.maxHostsPerDouble) break;
  }
  return hosts;
}

function asString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.slice(0, max);
}

function normalizeWhen(input: unknown): DoubleScenarioWhen | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const when: DoubleScenarioWhen = {};
  const jsCode = asString(record.jsCode, 200);
  const contains = asString(record.contains, 300);
  const header = asString(record.header, 100);
  const headerValue = asString(record.headerValue, 300);
  const query = asString(record.query, 100);
  const queryValue = asString(record.queryValue, 300);
  const method = asString(record.method, 10);
  const path = asString(record.path, 300);
  if (jsCode) when.jsCode = jsCode;
  if (contains) when.contains = contains;
  if (header) when.header = header.toLowerCase();
  if (headerValue !== undefined) when.headerValue = headerValue;
  if (query) when.query = query;
  if (queryValue !== undefined) when.queryValue = queryValue;
  if (method) when.method = method.toUpperCase();
  if (path) when.path = path;
  return Object.keys(when).length > 0 ? when : undefined;
}

function normalizeHeaders(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const headers: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (count >= 20) break;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      continue;
    }
    const name = key.trim();
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) continue;
    if (
      ['connection', 'content-length', 'transfer-encoding', 'upgrade'].includes(name.toLowerCase())
    )
      continue;
    headers[name] = String(value).slice(0, 2000);
    count += 1;
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function defaultScenarios(): DoubleScenario[] {
  return [{ id: 'success', name: '正常成功', fault: 'none', default: true }];
}

export function normalizeDoubleConfig(input: unknown): DoubleConfig {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const scenarios: DoubleScenario[] = [];
  const rawScenarios = Array.isArray(record.scenarios) ? record.scenarios : [];
  const seenIds = new Set<string>();
  for (const [index, raw] of rawScenarios.entries()) {
    if (scenarios.length >= ISOLATION.maxScenariosPerDouble) break;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    let id = normalizeSlug(typeof item.id === 'string' ? item.id : `s${index + 1}`).replace(
      /-/g,
      '_',
    );
    if (!id || seenIds.has(id)) id = `s${index + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const fault =
      typeof item.fault === 'string' && (DOUBLE_FAULTS as readonly string[]).includes(item.fault)
        ? (item.fault as DoubleFault)
        : 'none';
    const scenario: DoubleScenario = {
      id,
      name: asString(item.name, 80) ?? `场景 ${index + 1}`,
      fault,
    };
    const when = normalizeWhen(item.when);
    if (when) scenario.when = when;
    if (typeof item.delayMs === 'number' && Number.isFinite(item.delayMs)) {
      scenario.delayMs = Math.max(0, Math.min(60000, Math.round(item.delayMs)));
    }
    if (typeof item.status === 'number' && Number.isFinite(item.status)) {
      scenario.status = Math.max(100, Math.min(599, Math.round(item.status)));
    }
    const headers = normalizeHeaders(item.headers);
    if (headers) scenario.headers = headers;
    if (item.body !== undefined) {
      try {
        const serialized = JSON.stringify(item.body);
        if (serialized && serialized.length <= 65536) scenario.body = item.body;
      } catch {
        // ignore non serializable body
      }
    }
    if (typeof item.times === 'number' && Number.isFinite(item.times)) {
      scenario.times = Math.max(1, Math.min(1000, Math.round(item.times)));
    }
    if (item.default === true) scenario.default = true;
    scenarios.push(scenario);
  }
  if (scenarios.length === 0) scenarios.push(...defaultScenarios());

  const config: DoubleConfig = { scenarios };

  if (typeof record.defaultCode === 'string') {
    const code = record.defaultCode.trim();
    if (/^[0-9]{4,8}$/.test(code)) config.defaultCode = code;
  }

  if (typeof record.upstream === 'string' && record.upstream.trim()) {
    const raw = record.upstream.trim().replace(/\/$/, '');
    if (/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~\-/]*)?$/i.test(raw)) {
      config.upstream = raw;
    }
  }
  if (record.record === true && config.upstream) config.record = true;

  if (Array.isArray(record.users)) {
    const users: DoubleUserMapping[] = [];
    for (const raw of record.users) {
      if (users.length >= 100) break;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const jsCode = asString(item.jsCode, 200);
      const openid = asString(item.openid, 200);
      if (!jsCode || !openid) continue;
      users.push({
        jsCode,
        openid,
        ...(asString(item.unionid, 200) ? { unionid: asString(item.unionid, 200) } : {}),
      });
    }
    if (users.length > 0) config.users = users;
  }

  return config;
}

export const INFRA_SERVICES = ['postgres', 'redis', 'minio'] as const;
export type InfraService = (typeof INFRA_SERVICES)[number];

export interface BlueprintVolume {
  hostPath: string;
  containerPath: string;
  readOnly?: boolean;
}

export interface BlueprintSut {
  image: string;
  command?: string[];
  env?: Record<string, string>;
  port?: number;
  healthPath?: string;
  startTimeoutSec?: number;
  volumes?: BlueprintVolume[];
}

export interface ManagedBlueprint {
  sut?: BlueprintSut;
  infra?: InfraService[];
  keepAliveSeconds?: number;
}

const IMAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,200}$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,100}$/;
const ABS_PATH_PATTERN = /^\/[A-Za-z0-9._/@:+-]{0,400}$/;

/** Validates and normalizes the managed environment blueprint. Issues are returned for the UI. */
export function normalizeBlueprint(input: unknown): {
  blueprint: ManagedBlueprint;
  issues: string[];
} {
  const issues: string[] = [];
  if (input === undefined || input === null) return { blueprint: {}, issues };
  if (typeof input !== 'object' || Array.isArray(input)) {
    return { blueprint: {}, issues: ['蓝图必须是 JSON 对象'] };
  }
  const record = input as Record<string, unknown>;
  const blueprint: ManagedBlueprint = {};

  const sutRaw = record.sut;
  if (sutRaw && typeof sutRaw === 'object' && !Array.isArray(sutRaw)) {
    const sut = sutRaw as Record<string, unknown>;
    const image = asString(sut.image, 200);
    if (!image || !IMAGE_PATTERN.test(image)) {
      issues.push('sut.image 必须是合法的容器镜像名，例如 node:22-alpine');
    } else {
      const normalized: BlueprintSut = { image };
      if (Array.isArray(sut.command)) {
        const command = sut.command
          .filter((item): item is string => typeof item === 'string' && item.length <= 1000)
          .slice(0, 50);
        if (command.length > 0) normalized.command = command;
      }
      if (sut.env && typeof sut.env === 'object' && !Array.isArray(sut.env)) {
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(sut.env as Record<string, unknown>)) {
          if (!ENV_KEY_PATTERN.test(key)) {
            issues.push(`环境变量名不合法：${key}`);
            continue;
          }
          if (
            typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean'
          ) {
            env[key] = String(value).slice(0, 4000);
          }
        }
        if (Object.keys(env).length > 0) normalized.env = env;
      }
      if (
        typeof sut.port === 'number' &&
        Number.isInteger(sut.port) &&
        sut.port >= 1 &&
        sut.port <= 65535
      ) {
        normalized.port = sut.port;
      } else if (sut.port !== undefined) {
        issues.push('sut.port 必须是 1-65535 的整数');
      }
      const healthPath = asString(sut.healthPath, 300);
      if (healthPath) {
        if (healthPath.startsWith('/')) normalized.healthPath = healthPath;
        else issues.push('sut.healthPath 必须以 / 开头');
      }
      if (typeof sut.startTimeoutSec === 'number' && Number.isFinite(sut.startTimeoutSec)) {
        normalized.startTimeoutSec = Math.max(5, Math.min(600, Math.round(sut.startTimeoutSec)));
      }
      if (Array.isArray(sut.volumes)) {
        const volumes: BlueprintVolume[] = [];
        for (const raw of sut.volumes.slice(0, 20)) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const item = raw as Record<string, unknown>;
          const hostPath = asString(item.hostPath, 500);
          const containerPath = asString(item.containerPath, 500);
          if (
            !hostPath ||
            !containerPath ||
            !ABS_PATH_PATTERN.test(hostPath) ||
            !ABS_PATH_PATTERN.test(containerPath)
          ) {
            issues.push('sut.volumes 的 hostPath / containerPath 必须是绝对路径');
            continue;
          }
          volumes.push({
            hostPath,
            containerPath,
            ...(item.readOnly === true ? { readOnly: true } : {}),
          });
        }
        if (volumes.length > 0) normalized.volumes = volumes;
      }
      blueprint.sut = normalized;
    }
  }

  if (Array.isArray(record.infra)) {
    const infra: InfraService[] = [];
    for (const item of record.infra) {
      if (
        typeof item === 'string' &&
        (INFRA_SERVICES as readonly string[]).includes(item) &&
        !infra.includes(item as InfraService)
      ) {
        infra.push(item as InfraService);
      } else if (typeof item === 'string') {
        issues.push(`不支持的托管基础设施：${item}（可选 postgres / redis / minio）`);
      }
    }
    if (infra.length > 0) blueprint.infra = infra;
  }

  if (typeof record.keepAliveSeconds === 'number' && Number.isFinite(record.keepAliveSeconds)) {
    const value = Math.round(record.keepAliveSeconds);
    if (value > 0) blueprint.keepAliveSeconds = Math.max(5, Math.min(3600, value));
  }

  return { blueprint, issues };
}

/** Replaces ${infra.postgres.url} style placeholders using a nested context object. */
export function resolveBlueprintEnv(
  env: Record<string, string>,
  context: Record<string, unknown>,
): Record<string, string> {
  const lookup = (path: string): string | undefined => {
    let current: unknown = context;
    for (const segment of path.split('.')) {
      if (!current || typeof current !== 'object') return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
    if (
      typeof current === 'string' ||
      typeof current === 'number' ||
      typeof current === 'boolean'
    ) {
      return String(current);
    }
    return undefined;
  };
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    resolved[key] = value.replace(/\$\{([A-Za-z0-9_.]+)\}/g, (match, path: string) => {
      const found = lookup(path);
      return found === undefined ? match : found;
    });
  }
  return resolved;
}

export interface IsolationFields {
  kind: EnvironmentKind;
  isolation: IsolationLevel;
  doubles: string[];
  blueprint: ManagedBlueprint;
}

export const DEFAULT_ISOLATION_FIELDS: IsolationFields = {
  kind: 'attached',
  isolation: 'shared',
  doubles: [],
  blueprint: {},
};

/** Normalizes environment isolation fields with backwards compatible defaults. */
export function normalizeIsolationFields(input: {
  kind?: unknown;
  isolation?: unknown;
  doubles?: unknown;
  blueprint?: unknown;
}): IsolationFields {
  const kind: EnvironmentKind = input.kind === 'managed' ? 'managed' : 'attached';
  let isolation: IsolationLevel = 'shared';
  if (kind === 'managed') {
    isolation = input.isolation === 'hermetic' ? 'hermetic' : 'ephemeral';
  }
  const doubles = Array.isArray(input.doubles)
    ? [...new Set(input.doubles.filter((item): item is string => typeof item === 'string'))]
    : [];
  const { blueprint } = normalizeBlueprint(input.blueprint);
  return { kind, isolation, doubles, blueprint };
}

/** Stable structural signature used for contract drift detection. */
export function jsonShapeSignature(value: unknown, depth = 0): string {
  if (depth > 6) return '…';
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const signatures = [
      ...new Set(value.slice(0, 20).map((item) => jsonShapeSignature(item, depth + 1))),
    ].sort();
    return `[${signatures.join('|')}]`;
  }
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .slice(0, 120)
      .map(
        (key) => `${key}:${jsonShapeSignature((value as Record<string, unknown>)[key], depth + 1)}`,
      );
    return `{${entries.join(';')}}`;
  }
  return typeof value;
}

export function buildStubPath(projectId: string, slug: string): string {
  return `/api/stub/${projectId}/${slug}`;
}

export function isValidDoubleTemplate(value: string): value is DoubleTemplate {
  return (ISOLATION.doubleTemplates as readonly string[]).includes(value);
}

export function isValidDoubleStatus(value: string): value is DoubleStatus {
  return (ISOLATION.doubleStatuses as readonly string[]).includes(value);
}

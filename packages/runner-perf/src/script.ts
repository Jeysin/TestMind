import type { LoadProfile, LoadStage, PerfTarget, PerfTemplate, PerfThresholds } from './types';

export const PERF_TEMPLATES: Record<
  PerfTemplate,
  { label: string; description: string; stages: LoadStage[] }
> = {
  smoke: {
    label: '冒烟',
    description: '低并发快速验证接口可用性与基本耗时',
    stages: [{ duration: '3s', target: 2 }],
  },
  ramp: {
    label: '阶梯加压',
    description: '逐步提升并发并保持，观察吞吐与延迟变化',
    stages: [
      { duration: '10s', target: 5 },
      { duration: '20s', target: 20 },
      { duration: '5s', target: 0 },
    ],
  },
  peak: {
    label: '峰值',
    description: '快速升至峰值并发并保持，验证峰值承载能力',
    stages: [
      { duration: '5s', target: 30 },
      { duration: '15s', target: 30 },
      { duration: '5s', target: 0 },
    ],
  },
  soak: {
    label: '稳定性',
    description: '长时间稳定负载，观察内存/延迟是否随时间劣化',
    stages: [
      { duration: '10s', target: 10 },
      { duration: '60s', target: 10 },
      { duration: '5s', target: 0 },
    ],
  },
};

export function parseDurationSec(duration: string): number {
  const text = String(duration ?? '').trim();
  if (!text) return 0;
  let total = 0;
  let matched = false;
  const regex = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let match = regex.exec(text);
  while (match !== null) {
    matched = true;
    const value = Number(match[1]);
    const unit = match[2];
    total +=
      unit === 'ms'
        ? value / 1000
        : unit === 's'
          ? value
          : unit === 'm'
            ? value * 60
            : value * 3600;
    match = regex.exec(text);
  }
  if (!matched) {
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return Math.round(total * 1000) / 1000;
}

export function normalizeLoadProfile(
  template: PerfTemplate | string,
  stages?: LoadStage[],
): LoadProfile {
  const preset = PERF_TEMPLATES[template as PerfTemplate] ?? PERF_TEMPLATES.ramp;
  const finalStages = stages && stages.length > 0 ? stages : preset.stages;
  const totalDurationSec =
    Math.round(
      finalStages.reduce((sum, stage) => sum + parseDurationSec(stage.duration), 0) * 1000,
    ) / 1000;
  const maxVus = Math.max(0, ...finalStages.map((stage) => Number(stage.target) || 0));
  return {
    template: template || 'ramp',
    stages: finalStages.map((stage) => ({
      duration: String(stage.duration),
      target: Number(stage.target) || 0,
    })),
    totalDurationSec,
    maxVus,
  };
}

export function validatePerfLimits(
  loadProfile: LoadProfile,
  limits: { maxVus: number; maxDurationSec: number },
): string | null {
  if (!loadProfile.stages || loadProfile.stages.length === 0) {
    return '负载模型至少需要一个阶段';
  }
  if (loadProfile.maxVus > limits.maxVus) {
    return `最大并发 ${loadProfile.maxVus} 超过上限 ${limits.maxVus} VU`;
  }
  if (loadProfile.totalDurationSec > limits.maxDurationSec) {
    return `总时长 ${loadProfile.totalDurationSec}s 超过上限 ${limits.maxDurationSec}s`;
  }
  if (loadProfile.totalDurationSec <= 0) {
    return '负载模型总时长必须大于 0';
  }
  return null;
}

export function validateThresholds(thresholds: PerfThresholds): string | null {
  if (
    thresholds.p95Ms !== undefined &&
    (!Number.isFinite(thresholds.p95Ms) || thresholds.p95Ms <= 0)
  ) {
    return 'P95 阈值必须为正数';
  }
  if (
    thresholds.p99Ms !== undefined &&
    (!Number.isFinite(thresholds.p99Ms) || thresholds.p99Ms <= 0)
  ) {
    return 'P99 阈值必须为正数';
  }
  if (
    thresholds.errorRate !== undefined &&
    (!Number.isFinite(thresholds.errorRate) ||
      thresholds.errorRate < 0 ||
      thresholds.errorRate >= 1)
  ) {
    return '错误率阈值必须在 0 到 1 之间';
  }
  if (
    thresholds.rpsMin !== undefined &&
    (!Number.isFinite(thresholds.rpsMin) || thresholds.rpsMin < 0)
  ) {
    return '最小 RPS 阈值必须为非负数';
  }
  return null;
}

function resolveSchema(
  schemas: Record<string, unknown>,
  schema: unknown,
  depth = 0,
): Record<string, unknown> | null {
  if (!schema || typeof schema !== 'object' || depth > 6) return null;
  const record = schema as Record<string, unknown>;
  const ref = record.$ref;
  if (typeof ref === 'string') {
    const name = ref.split('/').pop();
    if (!name || !(name in schemas)) return null;
    return resolveSchema(schemas, schemas[name], depth + 1);
  }
  return record;
}

function sampleValue(schemas: Record<string, unknown>, schema: unknown, depth = 0): unknown {
  if (depth > 4) return 'sample';
  const resolved = resolveSchema(schemas, schema, depth);
  if (!resolved) return 'sample';
  if (Array.isArray(resolved.enum) && resolved.enum.length > 0) return resolved.enum[0];
  const type = typeof resolved.type === 'string' ? resolved.type : undefined;
  if (type === 'object' || (resolved.properties && typeof resolved.properties === 'object')) {
    const result: Record<string, unknown> = {};
    const properties = (resolved.properties ?? {}) as Record<string, unknown>;
    for (const [key, propSchema] of Object.entries(properties)) {
      result[key] = sampleValue(schemas, propSchema, depth + 1);
    }
    return result;
  }
  if (type === 'array') return [sampleValue(schemas, resolved.items, depth + 1)];
  if (type === 'integer' || type === 'number') {
    return typeof resolved.minimum === 'number' ? resolved.minimum : 1;
  }
  if (type === 'boolean') return true;
  return 'sample';
}

export function buildK6Script(options: {
  targets: PerfTarget[];
  schemas?: Record<string, unknown>;
  loadProfile: LoadProfile;
  thresholds: PerfThresholds;
}): string {
  const schemas = options.schemas ?? {};
  const targets = options.targets.map((target) => {
    const method = target.method.toUpperCase();
    const path = target.path.replace(/\{[^}]+\}/g, '1');
    const body =
      ['POST', 'PUT', 'PATCH'].includes(method) && target.requestSchema
        ? sampleValue(schemas, target.requestSchema)
        : null;
    const expectStatus =
      target.successCode ?? (method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200);
    return {
      name: target.name ?? `${method} ${target.path}`,
      method,
      path,
      body,
      auth: Boolean(target.requiresAuth),
      expectStatus,
    };
  });

  const durationThresholds: string[] = [];
  if (options.thresholds.p95Ms !== undefined) {
    durationThresholds.push(`p(95)<${options.thresholds.p95Ms}`);
  }
  if (options.thresholds.p99Ms !== undefined) {
    durationThresholds.push(`p(99)<${options.thresholds.p99Ms}`);
  }
  const thresholdLines: string[] = [];
  if (durationThresholds.length > 0) {
    thresholdLines.push(
      `    http_req_duration: [${durationThresholds.map((item) => `'${item}'`).join(', ')}],`,
    );
  }
  if (options.thresholds.errorRate !== undefined) {
    thresholdLines.push(`    http_req_failed: ['rate<${options.thresholds.errorRate}'],`);
  }
  if (options.thresholds.rpsMin !== undefined) {
    thresholdLines.push(`    http_reqs: ['rate>${options.thresholds.rpsMin}'],`);
  }

  return `import http from 'k6/http';
import { check, sleep } from 'k6';

// Generated by TestMind (k6 script). You can review and edit this script before approving.
export const options = {
  stages: ${JSON.stringify(options.loadProfile.stages)},
  thresholds: {
${thresholdLines.join('\n')}
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';
const TARGETS = ${JSON.stringify(targets, null, 2)};

export default function () {
  for (const target of TARGETS) {
    const url = BASE_URL + target.path;
    const params = { headers: { 'content-type': 'application/json' } };
    if (target.auth && AUTH_TOKEN) {
      params.headers.authorization = 'Bearer ' + AUTH_TOKEN;
    }
    const payload = target.body === null ? null : JSON.stringify(target.body);
    const res = http.request(target.method, url, payload, params);
    check(res, {
      [target.name + ' status is ' + target.expectStatus]: (r) => r.status === target.expectStatus,
    });
    sleep(0.05);
  }
}
`;
}

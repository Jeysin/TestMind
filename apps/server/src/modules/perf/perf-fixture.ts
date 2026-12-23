import {
  buildK6Script,
  type LoadProfile,
  normalizeLoadProfile,
  type PerfTarget,
  type PerfTemplate,
  type PerfThresholds,
} from '@testmind/runner-perf';
import { normalizeLocale } from '@testmind/shared';

export interface PerfEndpointLike {
  method: string;
  path: string;
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode?: number;
  requiresAuth?: boolean;
  summary?: string;
  tags?: string[];
}

export interface FixtureScenarioInput {
  endpoints: PerfEndpointLike[];
  schemas: Record<string, unknown>;
  template?: string;
  targetEndpoints?: string[];
  limits: { maxVus: number; maxDurationSec: number };
  locale?: string | null;
}

const TEMPLATE_LABELS: Record<string, string> = {
  smoke: '冒烟',
  ramp: '阶梯加压',
  peak: '峰值',
  soak: '稳定性',
};

const TEMPLATE_LABELS_EN: Record<string, string> = {
  smoke: 'Smoke',
  ramp: 'Ramp-up',
  peak: 'Peak',
  soak: 'Soak',
};

export function normalizeTemplate(template?: string): PerfTemplate {
  return template === 'smoke' || template === 'ramp' || template === 'peak' || template === 'soak'
    ? template
    : 'ramp';
}

export function endpointKey(endpoint: { method: string; path: string }): string {
  return `${endpoint.method.toUpperCase()} ${endpoint.path}`;
}

export function resolvePerfTargets(
  endpoints: PerfEndpointLike[],
  refs: string[],
  fallbackLimit = 2,
): { targets: PerfTarget[]; refs: string[] } {
  const byKey = new Map<string, PerfEndpointLike>();
  for (const endpoint of endpoints) {
    byKey.set(endpointKey(endpoint).toUpperCase(), endpoint);
  }
  const selected: PerfEndpointLike[] = [];
  for (const ref of refs) {
    const endpoint = byKey.get(ref.trim().toUpperCase());
    if (endpoint && !selected.includes(endpoint)) selected.push(endpoint);
  }
  if (selected.length === 0) {
    const publicGets = endpoints.filter(
      (endpoint) => endpoint.method.toUpperCase() === 'GET' && !endpoint.requiresAuth,
    );
    const fallback = (publicGets.length > 0 ? publicGets : endpoints).slice(0, fallbackLimit);
    selected.push(...fallback);
  }
  const targets: PerfTarget[] = selected.map((endpoint) => ({
    name: endpointKey(endpoint),
    method: endpoint.method.toUpperCase(),
    path: endpoint.path,
    requestSchema: endpoint.requestSchema,
    responseSchema: endpoint.responseSchema,
    successCode: endpoint.successCode,
    requiresAuth: endpoint.requiresAuth,
  }));
  return { targets, refs: selected.map((endpoint) => endpointKey(endpoint)) };
}

export function buildFixturePerfScenario(input: FixtureScenarioInput) {
  const template = normalizeTemplate(input.template);
  const { targets, refs } = resolvePerfTargets(input.endpoints, input.targetEndpoints ?? []);
  if (targets.length === 0) {
    throw new Error('No endpoints available to build a performance scenario');
  }
  const loadProfile: LoadProfile = normalizeLoadProfile(template);
  const thresholds: PerfThresholds = {
    p95Ms: template === 'soak' ? 800 : 500,
    p99Ms: template === 'soak' ? 1500 : 1000,
    errorRate: 0.01,
  };
  const script = buildK6Script({
    targets,
    schemas: input.schemas,
    loadProfile,
    thresholds,
  });
  const isEn = normalizeLocale(input.locale) === 'en-US';
  const label = isEn
    ? (TEMPLATE_LABELS_EN[template] ?? template)
    : (TEMPLATE_LABELS[template] ?? template);
  const joinChar = isEn ? ', ' : '、';
  return {
    name: isEn
      ? `${label} Performance Scenario (${refs.length} endpoints)`
      : `${label}性能场景（${refs.length} 个接口）`,
    description: isEn
      ? `${label} performance scenario for ${refs.join(joinChar)}`
      : `针对 ${refs.join(joinChar)} 的 ${label} 性能场景`,
    template,
    targetEndpoints: refs,
    loadProfile,
    thresholds,
    script,
    rationale: isEn
      ? `Generated ${label} load profile based on system model endpoints ${refs.join(joinChar)} (max ${loadProfile.maxVus} VU, total ${loadProfile.totalDurationSec}s); default thresholds P95<${thresholds.p95Ms}ms, P99<${thresholds.p99Ms}ms, error rate<${thresholds.errorRate}.`
      : `基于系统画像接口 ${refs.join(joinChar)} 生成${label}负载模型（最大并发 ${loadProfile.maxVus} VU，总时长 ${loadProfile.totalDurationSec}s），默认阈值 P95<${thresholds.p95Ms}ms、P99<${thresholds.p99Ms}ms、错误率<${thresholds.errorRate}。`,
    confidence: 0.7,
  };
}

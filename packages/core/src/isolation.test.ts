import { describe, expect, it } from 'vitest';
import { evaluateCaseReadiness, type ReadinessSourceSnapshot } from './data';
import {
  buildStubPath,
  DEFAULT_ISOLATION_FIELDS,
  defaultScenarios,
  jsonShapeSignature,
  normalizeBlueprint,
  normalizeDoubleConfig,
  normalizeHosts,
  normalizeIsolationFields,
  resolveBlueprintEnv,
} from './isolation';

const baseSources: ReadinessSourceSnapshot = {
  policy: 'allow',
  envKeys: [],
  hasDataset: false,
  datasetFields: [],
  resources: {},
  fixtures: {},
};

describe('dependency isolation domain helpers', () => {
  it('normalizes hosts and rejects unsafe values', () => {
    expect(
      normalizeHosts([
        'API.WEIXIN.QQ.COM',
        'https://sms.example.com/send',
        'smtp.example.com:465',
        'localhost',
        '127.0.0.1',
        'bad host',
        'api.weixin.qq.com',
      ]),
    ).toEqual(['api.weixin.qq.com', 'sms.example.com', 'smtp.example.com']);
    expect(normalizeHosts('a.example.com, b.example.com')).toEqual([
      'a.example.com',
      'b.example.com',
    ]);
  });

  it('normalizes double config with bounded scenarios', () => {
    const config = normalizeDoubleConfig({
      defaultCode: '654321',
      upstream: 'https://api.example.com/',
      record: true,
      scenarios: [
        {
          name: '触发限流',
          fault: 'rate_limit',
          when: { contains: 'rate-limit-me' },
          delayMs: 999999,
          times: 2,
        },
        { id: 'slow', name: '超时', fault: 'timeout', delayMs: 120, status: 999 },
        'garbage',
        { name: '带响应体', status: 201, headers: { 'x-trace': '1', bad: {} }, body: { ok: true } },
      ],
      users: [
        { jsCode: 'code-1', openid: 'openid-1' },
        { jsCode: '', openid: 'x' },
      ],
    });
    expect(config.defaultCode).toBe('654321');
    expect(config.upstream).toBe('https://api.example.com');
    expect(config.record).toBe(true);
    expect(config.scenarios).toHaveLength(3);
    expect(config.scenarios[0]).toMatchObject({
      name: '触发限流',
      fault: 'rate_limit',
      delayMs: 60000,
      when: { contains: 'rate-limit-me' },
      times: 2,
    });
    expect(config.scenarios[1]).toMatchObject({ id: 'slow', delayMs: 120, status: 599 });
    expect(config.scenarios[2]).toMatchObject({
      status: 201,
      headers: { 'x-trace': '1' },
      body: { ok: true },
    });
    expect(config.users).toEqual([{ jsCode: 'code-1', openid: 'openid-1' }]);
  });

  it('falls back to a default success scenario', () => {
    const config = normalizeDoubleConfig(undefined);
    expect(config.scenarios).toEqual(defaultScenarios());
  });

  it('validates managed blueprints and resolves placeholders', () => {
    const { blueprint, issues } = normalizeBlueprint({
      sut: {
        image: 'node:22-alpine',
        command: ['node', 'server.js'],
        env: {
          DATABASE_URL: '${infra.postgres.url}',
          API_BASE: '${gateway.proxyUrl}',
          UNKNOWN: '${infra.missing.value}',
        },
        port: 3000,
        healthPath: '/health',
        startTimeoutSec: 9999,
        volumes: [{ hostPath: 'relative', containerPath: '/app' }],
      },
      infra: ['postgres', 'redis', 'mysql'],
    });
    expect(issues).toEqual([
      'sut.volumes 的 hostPath / containerPath 必须是绝对路径',
      '不支持的托管基础设施：mysql（可选 postgres / redis / minio）',
    ]);
    expect(blueprint.sut).toMatchObject({
      image: 'node:22-alpine',
      port: 3000,
      healthPath: '/health',
      startTimeoutSec: 600,
    });
    expect(blueprint.infra).toEqual(['postgres', 'redis']);
    const env = resolveBlueprintEnv(blueprint.sut?.env ?? {}, {
      infra: { postgres: { url: 'postgres://u:p@db:5432/app' } },
      gateway: { proxyUrl: 'http://172.18.0.2:8080' },
    });
    expect(env.DATABASE_URL).toBe('postgres://u:p@db:5432/app');
    expect(env.API_BASE).toBe('http://172.18.0.2:8080');
    expect(env.UNKNOWN).toBe('${infra.missing.value}');

    expect(normalizeBlueprint({ sut: { image: 'bad image' } }).issues).toEqual([
      'sut.image 必须是合法的容器镜像名，例如 node:22-alpine',
    ]);
  });

  it('normalizes isolation fields with compatibility defaults', () => {
    expect(normalizeIsolationFields({})).toEqual(DEFAULT_ISOLATION_FIELDS);
    expect(
      normalizeIsolationFields({ kind: 'managed', isolation: 'shared', doubles: ['a', 'a', 3] }),
    ).toMatchObject({ kind: 'managed', isolation: 'ephemeral', doubles: ['a'] });
    expect(normalizeIsolationFields({ kind: 'attached', isolation: 'hermetic' })).toMatchObject({
      kind: 'attached',
      isolation: 'shared',
    });
    expect(buildStubPath('p1', 'sms')).toBe('/api/stub/p1/sms');
  });

  it('computes structural signatures for drift detection', () => {
    const a = jsonShapeSignature({ code: 0, data: { openid: 'x', tags: ['p', 'q'] } });
    const b = jsonShapeSignature({ data: { tags: ['a'], openid: 'y' }, code: 1 });
    const c = jsonShapeSignature({ code: 0, data: { openid: 'x', extra: true } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(jsonShapeSignature([{ a: 1 }, { b: 2 }])).toBe('[{a:number}|{b:number}]');
  });

  it('evaluates double bindings in readiness', () => {
    const input = {
      id: 'case-1',
      variables: [
        { name: 'smsCode', binding: { type: 'double' as const, double: 'sms', field: 'code' } },
      ],
      dataRequirements: [{ variable: 'smsCode', description: '短信验证码', required: true }],
    };
    const missing = evaluateCaseReadiness(input, { ...baseSources, doubles: {} });
    expect(missing.readiness).toBe('blocked');
    expect(missing.requirements[0]).toMatchObject({
      status: 'source_missing',
      code: 'double_unavailable',
    });
    const draft = evaluateCaseReadiness(input, {
      ...baseSources,
      doubles: { sms: { status: 'draft' } },
    });
    expect(draft.requirements[0]).toMatchObject({
      status: 'source_missing',
      code: 'double_not_approved',
    });
    const ok = evaluateCaseReadiness(input, {
      ...baseSources,
      doubles: { sms: { status: 'approved' } },
    });
    expect(ok.readiness).toBe('ready');
    expect(ok.requirements[0]).toMatchObject({
      status: 'resolvable_runtime',
      provider: { type: 'double', key: 'sms' },
    });
  });
});

import { describe, expect, it } from 'vitest';
import { generateFixtureManagedEnvironment } from './fixture';
import { buildManagedEnvironmentMessages, PROMPT_VERSIONS } from './prompts';

describe('managed environment AI generation', () => {
  it('builds a prompt with required blueprint fields and placeholders', () => {
    expect(PROMPT_VERSIONS.managedEnvironment).toBe('v1');
    const messages = buildManagedEnvironmentMessages({
      project: { name: 'member-manager', description: 'Java Spring service' },
      sourceFiles: [{ path: 'pom.xml', content: '<project></project>' }],
      prompt: '使用 PostgreSQL 与 Redis',
      locale: 'en-US',
    });
    const system = messages[0]?.content ?? '';
    expect(system).toContain('blueprint.sut.image');
    expect(system).toContain('blueprint.sut.port');
    expect(system).toContain('${infra.postgres.url}');
    expect(system).toContain('${infra.redis.url}');
    expect(system).toContain('"isolation": "ephemeral" | "hermetic"');
    expect(system).toContain('Output language: English');
    expect(messages[1]?.content).toContain('member-manager');
  });

  it('infers a fallback environment for a Node.js project from source files', () => {
    const draft = generateFixtureManagedEnvironment({
      project: { name: 'order-api' },
      sourceFiles: [
        {
          path: 'package.json',
          content: JSON.stringify({
            dependencies: { express: '^5.0.0', pg: '^8.0.0', ioredis: '^5.0.0' },
          }),
        },
        {
          path: 'src/app.ts',
          content: "app.get('/health', handler); app.get('/orders', handler);",
        },
      ],
      locale: 'zh-CN',
    });
    expect(draft.name).toBe('order-api 托管环境');
    expect(draft.isolation).toBe('ephemeral');
    expect(draft.blueprint?.sut).toMatchObject({
      image: 'node:22-alpine',
      port: 3000,
      healthPath: '/health',
    });
    expect(draft.blueprint?.infra).toEqual(['postgres', 'redis']);
    expect(draft.blueprint?.sut?.env).toMatchObject({
      DATABASE_URL: '${infra.postgres.url}',
      REDIS_URL: '${infra.redis.url}',
    });
    expect(draft.dataPolicy).toMatchObject({ provisioningMode: 'allow', allowSeedScripts: false });
  });

  it('honors explicit prompt hints for image, port, isolation and command', () => {
    const draft = generateFixtureManagedEnvironment({
      project: { name: 'member-manager' },
      sourceFiles: [{ path: 'pom.xml', content: '<project/>' }],
      prompt:
        '镜像 registry.example.com/member:test 端口 3001 启动命令 java -jar app.jar 健康检查 /actuator/health 封闭网络',
      locale: 'en-US',
    });
    expect(draft.name).toBe('member-manager managed environment');
    expect(draft.isolation).toBe('hermetic');
    expect(draft.blueprint?.sut).toMatchObject({
      image: 'registry.example.com/member:test',
      port: 3001,
      healthPath: '/actuator/health',
      command: ['java', '-jar', 'app.jar'],
    });
  });
});

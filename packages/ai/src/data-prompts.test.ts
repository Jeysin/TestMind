import { describe, expect, it } from 'vitest';
import { type SystemContext } from './context';
import { generateFixtureDataFixtures } from './fixture';
import { buildApiCasesMessages, buildDataFixturesMessages, PROMPT_VERSIONS } from './prompts';

describe('test data prompts', () => {
  it('includes dataRequirements and dataContext in api case prompts', () => {
    const context: SystemContext = {
      title: 'demo',
      version: '1',
      summary: 'demo api',
      riskProfile: { high: 1, medium: 0, low: 0 },
      flows: [],
      schemas: {},
      endpoints: [
        {
          method: 'GET',
          path: '/members/{memberId}',
          summary: 'query member',
          tags: [],
          riskLevel: 'high',
          requiresAuth: true,
          successCode: 200,
        },
      ],
    };
    const messages = buildApiCasesMessages(context, {
      dataContext: {
        envVariables: ['BASE'],
        resources: [{ name: 'validMemberId', description: '有效会员', type: 'sql' }],
      },
    });
    expect(messages[0].content).toContain('dataRequirements');
    expect(messages[0].content).toContain('__run_suffix');
    expect(messages[1].content).toContain('validMemberId');
  });

  it('builds data fixture prompts with strict endpoint rules', () => {
    const messages = buildDataFixturesMessages({
      requirement: { variable: 'memberId', description: '有效会员' },
      cases: [{ id: 'c1', name: '查询会员' }],
      endpoints: [
        { method: 'POST', path: '/members', successCode: 201 },
        { method: 'DELETE', path: '/members/{id}', successCode: 200 },
      ],
      resources: [],
      existingFixtures: [],
    });
    expect(PROMPT_VERSIONS.dataFixtures).toBe('v1');
    expect(messages[0].content).toContain('"unresolved"');
    expect(messages[0].content).toContain('Never invent endpoints');
    expect(messages[1].content).toContain('/members');
  });

  it('provides a deterministic fixture fallback using only model endpoints', () => {
    const result = generateFixtureDataFixtures({
      schemas: {},
      endpoints: [
        {
          method: 'POST',
          path: '/members',
          successCode: 201,
          requestSchema: {
            type: 'object',
            properties: {
              phone: { type: 'string', example: '13800000000' },
              name: { type: 'string', example: 'demo' },
            },
          },
          responseSchema: {
            type: 'object',
            properties: { id: { type: 'string' } },
          },
        },
        { method: 'DELETE', path: '/members/{id}', successCode: 204 },
      ],
      requirement: { variable: 'memberId', entity: 'member' },
      caseId: 'case-1',
    });
    expect(result.fixtures).toHaveLength(1);
    const fixture = result.fixtures[0] as {
      setupSteps: Array<{
        path: string;
        extractions: Array<{ name: string }>;
        request: { body: Record<string, string> };
      }>;
      teardownSteps: Array<{ path: string; request: { pathParams: Record<string, string> } }>;
      provides: string[];
    };
    expect(fixture.setupSteps[0].path).toBe('/members');
    expect(fixture.setupSteps[0].extractions[0].name).toBe('memberId');
    expect(fixture.setupSteps[0].request.body.phone).toContain('{{__run_suffix}}');
    expect(fixture.teardownSteps[0].path).toBe('/members/{id}');
    expect(fixture.provides).toEqual(['memberId']);

    const unresolved = generateFixtureDataFixtures({
      endpoints: [{ method: 'GET', path: '/members' }],
      requirement: { variable: 'memberId' },
    });
    expect(unresolved.fixtures).toHaveLength(0);
    expect(unresolved.unresolved[0].variable).toBe('memberId');
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseOpenApiDocument } from '@testmind/core';
import { describe, expect, it } from 'vitest';
import { buildSystemContext } from './context';
import {
  buildApiCasesMessages,
  buildTestPlanMessages,
  buildTestPlanRevisionMessages,
  PROMPT_VERSIONS,
} from './prompts';
import type { SystemModelLike } from './types';

function loadModel(): SystemModelLike {
  const spec = readFileSync(
    resolve(__dirname, '../../../examples/sample-openapi/todo-api.yaml'),
    'utf8',
  );
  const parsed = parseOpenApiDocument(spec);
  return {
    title: parsed.title,
    version: parsed.version,
    summary: parsed.summary,
    riskProfile: parsed.riskProfile,
    schemas: parsed.schemas,
    endpoints: parsed.endpoints.map((endpoint) => ({
      ...endpoint,
      parameters: endpoint.parameters,
    })),
    flows: parsed.flows,
  };
}

describe('ContextBuilder and prompts', () => {
  it('trims endpoints and keeps referenced schemas', () => {
    const model = loadModel();
    const context = buildSystemContext(model, { endpointRefs: ['POST /todos'] });
    expect(context.endpoints).toHaveLength(1);
    expect(context.endpoints[0].path).toBe('/todos');
    expect(Object.keys(context.schemas)).toContain('TodoInput');
    expect(context.flows.every((flow) => flow.endpointRefs.includes('POST /todos'))).toBe(true);
  });

  it('respects endpoint limits', () => {
    const context = buildSystemContext(loadModel(), { maxEndpoints: 2 });
    expect(context.endpoints).toHaveLength(2);
  });

  it('compact mode includes the complete endpoint catalog without heavy schemas', () => {
    const base = loadModel();
    const model: SystemModelLike = {
      ...base,
      schemas: {
        LoginRequest: { type: 'object' },
        ...base.schemas,
      },
      endpoints: Array.from({ length: 75 }, (_, index) => ({
        ...base.endpoints[0],
        operationId: `op-${index}`,
        path: index === 74 ? '/auth/login' : `/items/${index}`,
        summary: index === 74 ? 'User login' : `Item ${index}`,
        requestSchema: { $ref: '#/components/schemas/LoginRequest' },
      })),
    };
    const trimmed = buildSystemContext(model);
    expect(trimmed.endpoints).toHaveLength(60);
    expect(trimmed.endpoints.some((endpoint) => endpoint.path === '/auth/login')).toBe(false);

    const compact = buildSystemContext(model, { compact: true });
    expect(compact.endpoints).toHaveLength(75);
    expect(compact.endpoints.some((endpoint) => endpoint.path === '/auth/login')).toBe(true);
    expect(compact.schemas).toEqual({});
    expect(compact.endpoints[0]?.requestSchema).toBeUndefined();
    expect(compact.endpoints[0]?.parameters).toBeUndefined();
  });

  it('builds versioned prompt messages with structured JSON instructions', () => {
    const context = buildSystemContext(loadModel());
    const planMessages = buildTestPlanMessages(context);
    expect(planMessages[0].role).toBe('system');
    expect(planMessages[0].content).toContain('"passCriteria"');
    expect(planMessages[0].content).toContain(
      'Do NOT restate or describe numeric pass criteria thresholds',
    );
    expect(planMessages[0].content).toContain('"minPassRate": 1');
    expect(planMessages[0].content).toContain('controlled by system policy');
    const caseMessages = buildApiCasesMessages(context, {
      existingSignatures: ['GET /todos::positive'],
    });
    expect(caseMessages[0].content).toContain('"assertions"');
    expect(caseMessages[0].content).toContain('generate at least one case for EVERY endpoint');
    expect(caseMessages[1].content).toContain('existingSignatures');
    expect(PROMPT_VERSIONS.testPlan).toBe('v6');
    expect(PROMPT_VERSIONS.apiCases).toBe('v4');
  });

  it('builds revision messages with current plan and user feedback', () => {
    const context = buildSystemContext(loadModel());
    const messages = buildTestPlanRevisionMessages(context, {
      currentPlan: { name: 'Old plan', scope: { endpoints: ['GET /todos'], excluded: [] } },
      prompt: '缩小范围到 GET /todos',
    });
    expect(messages[0].content).toContain('Revise an existing');
    expect(messages[0].content).toContain(
      'complete endpoint catalog of this model snapshot, not a truncated sample',
    );
    expect(messages[0].content).toContain('Do not claim an endpoint is missing');
    expect(messages[0].content).toContain('Never write a changelog, revision history');
    expect(messages[0].content).toContain(
      'ALWAYS rewrite summary, strategy.approach and strategy.notes',
    );
    expect(messages[0].content).toContain(
      'Do NOT restate or describe numeric pass criteria thresholds',
    );
    expect(messages[0].content).toContain('copy currentPlan.passCriteria unchanged');
    expect(messages[1].content).toContain('currentPlan');
    expect(messages[1].content).toContain('缩小范围到 GET /todos');
  });

  it('omits the historical summary from the revision prompt payload', () => {
    const context = buildSystemContext(loadModel());
    const messages = buildTestPlanRevisionMessages(context, {
      currentPlan: {
        name: 'Old plan',
        scope: { endpoints: ['GET /todos'], excluded: [] },
        summary: '本计划在原有基础上新增登录接口，依据修改意见调整。',
      },
      prompt: '补充登录接口',
    });
    const payload = JSON.parse(messages[1].content);
    expect(payload.currentPlan.name).toBe('Old plan');
    expect(payload.currentPlan.summary).toBeUndefined();
    expect(messages[1].content).not.toContain('本计划在原有基础上新增登录接口');
  });

  it('passes optional user prompt guidance into messages', () => {
    const context = buildSystemContext(loadModel());
    const planPrompt = buildTestPlanMessages(context, { prompt: '重点覆盖下单与支付接口' });
    expect(planPrompt[0].content).toContain('userPrompt');
    expect(planPrompt[1].content).toContain('重点覆盖下单与支付接口');
    const casePrompt = buildApiCasesMessages(context, { prompt: '补充幂等场景' });
    expect(casePrompt[1].content).toContain('补充幂等场景');
    const noPrompt = buildTestPlanMessages(context);
    expect(noPrompt[1].content).not.toContain('userPrompt');
  });
});

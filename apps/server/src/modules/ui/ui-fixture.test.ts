import { validateUiCaseDefinition } from '@testmind/runner-ui-web';
import { describe, expect, it } from 'vitest';
import { buildFixtureUiCases, normalizeAiUiCase, type UiModelLike } from './ui-fixture';
import { normalizeUiHealResponse } from './ui-heal-ai';

const model: UiModelLike = {
  title: 'Todo API',
  version: 2,
  endpoints: [
    { method: 'POST', path: '/auth/login', requiresAuth: false },
    { method: 'GET', path: '/todos', requiresAuth: true },
    { method: 'POST', path: '/todos', requiresAuth: true },
    { method: 'DELETE', path: '/todos/{id}', requiresAuth: true },
  ],
  flows: [{ name: '待办管理', endpointRefs: ['GET /todos', 'POST /todos'] }],
};

describe('ui fixture generation', () => {
  it('builds valid login / CRUD / critical path cases with semantic locators only', () => {
    const drafts = buildFixtureUiCases(model);
    expect(drafts.map((item) => item.scenario)).toEqual(['login', 'crud', 'critical_path']);
    for (const draft of drafts) {
      expect(draft.source).toBe('fixture');
      const validation = validateUiCaseDefinition(draft);
      expect(validation.valid).toBe(true);
      for (const step of draft.steps) {
        if (step.target) expect(step.target.strategy).not.toBe('css');
      }
      expect(draft.steps.some((step) => step.action.startsWith('assert'))).toBe(true);
    }
    const crud = drafts.find((item) => item.scenario === 'crud');
    expect(crud?.steps.map((step) => step.action)).toContain('assertHidden');
    expect(crud?.rationale).toContain('Todo API');
  });

  it('localizes readable text for English while keeping UI locators unchanged', () => {
    const zh = buildFixtureUiCases(model, 'zh-CN');
    const en = buildFixtureUiCases(model, 'en-US');
    expect(zh[0]?.name).toBe('登录核心流程');
    expect(en[0]?.name).toBe('Core Login Flow');
    expect(en[0]?.steps[1]?.description).toBe('Fill in email');
    expect(en[0]?.steps[1]?.target).toEqual(zh[0]?.steps[1]?.target);
    expect(en[1]?.steps.map((step) => step.target)).toEqual(
      zh[1]?.steps.map((step) => step.target),
    );
  });

  it('normalizes valid AI drafts and rejects css / no-assertion / invalid drafts', () => {
    const valid = normalizeAiUiCase({
      name: '登录并创建待办',
      description: 'AI 生成',
      path: '/login',
      scenario: 'login',
      steps: [
        { action: 'goto', path: '/login' },
        {
          action: 'fill',
          target: { strategy: 'label', value: '邮箱' },
          value: '{{email}}',
        },
        {
          action: 'click',
          target: { strategy: 'role', role: 'button', name: '登录' },
        },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办事项' },
          expected: '待办事项',
        },
      ],
      variables: { email: 'demo@example.com' },
      confidence: 0.9,
    });
    expect(valid).not.toBeNull();
    expect(valid?.source).toBe('ai');
    expect(valid?.steps).toHaveLength(4);

    const cssDraft = normalizeAiUiCase({
      name: 'css 用例',
      steps: [
        { action: 'click', target: { strategy: 'css', value: '#login' } },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办' },
          expected: '待办',
        },
      ],
    });
    expect(cssDraft).toBeNull();

    const noAssertion = normalizeAiUiCase({
      name: '无断言',
      steps: [{ action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } }],
    });
    expect(noAssertion).toBeNull();

    expect(normalizeAiUiCase({ name: '', steps: [] })).toBeNull();
  });
});

describe('ui heal AI normalization', () => {
  it('filters css candidates, sorts by confidence and keeps guardrail flags', () => {
    const response = normalizeUiHealResponse(
      {
        candidates: [
          { locator: { strategy: 'css', value: '#login' }, confidence: 0.99, reason: 'css' },
          {
            locator: { strategy: 'role', role: 'button', name: '登录系统' },
            confidence: 0.62,
            reason: '按钮改名',
          },
          {
            locator: { strategy: 'label', value: '电子邮箱' },
            confidence: 0.91,
          },
        ],
        requiresAssertionChange: true,
        requiresStepChange: false,
        note: '页面标题变化',
      },
      { provider: 'deepseek', model: 'deepseek-chat', promptVersion: 'v1' },
    );
    expect(response.candidates).toHaveLength(2);
    expect(response.candidates[0]?.locator.strategy).toBe('label');
    expect(response.candidates[0]?.confidence).toBe(0.91);
    expect(response.candidates[1]?.locator.role).toBe('button');
    expect(response.requiresAssertionChange).toBe(true);
    expect(response.requiresStepChange).toBe(false);
    expect(response.note).toBe('页面标题变化');
    expect(response.provider).toBe('deepseek');
    expect(response.promptVersion).toBe('v1');
  });
});

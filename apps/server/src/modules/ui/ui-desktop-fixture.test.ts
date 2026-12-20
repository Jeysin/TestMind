import { validateUiCaseDefinition } from '@testmind/runner-ui-web';
import { describe, expect, it } from 'vitest';
import { buildFixtureDesktopCases, normalizeAiDesktopUiCase } from './ui-desktop-fixture';
import type { UiModelLike } from './ui-fixture';
import { normalizeDesktopUiHealResponse } from './ui-heal-ai';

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

describe('desktop UI fixture generation', () => {
  it('builds valid Electron fixture cases with semantic locators and multi-window steps', () => {
    const drafts = buildFixtureDesktopCases('electron', model);
    expect(drafts.map((item) => item.scenario)).toEqual(['login', 'crud', 'smoke']);
    for (const draft of drafts) {
      expect(draft.platform).toBe('electron');
      expect(draft.source).toBe('fixture');
      expect(validateUiCaseDefinition(draft).valid).toBe(true);
      expect(draft.steps.some((step) => step.action.startsWith('assert'))).toBe(true);
      for (const step of draft.steps) {
        expect(step.action).not.toBe('goto');
        expect(step.action).not.toBe('assertUrl');
        if (step.target) expect(step.target.strategy).not.toBe('css');
      }
    }
    const multiWindow = drafts.find((item) => item.scenario === 'smoke');
    expect(multiWindow?.steps.some((step) => step.action === 'switchWindow')).toBe(true);
    expect(multiWindow?.steps.some((step) => step.action === 'assertWindow')).toBe(true);
    expect(drafts[0]?.rationale).toContain('Todo API');
  });

  it('builds valid Windows fixture cases with UIA control-tree locators', () => {
    const drafts = buildFixtureDesktopCases('windows', model);
    expect(drafts).toHaveLength(3);
    for (const draft of drafts) {
      expect(draft.platform).toBe('windows');
      expect(validateUiCaseDefinition(draft).valid).toBe(true);
      for (const step of draft.steps) {
        if (step.target) {
          expect(['role', 'name', 'automationId', 'text']).toContain(step.target.strategy);
        }
      }
    }
    const crud = drafts.find((item) => item.scenario === 'crud');
    expect(crud?.steps.map((step) => step.action)).toContain('assertHidden');
    expect(crud?.steps.some((step) => step.target?.role === 'edit')).toBe(true);
    const multiWindow = drafts.find((item) => item.scenario === 'smoke');
    expect(multiWindow?.steps.some((step) => step.action === 'switchWindow')).toBe(true);
  });

  it('normalizes valid AI desktop drafts and rejects web-only actions / css / no assertions', () => {
    const valid = normalizeAiDesktopUiCase(
      {
        name: 'Windows 登录并新增待办',
        description: 'AI 生成',
        path: 'SampleWindowsApp.exe',
        scenario: 'crud',
        steps: [
          {
            action: 'fill',
            target: { strategy: 'role', role: 'edit', name: '邮箱' },
            value: '{{email}}',
          },
          {
            action: 'fill',
            target: { strategy: 'automationId', value: 'passwordInput' },
            value: '{{password}}',
          },
          { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
          {
            action: 'assertText',
            target: { strategy: 'role', role: 'text', name: '待办事项' },
            expected: '待办事项',
          },
          { action: 'switchWindow', value: '待办详情' },
          { action: 'assertWindow', expected: '待办详情' },
        ],
        variables: { email: 'demo@example.com' },
        confidence: 0.9,
      },
      'windows',
    );
    expect(valid).not.toBeNull();
    expect(valid?.platform).toBe('windows');
    expect(valid?.source).toBe('ai');
    expect(valid?.steps).toHaveLength(6);
    expect(valid?.tags).toContain('windows');

    expect(
      normalizeAiDesktopUiCase(
        {
          name: '含 goto',
          steps: [
            { action: 'goto', path: '/login' },
            {
              action: 'assertText',
              target: { strategy: 'role', role: 'text', name: '待办' },
              expected: '待办',
            },
          ],
        },
        'electron',
      ),
    ).toBeNull();

    expect(
      normalizeAiDesktopUiCase(
        {
          name: 'css',
          steps: [
            { action: 'click', target: { strategy: 'css', value: '#login' } },
            {
              action: 'assertText',
              target: { strategy: 'role', role: 'text', name: '待办' },
              expected: '待办',
            },
          ],
        },
        'windows',
      ),
    ).toBeNull();

    expect(
      normalizeAiDesktopUiCase(
        {
          name: '无断言',
          steps: [{ action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } }],
        },
        'electron',
      ),
    ).toBeNull();

    // Electron does not allow Windows-only automationId locators.
    expect(
      normalizeAiDesktopUiCase(
        {
          name: 'electron 用 automationId',
          steps: [
            { action: 'click', target: { strategy: 'automationId', value: 'loginButton' } },
            {
              action: 'assertText',
              target: { strategy: 'role', role: 'heading', name: '待办' },
              expected: '待办',
            },
          ],
        },
        'electron',
      ),
    ).toBeNull();
  });
});

describe('desktop heal AI normalization', () => {
  it('allows UIA locators for Windows and filters css candidates', () => {
    const response = normalizeDesktopUiHealResponse(
      {
        candidates: [
          { locator: { strategy: 'css', value: '#login' }, confidence: 0.99 },
          {
            locator: { strategy: 'automationId', value: 'loginButton' },
            confidence: 0.88,
            reason: 'automationId 稳定',
          },
          {
            locator: { strategy: 'role', role: 'button', name: '登录系统' },
            confidence: 0.81,
            reason: '控件改名',
          },
        ],
        requiresAssertionChange: false,
        requiresStepChange: false,
        note: '控件改名',
      },
      { provider: 'deepseek', model: 'deepseek-chat', promptVersion: 'v1' },
      'windows',
    );
    expect(response.candidates).toHaveLength(2);
    expect(response.candidates[0]?.locator).toEqual({
      strategy: 'automationId',
      value: 'loginButton',
    });
    expect(response.candidates[1]?.locator.name).toBe('登录系统');
  });

  it('keeps Electron heal candidates limited to Web semantic locators', () => {
    const response = normalizeDesktopUiHealResponse(
      {
        candidates: [
          {
            locator: { strategy: 'automationId', value: 'loginButton' },
            confidence: 0.95,
          },
          { locator: { strategy: 'label', value: '电子邮箱' }, confidence: 0.9 },
        ],
      },
      { provider: 'deepseek', model: 'deepseek-chat' },
      'electron',
    );
    expect(response.candidates).toHaveLength(1);
    expect(response.candidates[0]?.locator).toEqual({ strategy: 'label', value: '电子邮箱' });
  });
});

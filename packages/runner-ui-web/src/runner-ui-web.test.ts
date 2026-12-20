import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLayer1Candidates,
  deriveFallbackLocators,
  describeLocator,
  diceSimilarity,
  findAriaCandidates,
  normalizeUiLocator,
  parseAriaSnapshot,
  renderUiTemplate,
  validateUiCaseDefinition,
} from './locator';
import { executeUiCase } from './runner';
import type { UiCaseDefinition, UiHealAiProvider } from './types';

const dataUrl = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'testmind-ui-web-'));
}

describe('locator helpers', () => {
  it('computes bigram similarity for Chinese labels', () => {
    expect(diceSimilarity('登录', '登录')).toBe(1);
    expect(diceSimilarity('登录', '登录系统')).toBeCloseTo(0.5, 5);
    expect(diceSimilarity('邮箱', '电子邮箱')).toBeCloseTo(0.5, 5);
    expect(diceSimilarity('待办事项', '待办事项列表')).toBeCloseTo(0.75, 5);
    expect(diceSimilarity('登录', '进入系统')).toBe(0);
  });

  it('derives semantic fallback locators', () => {
    const fallbacks = deriveFallbackLocators({ strategy: 'label', value: '邮箱' });
    expect(fallbacks.map((item) => item.strategy)).toEqual(['placeholder', 'role']);
    const roleFallback = deriveFallbackLocators({
      strategy: 'role',
      role: 'button',
      name: '登录',
    });
    expect(roleFallback[0]).toEqual({
      strategy: 'role',
      role: 'link',
      name: '登录',
      exact: true,
    });
  });

  it('builds layer-1 candidate order: target -> explicit fallbacks -> derived', () => {
    const candidates = buildLayer1Candidates({
      action: 'click',
      target: { strategy: 'testid', value: 'login-submit' },
      fallbacks: [{ strategy: 'role', role: 'button', name: '登录' }],
    });
    expect(candidates[0]).toEqual({ strategy: 'testid', value: 'login-submit' });
    expect(candidates[1]).toEqual({ strategy: 'role', role: 'button', name: '登录' });
    expect(candidates.length).toBe(2);
  });

  it('parses Playwright aria snapshots and extracts layer-2 candidates', () => {
    const snapshot = [
      '- heading "待办事项列表" [level=1]',
      '- textbox "电子邮箱"',
      '- button "登录系统"',
      '- list:',
      '  - listitem:',
      '    - text: 学习 TestMind',
      '    - button "完成 学习 TestMind"',
    ].join('\n');
    const nodes = parseAriaSnapshot(snapshot);
    expect(nodes.find((node) => node.role === 'heading')).toMatchObject({
      name: '待办事项列表',
      level: 1,
    });
    expect(nodes.some((node) => node.role === 'text' && node.name === '学习 TestMind')).toBe(true);

    const buttonCandidates = findAriaCandidates(
      {
        action: 'click',
        target: { strategy: 'role', role: 'button', name: '登录' },
      },
      snapshot,
    );
    expect(buttonCandidates[0]?.locator).toEqual({
      strategy: 'role',
      role: 'button',
      name: '登录系统',
      exact: true,
    });

    const labelCandidates = findAriaCandidates(
      {
        action: 'fill',
        target: { strategy: 'label', value: '邮箱' },
      },
      snapshot,
    );
    expect(labelCandidates[0]?.locator.role).toBe('textbox');
    expect(labelCandidates[0]?.locator.name).toBe('电子邮箱');
  });

  it('sanitizes untrusted locators and drops css by default', () => {
    expect(
      normalizeUiLocator({ strategy: 'css', value: '#login' }, { allowCss: false }),
    ).toBeNull();
    expect(normalizeUiLocator({ strategy: 'role', role: 'button', name: '登录' })).toEqual({
      strategy: 'role',
      role: 'button',
      name: '登录',
    });
    expect(normalizeUiLocator({ strategy: 'role' })).toBeNull();
  });

  it('validates UI case definitions and renders templates', () => {
    const valid = validateUiCaseDefinition({
      name: '登录',
      platform: 'web',
      steps: [
        { action: 'goto', path: '/login' },
        { action: 'fill', target: { strategy: 'label', value: '邮箱' }, value: '{{email}}' },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办' },
          expected: '待办',
        },
      ],
    });
    expect(valid.valid).toBe(true);
    expect(valid.errors).toEqual([]);
    expect(renderUiTemplate('{{email}}', { email: 'demo@example.com' })).toBe('demo@example.com');
    const invalid = validateUiCaseDefinition({
      name: '',
      platform: 'web',
      steps: [{ action: 'fill', target: { strategy: 'label', value: '邮箱' } }],
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThan(0);
    expect(describeLocator({ strategy: 'role', role: 'button', name: '登录' })).toContain('button');
  });
});

const browserAvailable = existsSync(chromium.executablePath());

describe.skipIf(!browserAvailable)('executeUiCase with Playwright', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  const baseCase = (steps: UiCaseDefinition['steps'], path = '/login'): UiCaseDefinition => ({
    name: 'test-case',
    platform: 'web',
    path,
    steps,
  });

  it('executes a normal flow and produces trace + screenshot artifacts', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body>
      <h1>待办事项</h1>
      <label for="email">邮箱</label><input id="email" />
      <button onclick="document.getElementById('out').textContent='已登录'">登录</button>
      <div id="out" data-testid="out"></div>
    </body></html>`;
    const result = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        { action: 'fill', target: { strategy: 'label', value: '邮箱' }, value: 'demo@example.com' },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
        { action: 'assertText', target: { strategy: 'testid', value: 'out' }, expected: '已登录' },
      ]),
      { baseUrl: 'http://127.0.0.1:1', artifactsDir: dir, trace: true, recordVideo: false },
    );
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(false);
    expect(result.steps.every((step) => step.status === 'passed')).toBe(true);
    expect(result.artifacts.some((item) => item.name === 'trace.zip')).toBe(true);
    expect(result.artifacts.some((item) => item.name === 'final.png')).toBe(true);
  }, 60_000);

  it('heals through layer 1 explicit fallback locator', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body>
      <button onclick="document.getElementById('out').textContent='ok'">登录</button>
      <div id="out"></div>
    </body></html>`;
    const result = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        {
          action: 'click',
          target: { strategy: 'testid', value: 'missing-submit' },
          fallbacks: [{ strategy: 'role', role: 'button', name: '登录' }],
        },
        { action: 'assertText', target: { strategy: 'css', value: '#out' }, expected: 'ok' },
      ]),
      { baseUrl: 'http://127.0.0.1:1', artifactsDir: dir, trace: false, recordVideo: false },
    );
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const heal = result.healRecords.find((record) => record.status === 'healed');
    expect(heal?.layer).toBe(1);
    expect(heal?.newLocator).toEqual({ strategy: 'role', role: 'button', name: '登录' });
    expect(result.steps[1]?.healLayer).toBe(1);
  }, 60_000);

  it('heals through layer 2 aria-tree re-extraction when button and label are renamed', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body>
      <h1>待办事项列表</h1>
      <label for="email">电子邮箱</label><input id="email" />
      <button onclick="document.getElementById('out').textContent='已登录'">登录系统</button>
      <div id="out" data-testid="out"></div>
    </body></html>`;
    const result = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        { action: 'fill', target: { strategy: 'label', value: '邮箱' }, value: 'demo@example.com' },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办事项' },
          expected: '待办事项列表',
        },
        { action: 'assertText', target: { strategy: 'testid', value: 'out' }, expected: '已登录' },
      ]),
      { baseUrl: 'http://127.0.0.1:1', artifactsDir: dir, trace: false, recordVideo: false },
    );
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const healed = result.healRecords.filter((record) => record.status === 'healed');
    expect(healed.length).toBeGreaterThanOrEqual(3);
    expect(healed.every((record) => record.layer === 2)).toBe(true);
    expect(healed[0]?.newLocator?.name).toBe('电子邮箱');
    expect(healed[1]?.newLocator?.name).toBe('登录系统');
    expect(healed[2]?.newLocator?.name).toBe('待办事项列表');
    expect(healed[0]?.snapshotPath).toBeTruthy();
    expect(healed[0]?.verification?.actionSucceeded).toBe(true);
  }, 60_000);

  it('heals through layer 3 AI candidate with real-page verification', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body>
      <a href="#" role="link" onclick="event.preventDefault();document.getElementById('out').textContent='已进入'">进入系统</a>
      <div id="out" data-testid="out"></div>
    </body></html>`;
    const aiHeal: UiHealAiProvider = async (request) => {
      expect(request.ariaSnapshot).toContain('进入系统');
      expect(request.previousAttempts.some((item) => item.layer === 1)).toBe(true);
      return {
        candidates: [
          {
            locator: { strategy: 'role', role: 'link', name: '进入系统' },
            confidence: 0.93,
            reason: '登录入口改为链接',
          },
        ],
        provider: 'fake-ai',
        model: 'fake-model',
        promptVersion: 'v1',
      };
    };
    const result = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        {
          action: 'click',
          description: '点击登录按钮进入系统',
          target: { strategy: 'role', role: 'button', name: '登录' },
        },
        { action: 'assertText', target: { strategy: 'testid', value: 'out' }, expected: '已进入' },
      ]),
      {
        baseUrl: 'http://127.0.0.1:1',
        artifactsDir: dir,
        trace: false,
        recordVideo: false,
        aiHeal,
      },
    );
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const heal = result.healRecords.find((record) => record.status === 'healed');
    expect(heal?.layer).toBe(3);
    expect(heal?.confidence).toBe(0.93);
    expect(heal?.provider).toBe('fake-ai');
    expect(heal?.newLocator).toEqual({ strategy: 'role', role: 'link', name: '进入系统' });
    expect(heal?.verification).toMatchObject({
      unique: true,
      visible: true,
      actionSucceeded: true,
    });
  }, 60_000);

  it('blocks assertion changes with guardrail and records review suggestion', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body><h1>待办事项列表</h1></body></html>`;
    const definition = baseCase([
      { action: 'goto', path: dataUrl(html) },
      {
        action: 'assertText',
        target: { strategy: 'role', role: 'heading', name: '待办事项' },
        expected: '待办事项',
      },
    ]);
    const result = await executeUiCase(definition, {
      baseUrl: 'http://127.0.0.1:1',
      artifactsDir: dir,
      trace: false,
      recordVideo: false,
    });
    expect(result.status).toBe('failed');
    const blocked = result.healRecords.find((record) => record.status === 'blocked');
    expect(blocked?.kind).toBe('assertion');
    expect(blocked?.guardrail).toBe('assertion_change_requires_review');
    expect(result.reviewSuggestions[0]).toMatchObject({
      kind: 'assertion',
      currentValue: '待办事项',
      suggestedValue: '待办事项列表',
    });
    // Guardrail: case definition is never mutated silently
    expect(definition.steps[1]?.expected).toBe('待办事项');
  }, 60_000);

  it('blocks AI assertion-change suggestions and drops css candidates', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const html = `<!doctype html><html><body><h1>其他标题</h1><button id="x">点我</button></body></html>`;
    const blockedResult = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办事项' },
          expected: '待办事项',
        },
      ]),
      {
        baseUrl: 'http://127.0.0.1:1',
        artifactsDir: dir,
        trace: false,
        recordVideo: false,
        aiHeal: async () => ({
          candidates: [],
          requiresAssertionChange: true,
          note: '页面标题已变化，断言需人工更新',
          provider: 'fake-ai',
          model: 'fake-model',
        }),
      },
    );
    expect(blockedResult.status).toBe('failed');
    const blocked = blockedResult.healRecords.find((record) => record.status === 'blocked');
    expect(blocked?.layer).toBe(3);
    expect(blocked?.kind).toBe('assertion');
    expect(blocked?.guardrail).toBe('assertion_or_step_change_requires_review');
    expect(blockedResult.reviewSuggestions.some((item) => item.kind === 'assertion')).toBe(true);

    const cssResult = await executeUiCase(
      baseCase([
        { action: 'goto', path: dataUrl(html) },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '不存在的按钮' } },
      ]),
      {
        baseUrl: 'http://127.0.0.1:1',
        artifactsDir: dir,
        trace: false,
        recordVideo: false,
        aiHeal: async () => ({
          candidates: [{ locator: { strategy: 'css', value: '#x' }, confidence: 0.99 }],
          provider: 'fake-ai',
          model: 'fake-model',
        }),
      },
    );
    expect(cssResult.status).toBe('failed');
    expect(cssResult.healRecords.every((record) => record.status !== 'healed')).toBe(true);
  }, 60_000);
});

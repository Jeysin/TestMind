import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { UiCaseDefinition } from '@testmind/runner-ui-web';
import { afterEach, describe, expect, it } from 'vitest';
import { executeElectronCase } from './electron-runner';
import { type DesktopAgentSimulator, startDesktopAgentSimulator } from './simulator';
import {
  findDesktopTreeCandidates,
  maskSensitiveText,
  parseDesktopTreeSnapshot,
  sanitizeDesktopNodes,
  serializeDesktopTree,
} from './snapshot';
import type { DesktopTreeNode } from './types';
import { executeWindowsCase } from './windows-runner';

function repoRoot(): string {
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, 'examples/sample-electron-app/main.cjs'))) return cwd;
  const parent = resolve(cwd, '../..');
  if (existsSync(resolve(parent, 'examples/sample-electron-app/main.cjs'))) return parent;
  return cwd;
}

const ROOT = repoRoot();
const ELECTRON_APP = resolve(ROOT, 'examples/sample-electron-app/main.cjs');
const ELECTRON_BINARIES = [
  resolve(ROOT, 'examples/sample-electron-app/node_modules/electron/dist/electron.exe'),
  resolve(ROOT, 'examples/sample-electron-app/node_modules/electron/dist/electron'),
];
const electronAvailable =
  existsSync(ELECTRON_APP) && ELECTRON_BINARIES.some((candidate) => existsSync(candidate));

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('desktop snapshot serialization and masking', () => {
  const tree: DesktopTreeNode[] = [
    {
      controlType: 'Window',
      name: 'TestMind 示例桌面应用',
      automationId: 'MainWindow',
      children: [
        {
          controlType: 'Edit',
          name: '邮箱',
          automationId: 'emailInput',
          value: 'demo@example.com',
        },
        {
          controlType: 'Edit',
          name: '密码',
          automationId: 'passwordInput',
          value: 'demo-password',
          isPassword: true,
        },
        {
          controlType: 'Button',
          name: '登录',
          automationId: 'loginButton',
          focused: true,
        },
        {
          controlType: 'Group',
          name: 'token=abc123',
          automationId: 'group',
          children: [{ controlType: 'Text', name: '状态：未登录', automationId: 'statusText' }],
        },
      ],
    },
  ];

  it('serializes hierarchy with control type, name, automationId and masks sensitive data', () => {
    const text = serializeDesktopTree(tree);
    expect(text).toContain('- window "TestMind 示例桌面应用" automationId="MainWindow"');
    expect(text).toContain('  - edit "邮箱" automationId="emailInput" value="***@***"');
    expect(text).toContain('  - edit "密码" automationId="passwordInput" value="***" [password]');
    expect(text).toContain('  - button "登录" automationId="loginButton" [focused]');
    expect(text).not.toContain('demo@example.com');
    expect(text).not.toContain('demo-password');
    expect(text).not.toContain('abc123');
    expect(text).toContain('    - text "状态：未登录" automationId="statusText"');
  });

  it('sanitizes control trees and drops password values', () => {
    const sanitized = sanitizeDesktopNodes(tree);
    const passwordNode = sanitized[0].children?.find(
      (node) => node.automationId === 'passwordInput',
    );
    expect(passwordNode?.isPassword).toBe(true);
    expect(passwordNode?.value).toBeUndefined();
    const emailNode = sanitized[0].children?.find((node) => node.automationId === 'emailInput');
    expect(emailNode?.value).toBe('***@***');
    expect(JSON.stringify(sanitized)).not.toContain('demo-password');
  });

  it('parses serialized tree lines back with depth and flags', () => {
    const nodes = parseDesktopTreeSnapshot(serializeDesktopTree(tree));
    expect(nodes[0]).toMatchObject({ depth: 0, role: 'window', name: 'TestMind 示例桌面应用' });
    const password = nodes.find((node) => node.automationId === 'passwordInput');
    expect(password).toMatchObject({ depth: 1, role: 'edit', password: true });
    const status = nodes.find((node) => node.automationId === 'statusText');
    expect(status?.depth).toBe(2);
  });

  it('extracts layer-2 candidates from renamed / restructured controls', () => {
    const snapshot = [
      '- window "TestMind 示例桌面应用" automationId="MainWindow"',
      '  - pane "登录"',
      '    - text "登录" automationId="loginTitle"',
      '    - group "登录表单" automationId="loginFormGroup"',
      '      - edit "电子邮箱" automationId="emailInput"',
      '      - button "登录系统" automationId="loginButton"',
    ].join('\n');
    const candidates = findDesktopTreeCandidates(
      { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
      snapshot,
    );
    expect(candidates[0]?.locator).toEqual({
      strategy: 'role',
      role: 'button',
      name: '登录系统',
      exact: true,
    });
    expect(candidates[0]?.confidence).toBeGreaterThan(0.6);
    const editCandidates = findDesktopTreeCandidates(
      { action: 'fill', target: { strategy: 'role', role: 'edit', name: '邮箱' } },
      snapshot,
    );
    expect(editCandidates[0]?.locator.name).toBe('电子邮箱');
    expect(maskSensitiveText('password=secret123 email demo@example.com')).toBe(
      'password=*** email ***@***',
    );
  });
});

const WINDOWS_APP = 'SampleWindowsApp.exe';

function windowsLoginDefinition(): UiCaseDefinition {
  return {
    name: 'Windows 登录核心流程',
    platform: 'windows',
    path: WINDOWS_APP,
    variables: { email: 'demo@example.com', password: 'demo-password' },
    steps: [
      {
        action: 'fill',
        target: { strategy: 'role', role: 'edit', name: '邮箱' },
        value: '{{email}}',
      },
      {
        action: 'fill',
        target: { strategy: 'role', role: 'edit', name: '密码' },
        value: '{{password}}',
      },
      { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
      {
        action: 'assertText',
        target: { strategy: 'role', role: 'text', name: '待办事项' },
        expected: '待办事项',
      },
    ],
  };
}

describe('Windows runner with protocol-compatible agent simulator', () => {
  let simulator: DesktopAgentSimulator | undefined;
  const dirs: string[] = [];

  afterEach(async () => {
    if (simulator) {
      await simulator.close();
      simulator = undefined;
    }
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function startSimulator(variant = 'normal') {
    simulator = await startDesktopAgentSimulator({ port: 0, variant });
    return simulator;
  }

  function runWindows(definition: UiCaseDefinition, options: Record<string, unknown> = {}) {
    const dir = tempDir('testmind-win-');
    dirs.push(dir);
    return executeWindowsCase(definition, {
      platform: 'windows',
      artifactsDir: dir,
      agentUrl: simulator?.url,
      stepTimeoutMs: 5000,
      caseTimeoutMs: 30000,
      ...options,
    });
  }

  it('executes login, CRUD and multi-window switching on a normal app', async () => {
    const sim = await startSimulator('normal');
    const result = await runWindows({
      name: 'Windows CRUD + 多窗口',
      platform: 'windows',
      path: WINDOWS_APP,
      variables: { email: 'demo@example.com', password: 'demo-password' },
      steps: [
        ...windowsLoginDefinition().steps,
        {
          action: 'fill',
          target: { strategy: 'role', role: 'edit', name: '添加待办' },
          value: '学习 TestMind',
        },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '添加' } },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'text', name: '学习 TestMind' },
          expected: '学习 TestMind',
        },
        {
          action: 'click',
          target: { strategy: 'role', role: 'button', name: '完成 学习 TestMind' },
        },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'text', name: '已完成' },
          expected: '已完成',
        },
        {
          action: 'click',
          target: { strategy: 'role', role: 'button', name: '删除 学习 TestMind' },
        },
        {
          action: 'assertHidden',
          target: { strategy: 'role', role: 'text', name: '学习 TestMind' },
        },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '打开详情' } },
        { action: 'switchWindow', value: '待办详情' },
        { action: 'assertWindow', expected: '待办详情' },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'text', name: '待办数据已同步' },
          expected: '待办数据已同步',
        },
        { action: 'switchWindow', value: 'TestMind' },
        { action: 'assertWindow', expected: 'TestMind 示例桌面应用' },
      ],
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(false);
    expect(result.platform).toBe('windows');
    expect(result.windowTitle).toBe('TestMind 示例桌面应用');
    expect(result.steps).toHaveLength(17);
    expect(result.artifacts.some((item) => item.name === 'final.png')).toBe(true);
    expect(result.artifacts.find((item) => item.name === 'final.png')?.path).toBeTruthy();
    expect(sim.url).toContain('http://127.0.0.1:');
  });

  it('heals renamed controls through layer 2 with real verification and masked tree evidence', async () => {
    const sim = await startSimulator('normal');
    const result = await runWindows(windowsLoginDefinition(), {
      variables: { APP_VARIANT: 'renamed' },
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const healed = result.healRecords.filter((record) => record.status === 'healed');
    expect(healed).toHaveLength(3);
    expect(healed.every((record) => record.layer === 2)).toBe(true);
    expect(healed.map((record) => record.newLocator?.name)).toEqual([
      '电子邮箱',
      '登录密码',
      '登录系统',
    ]);
    expect(healed.every((record) => record.verification?.actionSucceeded === true)).toBe(true);
    expect(healed.every((record) => Boolean(record.ariaPath && record.domPath))).toBe(true);
    const treeArtifact = result.artifacts.find((item) => item.name.endsWith('.tree.txt'));
    expect(treeArtifact).toBeTruthy();
    const treeText = readFileSync(treeArtifact?.path ?? '', 'utf8');
    expect(treeText).toContain('edit "电子邮箱" automationId="emailInput"');
    expect(treeText).toContain('button "登录系统" automationId="loginButton"');
    expect(sim.url).toBeTruthy();
  });

  it('heals hierarchy changes together with renamed controls through the flattened control tree', async () => {
    await startSimulator('hierarchy_changed');
    const result = await runWindows(windowsLoginDefinition());
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const healed = result.healRecords.filter((record) => record.status === 'healed');
    expect(healed).toHaveLength(3);
    expect(healed.every((record) => record.layer === 2)).toBe(true);
    expect(healed[2]?.newLocator).toMatchObject({ role: 'button', name: '登录系统' });
  });

  it('masks filled email/password in failure snapshots', async () => {
    await startSimulator('normal');
    const result = await runWindows({
      name: 'masking',
      platform: 'windows',
      path: WINDOWS_APP,
      variables: { email: 'demo@example.com', password: 'demo-password' },
      steps: [
        ...windowsLoginDefinition().steps.slice(0, 2),
        { action: 'click', target: { strategy: 'role', role: 'button', name: '不存在的按钮' } },
      ],
    });
    expect(result.status).toBe('failed');
    const treeArtifact = result.artifacts.find((item) => item.name.startsWith('failure-step-'));
    const textArtifact =
      result.artifacts.find(
        (item) => item.name.startsWith('failure-step-') && item.name.endsWith('.tree.txt'),
      ) ?? treeArtifact;
    expect(textArtifact).toBeTruthy();
    const treeText = readFileSync(textArtifact?.path ?? '', 'utf8');
    expect(treeText).toContain('automationId="emailInput"');
    expect(treeText).toContain('[password]');
    expect(treeText).not.toContain('demo@example.com');
    expect(treeText).not.toContain('demo-password');
    expect(treeText).toContain('***@***');
  });

  it('heals renamed login link through layer 3 AI candidate and real UI verification', async () => {
    await startSimulator('ai');
    let capturedSnapshot = '';
    const result = await runWindows(windowsLoginDefinition(), {
      aiHeal: async (request: {
        ariaSnapshot: string;
        platform?: string;
        previousAttempts: Array<{ layer: number }>;
      }) => {
        capturedSnapshot = request.ariaSnapshot;
        expect(request.platform).toBe('windows');
        expect(request.previousAttempts.some((item) => item.layer === 1)).toBe(true);
        return {
          candidates: [
            {
              locator: { strategy: 'role', role: 'hyperlink', name: '进入系统' },
              confidence: 0.93,
              reason: '登录按钮改为超链接',
            },
          ],
          provider: 'fake-ai',
          model: 'fake-model',
          promptVersion: 'v1',
        };
      },
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    expect(capturedSnapshot).toContain('hyperlink "进入系统"');
    const heal = result.healRecords.find((record) => record.status === 'healed');
    expect(heal?.layer).toBe(3);
    expect(heal?.provider).toBe('fake-ai');
    expect(heal?.newLocator).toEqual({ strategy: 'role', role: 'hyperlink', name: '进入系统' });
    expect(heal?.verification).toMatchObject({
      unique: true,
      visible: true,
      actionable: true,
      actionSucceeded: true,
    });
  });

  it('blocks assertion changes with guardrail and never mutates the case definition', async () => {
    await startSimulator('assert_changed');
    const definition = windowsLoginDefinition();
    const result = await runWindows(definition);
    expect(result.status).toBe('failed');
    const blocked = result.healRecords.find((record) => record.status === 'blocked');
    expect(blocked?.kind).toBe('assertion');
    expect(blocked?.guardrail).toBe('assertion_change_requires_review');
    expect(result.reviewSuggestions[0]).toMatchObject({
      kind: 'assertion',
      currentValue: '待办事项',
      suggestedValue: '待办事项列表',
    });
    expect(definition.steps[3]?.expected).toBe('待办事项');
  });

  it('blocks AI assertion-change suggestions at layer 3 and drops css candidates', async () => {
    await startSimulator('normal');
    const blockedResult = await runWindows(
      {
        name: 'AI guardrail',
        platform: 'windows',
        path: WINDOWS_APP,
        steps: [
          {
            action: 'assertText',
            target: { strategy: 'role', role: 'text', name: '不存在的标题' },
            expected: '旧标题',
          },
        ],
      },
      {
        aiHeal: async () => ({
          candidates: [],
          requiresAssertionChange: true,
          note: '标题文案已调整，需人工确认',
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

    const cssResult = await runWindows(
      {
        name: 'AI css guardrail',
        platform: 'windows',
        path: WINDOWS_APP,
        steps: [
          { action: 'click', target: { strategy: 'role', role: 'button', name: '不存在的按钮' } },
        ],
      },
      {
        aiHeal: async () => ({
          candidates: [{ locator: { strategy: 'css', value: '#login' }, confidence: 0.99 }],
          provider: 'fake-ai',
          model: 'fake-model',
        }),
      },
    );
    expect(cssResult.status).toBe('failed');
    expect(cssResult.healRecords.every((record) => record.status !== 'healed')).toBe(true);
  });

  it('supports layer-1 explicit fallback and reports unreachable agent errors', async () => {
    await startSimulator('normal');
    const result = await runWindows({
      name: 'layer1',
      platform: 'windows',
      path: WINDOWS_APP,
      steps: [
        {
          action: 'click',
          target: { strategy: 'role', role: 'button', name: '不存在的按钮' },
          fallbacks: [{ strategy: 'role', role: 'button', name: '登录' }],
        },
      ],
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const heal = result.healRecords.find((record) => record.status === 'healed');
    expect(heal?.layer).toBe(1);
    expect(heal?.newLocator).toMatchObject({ role: 'button', name: '登录' });

    const unreachable = await executeWindowsCase(
      {
        name: 'unreachable',
        platform: 'windows',
        path: WINDOWS_APP,
        steps: [{ action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } }],
      },
      {
        platform: 'windows',
        artifactsDir: tempDir('testmind-win-unreachable-'),
        agentUrl: 'http://127.0.0.1:1',
        stepTimeoutMs: 1000,
        caseTimeoutMs: 5000,
      },
    );
    expect(unreachable.status).toBe('error');
    expect(unreachable.error).toContain('Windows Agent 不可达');
  });
});

describe.skipIf(!electronAvailable)('Electron runner with Playwright _electron', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function electronLoginDefinition(): UiCaseDefinition {
    return {
      name: 'Electron 登录核心流程',
      platform: 'electron',
      path: ELECTRON_APP,
      steps: [
        {
          action: 'fill',
          target: { strategy: 'label', value: '邮箱' },
          value: 'demo@example.com',
        },
        {
          action: 'fill',
          target: { strategy: 'label', value: '密码' },
          value: 'demo-password',
        },
        { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
        {
          action: 'assertText',
          target: { strategy: 'role', role: 'heading', name: '待办事项' },
          expected: '待办事项',
        },
      ],
    };
  }

  function runElectron(definition: UiCaseDefinition, options: Record<string, unknown> = {}) {
    const dir = tempDir('testmind-electron-');
    dirs.push(dir);
    return executeElectronCase(definition, {
      platform: 'electron',
      artifactsDir: dir,
      stepTimeoutMs: 8000,
      caseTimeoutMs: 45000,
      trace: true,
      recordVideo: false,
      ...options,
    });
  }

  it('executes a normal Electron flow with trace and screenshot artifacts', async () => {
    const result = await runElectron(electronLoginDefinition(), { recordVideo: true });
    expect(result.status).toBe('passed');
    expect(result.error).toBeUndefined();
    expect(result.healed).toBe(false);
    expect(result.platform).toBe('electron');
    expect(result.windowTitle).toBe('TestMind 示例应用');
    const names = result.artifacts.map((item) => item.name);
    expect(names).toContain('final.png');
    expect(names).toContain('trace.zip');
    expect(names).toContain('video.webm');
    const finalPng = result.artifacts.find((item) => item.name === 'final.png');
    expect(existsSync(finalPng?.path ?? '')).toBe(true);
  }, 60_000);

  it('switches between multiple windows and asserts window titles', async () => {
    const definition = electronLoginDefinition();
    definition.steps.push(
      { action: 'click', target: { strategy: 'role', role: 'button', name: '打开详情' } },
      { action: 'switchWindow', value: '待办详情' },
      { action: 'assertWindow', expected: '待办详情' },
      {
        action: 'assertText',
        target: { strategy: 'role', role: 'heading', name: '待办详情' },
        expected: '待办详情',
      },
      { action: 'switchWindow', value: 'TestMind 示例应用' },
      { action: 'assertWindow', expected: 'TestMind 示例应用' },
      { action: 'assertVisible', target: { strategy: 'placeholder', value: '添加待办' } },
    );
    const result = await runElectron(definition);
    expect(result.status).toBe('passed');
    expect(result.steps.filter((step) => step.action === 'switchWindow')).toHaveLength(2);
    expect(result.steps.find((step) => step.action === 'switchWindow')?.actual).toBe('待办详情');
    expect(result.windows).toContain('待办详情');
  }, 60_000);

  it('heals renamed controls via layer 2 aria tree re-extraction', async () => {
    const result = await runElectron(electronLoginDefinition(), {
      variables: { APP_VARIANT: 'renamed' },
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const healed = result.healRecords.filter((record) => record.status === 'healed');
    expect(healed).toHaveLength(3);
    expect(healed.every((record) => record.layer === 2)).toBe(true);
    expect(healed.map((record) => record.newLocator?.name)).toEqual([
      '电子邮箱',
      '登录密码',
      '登录系统',
    ]);
    expect(healed.every((record) => record.verification?.actionSucceeded === true)).toBe(true);
    expect(healed.every((record) => Boolean(record.snapshotPath && record.ariaPath))).toBe(true);
  }, 60_000);

  it('heals hierarchy changes together with renamed controls', async () => {
    const result = await runElectron(electronLoginDefinition(), {
      variables: { APP_VARIANT: 'hierarchy_changed' },
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const healed = result.healRecords.filter((record) => record.status === 'healed');
    expect(healed).toHaveLength(3);
    expect(healed.every((record) => record.layer === 2)).toBe(true);
  }, 60_000);

  it('heals an AI layer-3 candidate when the login control becomes a link', async () => {
    const result = await runElectron(electronLoginDefinition(), {
      variables: { APP_VARIANT: 'ai' },
      aiHeal: async (request: { ariaSnapshot: string; platform?: string }) => {
        expect(request.platform).toBe('electron');
        expect(request.ariaSnapshot).toContain('进入系统');
        return {
          candidates: [
            {
              locator: { strategy: 'role', role: 'link', name: '进入系统' },
              confidence: 0.91,
              reason: '登录入口改为链接',
            },
          ],
          provider: 'fake-ai',
          model: 'fake-model',
          promptVersion: 'v1',
        };
      },
    });
    expect(result.status).toBe('passed');
    expect(result.healed).toBe(true);
    const heal = result.healRecords.find((record) => record.status === 'healed');
    expect(heal?.layer).toBe(3);
    expect(heal?.newLocator).toEqual({ strategy: 'role', role: 'link', name: '进入系统' });
  }, 60_000);

  it('blocks assertion changes with the guardrail', async () => {
    const definition = electronLoginDefinition();
    const result = await runElectron(definition, { variables: { APP_VARIANT: 'assert_changed' } });
    expect(result.status).toBe('failed');
    const blocked = result.healRecords.find((record) => record.status === 'blocked');
    expect(blocked?.kind).toBe('assertion');
    expect(blocked?.guardrail).toBe('assertion_change_requires_review');
    expect(result.reviewSuggestions[0]).toMatchObject({
      kind: 'assertion',
      suggestedValue: '待办事项列表',
    });
    expect(definition.steps[3]?.expected).toBe('待办事项');
  }, 60_000);

  it('returns a clear error when the Electron entry does not exist', async () => {
    const result = await runElectron({
      name: 'missing',
      platform: 'electron',
      path: resolve(ROOT, 'examples/sample-electron-app/missing.cjs'),
      steps: [{ action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } }],
    });
    expect(result.status).toBe('error');
    expect(result.error).toContain('Electron 应用入口不存在');
  });
});

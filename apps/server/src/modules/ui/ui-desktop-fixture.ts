import {
  UI_ASSERTION_ACTIONS,
  type UiPlatform,
  type UiStep,
  validateUiCaseDefinition,
} from '@testmind/runner-ui-web';
import {
  clampConfidence,
  normalizeSteps,
  normalizeVariables,
  type UiCaseDraft,
  type UiModelLike,
} from './ui-fixture';

export type DesktopPlatform = 'electron' | 'windows';

const ELECTRON_APP_PATH = 'examples/sample-electron-app/main.cjs';
const WINDOWS_APP_PATH =
  'examples/sample-windows-app/bin/Release/net8.0-windows/SampleWindowsApp.exe';

function electronLoginSteps(): UiStep[] {
  return [
    {
      action: 'fill',
      description: '填写邮箱',
      target: { strategy: 'label', value: '邮箱' },
      value: '{{email}}',
    },
    {
      action: 'fill',
      description: '填写密码',
      target: { strategy: 'label', value: '密码' },
      value: '{{password}}',
    },
    {
      action: 'click',
      description: '点击登录按钮',
      target: { strategy: 'role', role: 'button', name: '登录' },
    },
  ];
}

function windowsLoginSteps(): UiStep[] {
  return [
    {
      action: 'fill',
      description: '填写邮箱',
      target: { strategy: 'role', role: 'edit', name: '邮箱' },
      value: '{{email}}',
    },
    {
      action: 'fill',
      description: '填写密码',
      target: { strategy: 'role', role: 'edit', name: '密码' },
      value: '{{password}}',
    },
    {
      action: 'click',
      description: '点击登录按钮',
      target: { strategy: 'role', role: 'button', name: '登录' },
    },
  ];
}

/** Deterministic desktop fixture cases (Electron / Windows native) targeting the bundled sample apps. */
export function buildFixtureDesktopCases(
  platform: DesktopPlatform,
  model: UiModelLike,
): UiCaseDraft[] {
  const variables = { email: 'demo@example.com', password: 'demo-password' };
  const flowSummary =
    model.flows
      .map((flow) => flow.name)
      .filter(Boolean)
      .join('、') || '核心业务流';
  const platformLabel = platform === 'electron' ? 'Electron' : 'Windows 原生';
  const appPath = platform === 'electron' ? ELECTRON_APP_PATH : WINDOWS_APP_PATH;
  const loginSteps = platform === 'electron' ? electronLoginSteps() : windowsLoginSteps();
  const loginTarget: UiStep = {
    action: 'assertText',
    description: '登录后显示待办页标题',
    target:
      platform === 'electron'
        ? { strategy: 'role', role: 'heading', name: '待办事项' }
        : { strategy: 'role', role: 'text', name: '待办事项' },
    expected: '待办事项',
  };

  const crudSteps: UiStep[] =
    platform === 'electron'
      ? [
          ...loginSteps,
          loginTarget,
          {
            action: 'fill',
            description: '输入待办内容',
            target: { strategy: 'placeholder', value: '添加待办' },
            value: '学习 TestMind',
          },
          {
            action: 'click',
            description: '点击添加按钮',
            target: { strategy: 'role', role: 'button', name: '添加' },
          },
          {
            action: 'assertText',
            description: '列表中出现新增待办',
            target: { strategy: 'text', value: '学习 TestMind' },
            expected: '学习 TestMind',
          },
          {
            action: 'click',
            description: '点击完成按钮',
            target: { strategy: 'role', role: 'button', name: '完成 学习 TestMind' },
          },
          {
            action: 'assertText',
            description: '待办状态变为已完成',
            target: { strategy: 'text', value: '已完成' },
            expected: '已完成',
          },
          {
            action: 'click',
            description: '点击删除按钮',
            target: { strategy: 'role', role: 'button', name: '删除 学习 TestMind' },
          },
          {
            action: 'assertHidden',
            description: '待办已从列表移除',
            target: { strategy: 'text', value: '学习 TestMind' },
          },
        ]
      : [
          ...loginSteps,
          loginTarget,
          {
            action: 'fill',
            description: '输入待办内容',
            target: { strategy: 'role', role: 'edit', name: '添加待办' },
            value: '学习 TestMind',
          },
          {
            action: 'click',
            description: '点击添加按钮',
            target: { strategy: 'role', role: 'button', name: '添加' },
          },
          {
            action: 'assertText',
            description: '列表中出现新增待办',
            target: { strategy: 'role', role: 'text', name: '学习 TestMind' },
            expected: '学习 TestMind',
          },
          {
            action: 'click',
            description: '点击完成按钮',
            target: { strategy: 'role', role: 'button', name: '完成 学习 TestMind' },
          },
          {
            action: 'assertText',
            description: '待办状态变为已完成',
            target: { strategy: 'role', role: 'text', name: '已完成' },
            expected: '已完成',
          },
          {
            action: 'click',
            description: '点击删除按钮',
            target: { strategy: 'role', role: 'button', name: '删除 学习 TestMind' },
          },
          {
            action: 'assertHidden',
            description: '待办已从列表移除',
            target: { strategy: 'role', role: 'text', name: '学习 TestMind' },
          },
        ];

  const multiWindowSteps: UiStep[] =
    platform === 'electron'
      ? [
          ...loginSteps,
          loginTarget,
          {
            action: 'click',
            description: '打开详情窗口',
            target: { strategy: 'role', role: 'button', name: '打开详情' },
          },
          { action: 'switchWindow', description: '切换到详情窗口', value: '待办详情' },
          { action: 'assertWindow', description: '详情窗口标题正确', expected: '待办详情' },
          {
            action: 'assertText',
            description: '详情窗口内容正确',
            target: { strategy: 'role', role: 'heading', name: '待办详情' },
            expected: '待办详情',
          },
          { action: 'switchWindow', description: '切回主窗口', value: 'TestMind 示例应用' },
          {
            action: 'assertWindow',
            description: '主窗口标题正确',
            expected: 'TestMind 示例应用',
          },
          {
            action: 'assertVisible',
            description: '主窗口仍显示待办输入框',
            target: { strategy: 'placeholder', value: '添加待办' },
          },
        ]
      : [
          ...loginSteps,
          loginTarget,
          {
            action: 'click',
            description: '打开详情窗口',
            target: { strategy: 'role', role: 'button', name: '打开详情' },
          },
          { action: 'switchWindow', description: '切换到详情窗口', value: '待办详情' },
          { action: 'assertWindow', description: '详情窗口标题正确', expected: '待办详情' },
          {
            action: 'assertText',
            description: '详情窗口内容正确',
            target: { strategy: 'role', role: 'text', name: '待办数据已同步' },
            expected: '待办数据已同步',
          },
          { action: 'switchWindow', description: '切回主窗口', value: 'TestMind' },
          {
            action: 'assertWindow',
            description: '主窗口标题正确',
            expected: 'TestMind 示例桌面应用',
          },
          {
            action: 'assertVisible',
            description: '主窗口仍显示待办输入框',
            target: { strategy: 'role', role: 'edit', name: '添加待办' },
          },
        ];

  return [
    {
      name: `${platformLabel} 登录核心流程`,
      description: `验证 ${platformLabel} 示例应用邮箱密码登录后显示待办主页`,
      path: appPath,
      scenario: 'login',
      platform,
      steps: [...loginSteps, loginTarget],
      variables,
      tags: ['ui_desktop', platform, 'login'],
      confidence: 0.74,
      rationale: `基于系统画像 ${model.title} v${model.version}（${flowSummary}）生成 ${platformLabel} 登录流程，使用桌面语义定位器。`,
      source: 'fixture',
    },
    {
      name: `${platformLabel} 新增并完成待办（核心 CRUD）`,
      description: `验证 ${platformLabel} 示例应用登录后新增、完成并删除待办`,
      path: appPath,
      scenario: 'crud',
      platform,
      steps: crudSteps,
      variables,
      tags: ['ui_desktop', platform, 'crud'],
      confidence: 0.7,
      rationale: `基于系统画像 ${model.title} v${model.version} 的写接口与业务流（${flowSummary}）生成 ${platformLabel} 核心 CRUD 流程。`,
      source: 'fixture',
    },
    {
      name: `${platformLabel} 多窗口切换（待办详情）`,
      description: `验证 ${platformLabel} 示例应用打开详情窗口、切换窗口并断言窗口标题`,
      path: appPath,
      scenario: 'smoke',
      platform,
      steps: multiWindowSteps,
      variables,
      tags: ['ui_desktop', platform, 'smoke'],
      confidence: 0.68,
      rationale: `覆盖 ${platformLabel} 应用多窗口打开、窗口切换与窗口标题断言。`,
      source: 'fixture',
    },
  ];
}

/** Normalizes an AI-generated desktop UI case draft; returns null when it fails validation/guardrails. */
export function normalizeAiDesktopUiCase(
  raw: unknown,
  platform: DesktopPlatform,
): UiCaseDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const name = String(record.name ?? record.title ?? '')
    .trim()
    .slice(0, 200);
  if (!name) return null;
  const steps = normalizeSteps(record.steps);
  if (steps.length === 0) return null;
  if (!steps.some((step) => UI_ASSERTION_ACTIONS.includes(step.action))) return null;
  const scenarioRaw = String(record.scenario ?? 'smoke');
  const scenario = ['login', 'crud', 'critical_path', 'smoke'].includes(scenarioRaw)
    ? scenarioRaw
    : 'smoke';
  const path =
    typeof record.path === 'string' && record.path.trim()
      ? record.path.trim().slice(0, 500)
      : platform === 'electron'
        ? ELECTRON_APP_PATH
        : WINDOWS_APP_PATH;
  const draft: UiCaseDraft = {
    name,
    description:
      typeof record.description === 'string' ? record.description.trim().slice(0, 2000) : '',
    path,
    scenario,
    platform: platform as UiPlatform,
    steps,
    variables: normalizeVariables(record.variables),
    tags: ['ui_desktop', platform, scenario],
    confidence: clampConfidence(record.confidence),
    rationale:
      typeof record.rationale === 'string' ? record.rationale.trim().slice(0, 2000) : 'AI 生成',
    source: 'ai',
  };
  const validation = validateUiCaseDefinition(draft);
  if (!validation.valid) return null;
  return draft;
}

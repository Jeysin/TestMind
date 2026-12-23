import {
  normalizeUiLocator,
  UI_ASSERTION_ACTIONS,
  UI_STEP_ACTIONS,
  type UiLocator,
  type UiPlatform,
  type UiStep,
  validateUiCaseDefinition,
} from '@testmind/runner-ui-web';
import { normalizeLocale } from '@testmind/shared';

export interface UiCaseDraft {
  name: string;
  description: string;
  path: string;
  scenario: string;
  platform: UiPlatform;
  steps: UiStep[];
  variables: Record<string, string>;
  tags: string[];
  confidence: number;
  rationale: string;
  source: 'fixture' | 'ai';
}

export interface UiModelLike {
  title: string;
  version: number;
  endpoints: Array<{
    method: string;
    path: string;
    summary?: string | null;
    tags?: string[];
    requiresAuth?: boolean;
  }>;
  flows: Array<{ name: string; description?: string; endpointRefs: string[] }>;
}

export function clampConfidence(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0.75;
  return Math.max(0, Math.min(1, numeric));
}

export function normalizeSteps(rawSteps: unknown): UiStep[] {
  if (!Array.isArray(rawSteps)) return [];
  const steps: UiStep[] = [];
  for (const raw of rawSteps) {
    if (!raw || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    const action = String(record.action ?? '') as UiStep['action'];
    if (!UI_STEP_ACTIONS.includes(action)) continue;
    const step: UiStep = { action };
    if (typeof record.id === 'string' && record.id.trim()) step.id = record.id.trim().slice(0, 80);
    if (typeof record.description === 'string') {
      step.description = record.description.trim().slice(0, 300);
    }
    if (action === 'goto') {
      if (typeof record.path === 'string' && record.path.trim()) {
        step.path = record.path.trim().slice(0, 500);
      }
    } else if (typeof record.path === 'string' && record.path.trim()) {
      step.path = record.path.trim().slice(0, 500);
    }
    if (record.target !== undefined) {
      // AI/imported cases never keep css selectors: semantic locators only.
      const locator = normalizeUiLocator(record.target, { allowCss: false });
      if (locator) step.target = locator;
    }
    if (Array.isArray(record.fallbacks)) {
      const fallbacks = record.fallbacks
        .map((item) => normalizeUiLocator(item, { allowCss: false }))
        .filter((item): item is UiLocator => Boolean(item));
      if (fallbacks.length > 0) step.fallbacks = fallbacks;
    }
    if (typeof record.value === 'string') step.value = record.value.slice(0, 2000);
    if (typeof record.value === 'number' || typeof record.value === 'boolean') {
      step.value = String(record.value);
    }
    if (typeof record.expected === 'string' || typeof record.expected === 'number') {
      step.expected = String(record.expected).slice(0, 1000);
    }
    if (record.match === 'exact' || record.match === 'contains') step.match = record.match;
    if (typeof record.timeoutMs === 'number' && Number.isFinite(record.timeoutMs)) {
      step.timeoutMs = Math.max(500, Math.min(120000, Math.trunc(record.timeoutMs)));
    }
    steps.push(step);
  }
  return steps;
}

export function normalizeVariables(raw: unknown): Record<string, string> {
  const variables: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return variables;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[\w.-]{1,60}$/.test(key)) continue;
    if (value === undefined || value === null) continue;
    variables[key] = String(value).slice(0, 500);
  }
  return variables;
}

/** Normalizes an AI-generated UI case draft; returns null when it fails validation/guardrails. */
export function normalizeAiUiCase(raw: unknown): UiCaseDraft | null {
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
    typeof record.path === 'string' && record.path.trim() ? record.path.trim().slice(0, 500) : '/';
  const draft: UiCaseDraft = {
    name,
    description:
      typeof record.description === 'string' ? record.description.trim().slice(0, 2000) : '',
    path,
    scenario,
    platform: 'web',
    steps,
    variables: normalizeVariables(record.variables),
    tags: ['ui_web', scenario],
    confidence: clampConfidence(record.confidence),
    rationale: typeof record.rationale === 'string' ? record.rationale.trim().slice(0, 2000) : '',
    source: 'ai',
  };
  const validation = validateUiCaseDefinition(draft);
  if (!validation.valid) return null;
  return draft;
}

/**
 * Deterministic fixture for Web core journeys (login, CRUD, critical path).
 * Targets the conventional accessible names used by the bundled sample web app.
 */
export function buildFixtureUiCases(model: UiModelLike, locale?: string | null): UiCaseDraft[] {
  const en = normalizeLocale(locale) === 'en-US';
  const pick = (zh: string, enText: string) => (en ? enText : zh);
  const endpointRefs = model.endpoints.map(
    (endpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`,
  );
  const flowNames = model.flows.map((flow) => flow.name).filter(Boolean);
  const hasAuth =
    model.endpoints.some((endpoint) => /login|auth|signin|session/i.test(endpoint.path)) ||
    model.endpoints.some((endpoint) => endpoint.requiresAuth);
  const hasWrite = model.endpoints.some(
    (endpoint) =>
      endpoint.method.toUpperCase() === 'POST' && !/login|auth|signin|session/i.test(endpoint.path),
  );
  const hasTodo = endpointRefs.some((ref) => /todo/i.test(ref));
  const variables = { email: 'demo@example.com', password: 'demo-password' };
  const loginSteps: UiStep[] = [
    { action: 'goto', path: '/login', description: pick('打开登录页', 'Open the login page') },
    {
      action: 'fill',
      description: pick('填写邮箱', 'Fill in email'),
      target: { strategy: 'label', value: '邮箱' },
      value: '{{email}}',
    },
    {
      action: 'fill',
      description: pick('填写密码', 'Fill in password'),
      target: { strategy: 'label', value: '密码' },
      value: '{{password}}',
    },
    {
      action: 'click',
      description: pick('点击登录按钮', 'Click the login button'),
      target: { strategy: 'role', role: 'button', name: '登录' },
    },
  ];
  const flowSummary =
    flowNames.length > 0
      ? flowNames.join(en ? ', ' : '、')
      : pick('核心业务流', 'core business flows');
  const cases: UiCaseDraft[] = [];

  if (hasAuth || hasTodo) {
    cases.push({
      name: pick('登录核心流程', 'Core Login Flow'),
      description: pick(
        '验证邮箱密码登录后进入待办主页并显示标题',
        'Verify email/password login lands on the todo home page and shows the heading',
      ),
      path: '/login',
      scenario: 'login',
      platform: 'web',
      steps: [
        ...loginSteps,
        {
          action: 'assertUrl',
          description: pick('登录后跳转到待办页', 'Redirect to the todo page after login'),
          expected: '/todos',
          match: 'contains',
        },
        {
          action: 'assertText',
          description: pick('显示待办页标题', 'Show the todo page heading'),
          target: { strategy: 'role', role: 'heading', name: '待办事项' },
          expected: '待办事项',
        },
      ],
      variables,
      tags: ['ui_web', 'login'],
      confidence: 0.72,
      rationale: pick(
        `基于系统画像 ${model.title} v${model.version}（${flowSummary}）生成登录核心流程，使用语义定位器（label/role）。`,
        `Generated the core login flow from system model ${model.title} v${model.version} (${flowSummary}) using semantic locators (label/role).`,
      ),
      source: 'fixture',
    });
  }

  if (hasWrite || hasTodo) {
    cases.push({
      name: pick('新增并完成待办（核心 CRUD）', 'Create and Complete Todo (Core CRUD)'),
      description: pick(
        '登录后新增待办、标记完成并删除，覆盖核心 CRUD 流程',
        'After login, create a todo, mark it complete and delete it, covering the core CRUD flow',
      ),
      path: '/login',
      scenario: 'crud',
      platform: 'web',
      steps: [
        ...loginSteps,
        {
          action: 'fill',
          description: pick('输入待办内容', 'Enter todo content'),
          target: { strategy: 'placeholder', value: '添加待办' },
          value: '学习 TestMind',
        },
        {
          action: 'click',
          description: pick('点击添加按钮', 'Click the add button'),
          target: { strategy: 'role', role: 'button', name: '添加' },
        },
        {
          action: 'assertText',
          description: pick('列表中出现新增待办', 'The new todo appears in the list'),
          target: { strategy: 'text', value: '学习 TestMind' },
          expected: '学习 TestMind',
        },
        {
          action: 'click',
          description: pick('点击完成按钮', 'Click the complete button'),
          target: { strategy: 'role', role: 'button', name: '完成 学习 TestMind' },
        },
        {
          action: 'assertText',
          description: pick('待办状态变为已完成', 'Todo status becomes completed'),
          target: { strategy: 'text', value: '已完成' },
          expected: '已完成',
        },
        {
          action: 'click',
          description: pick('点击删除按钮', 'Click the delete button'),
          target: { strategy: 'role', role: 'button', name: '删除 学习 TestMind' },
        },
        {
          action: 'assertHidden',
          description: pick('待办已从列表移除', 'Todo is removed from the list'),
          target: { strategy: 'text', value: '学习 TestMind' },
        },
      ],
      variables,
      tags: ['ui_web', 'crud'],
      confidence: 0.68,
      rationale: pick(
        `基于系统画像 ${model.title} v${model.version} 的写接口与业务流（${flowSummary}）生成核心 CRUD 流程，使用语义定位器（label/placeholder/role/text）。`,
        `Generated the core CRUD flow from write endpoints and business flows (${flowSummary}) of system model ${model.title} v${model.version} using semantic locators (label/placeholder/role/text).`,
      ),
      source: 'fixture',
    });
  }

  cases.push({
    name: pick('未登录访问待办页跳转登录', 'Unauthenticated Todo Access Redirects to Login'),
    description: pick(
      '验证未登录访问受保护页面时自动重定向到登录页',
      'Verify accessing a protected page without login redirects to the login page',
    ),
    path: '/todos',
    scenario: 'critical_path',
    platform: 'web',
    steps: [
      {
        action: 'goto',
        path: '/todos',
        description: pick('未登录直接访问待办页', 'Visit the todo page without login'),
      },
      {
        action: 'assertUrl',
        description: pick('重定向到登录页', 'Redirect to the login page'),
        expected: '/login',
        match: 'contains',
      },
      {
        action: 'assertText',
        description: pick('显示登录页标题', 'Show the login page heading'),
        target: { strategy: 'role', role: 'heading', name: '登录' },
        expected: '登录',
      },
    ],
    variables: {},
    tags: ['ui_web', 'critical_path'],
    confidence: 0.7,
    rationale: pick(
      `基于系统画像 ${model.title} v${model.version} 的鉴权接口生成关键路径守卫用例。`,
      `Generated the critical-path guard case from auth endpoints of system model ${model.title} v${model.version}.`,
    ),
    source: 'fixture',
  });

  return cases;
}

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { UiLocator } from '@testmind/runner-ui-web';
import { normalizeControlType } from './snapshot';
import type { AgentResolveResult, DesktopTreeNode, DesktopWindowInfo } from './types';

export const SIMULATOR_VARIANTS = [
  'normal',
  'renamed',
  'hierarchy_changed',
  'ai',
  'assert_changed',
] as const;
export type SimulatorVariant = (typeof SIMULATOR_VARIANTS)[number];

const MAIN_TITLE = 'TestMind 示例桌面应用';
const DETAIL_TITLE = '待办详情';

// Valid 1x1 transparent PNG used as a protocol-compatible screenshot in the simulator.
const SIMULATED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface TodoItem {
  id: number;
  title: string;
  done: boolean;
}

interface SessionState {
  id: string;
  processId: number;
  appPath: string;
  variant: SimulatorVariant;
  loggedIn: boolean;
  email: string;
  password: string;
  newTodo: string;
  loginError: string;
  todos: TodoItem[];
  nextTodoId: number;
  window: 'main' | 'detail';
}

export interface DesktopAgentSimulatorOptions {
  port?: number;
  host?: string;
  token?: string;
  variant?: string;
}

export interface DesktopAgentSimulator {
  url: string;
  port: number;
  setVariant(variant: string): void;
  getVariant(): SimulatorVariant;
  close(): Promise<void>;
}

function normalizeVariant(value: unknown): SimulatorVariant {
  return (SIMULATOR_VARIANTS as readonly string[]).includes(String(value))
    ? (value as SimulatorVariant)
    : 'normal';
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function node(
  controlType: string,
  name: string | undefined,
  automationId: string | undefined,
  extra: Partial<DesktopTreeNode> = {},
  children?: DesktopTreeNode[],
): DesktopTreeNode {
  return {
    controlType,
    ...(name !== undefined ? { name } : {}),
    ...(automationId !== undefined ? { automationId } : {}),
    enabled: true,
    visible: true,
    ...extra,
    ...(children && children.length > 0 ? { children } : {}),
  };
}

function windowsOf(session: SessionState): DesktopWindowInfo[] {
  return [
    { title: MAIN_TITLE, automationId: 'MainWindow', isMain: true },
    { title: DETAIL_TITLE, automationId: 'DetailWindow', isMain: false },
  ];
}

function buildMainWindow(session: SessionState): DesktopTreeNode {
  const variant = session.variant;
  if (!session.loggedIn) {
    const renamed = variant === 'renamed' || variant === 'hierarchy_changed';
    const emailLabel = renamed ? '电子邮箱' : '邮箱';
    const passwordLabel = renamed ? '登录密码' : '密码';
    const statusText = session.loginError ? `状态：${session.loginError}` : '状态：未登录';
    const button: DesktopTreeNode =
      variant === 'ai'
        ? node('Hyperlink', '进入系统', 'loginButton')
        : node('Button', renamed ? '登录系统' : '登录', 'loginButton');
    const formChildren: DesktopTreeNode[] = [
      node('Text', emailLabel, 'emailLabel'),
      node('Edit', emailLabel, 'emailInput', { value: session.email }),
      node('Text', passwordLabel, 'passwordLabel'),
      node('Edit', passwordLabel, 'passwordInput', {
        value: session.password,
        isPassword: true,
      }),
      ...(variant === 'hierarchy_changed'
        ? [node('Group', '登录操作', 'loginActionsGroup', {}, [button])]
        : [button]),
    ];
    const bodyChildren: DesktopTreeNode[] =
      variant === 'hierarchy_changed'
        ? [
            node('Text', '登录', 'loginTitle'),
            node('Group', '登录表单', 'loginFormGroup', {}, formChildren),
            node('Text', statusText, 'statusText'),
          ]
        : [
            node('Text', '登录', 'loginTitle'),
            ...formChildren,
            node('Text', statusText, 'statusText'),
          ];
    return node('Window', MAIN_TITLE, 'MainWindow', { focused: true }, bodyChildren);
  }
  const heading = variant === 'assert_changed' ? '待办事项列表' : '待办事项';
  const todoItems: DesktopTreeNode[] = session.todos.map((todo) =>
    node('ListItem', todo.title, `todoItem-${todo.id}`, {}, [
      node('Text', todo.title, `todoTitle-${todo.id}`),
      node('Text', todo.done ? '已完成' : '进行中', `todoStatus-${todo.id}`),
      node('Button', `完成 ${todo.title}`, `done-${todo.id}`, { enabled: !todo.done }),
      node('Button', `删除 ${todo.title}`, `delete-${todo.id}`),
    ]),
  );
  return node('Window', MAIN_TITLE, 'MainWindow', { focused: true }, [
    node('Text', heading, 'headingText'),
    node('Text', '添加待办', 'newTodoLabel'),
    node('Edit', '添加待办', 'newTodoInput', { value: session.newTodo }),
    node('Button', '添加', 'addTodoButton'),
    node('List', '待办列表', 'todoList', {}, todoItems),
    node('Button', '打开详情', 'openDetailButton'),
  ]);
}

function buildDetailWindow(): DesktopTreeNode {
  return node('Window', DETAIL_TITLE, 'DetailWindow', { focused: true }, [
    node('Text', '待办详情', 'detailHeading'),
    node('Text', '待办数据已同步', 'detailStatus'),
    node('Button', '关闭窗口', 'closeDetailButton'),
  ]);
}

function currentWindowTree(session: SessionState): DesktopTreeNode {
  return session.window === 'detail' ? buildDetailWindow() : buildMainWindow(session);
}

function currentWindowTitle(session: SessionState): string {
  return session.window === 'detail' ? DETAIL_TITLE : MAIN_TITLE;
}

function flattenTree(root: DesktopTreeNode): DesktopTreeNode[] {
  const result: DesktopTreeNode[] = [];
  const walk = (item: DesktopTreeNode) => {
    result.push(item);
    for (const child of item.children ?? []) walk(child);
  };
  walk(root);
  return result;
}

function matchesLocator(item: DesktopTreeNode, locator: UiLocator): boolean {
  const exact = locator.exact !== false;
  const textMatches = (actual: string, expected: string): boolean => {
    const left = normalizeText(actual);
    const right = normalizeText(expected);
    return exact ? left === right : left.includes(right);
  };
  switch (locator.strategy) {
    case 'role': {
      if (normalizeControlType(item.controlType) !== normalizeControlType(locator.role)) {
        return false;
      }
      if (locator.name !== undefined && locator.name !== '') {
        return textMatches(item.name ?? '', locator.name);
      }
      return true;
    }
    case 'name':
      return textMatches(item.name ?? '', locator.value ?? locator.name ?? '');
    case 'automationId':
      return textMatches(item.automationId ?? '', locator.value ?? locator.name ?? '');
    case 'text':
      return normalizeText(item.name ?? '').includes(
        normalizeText(locator.value ?? locator.name ?? ''),
      );
    default:
      return false;
  }
}

function findMatches(session: SessionState, locator: UiLocator): DesktopTreeNode[] {
  return flattenTree(currentWindowTree(session)).filter((item) => matchesLocator(item, locator));
}

function isVisible(item: DesktopTreeNode): boolean {
  return item.visible !== false;
}

function isEnabled(item: DesktopTreeNode): boolean {
  return item.enabled !== false;
}

function isActionable(item: DesktopTreeNode, action: string): boolean {
  const role = normalizeControlType(item.controlType);
  if (!isVisible(item) || !isEnabled(item)) return false;
  if (['fill', 'press'].includes(action)) {
    return ['edit', 'combobox', 'document', 'text'].includes(role);
  }
  if (['click', 'check', 'uncheck', 'hover', 'waitFor', 'select'].includes(action)) {
    return !['window', 'text', 'group', 'pane'].includes(role);
  }
  return true;
}

function resolveLocator(
  session: SessionState,
  locator: UiLocator,
  action: string,
): AgentResolveResult {
  const matches = findMatches(session, locator);
  if (matches.length === 0) {
    return {
      count: 0,
      unique: false,
      visible: false,
      enabled: false,
      actionable: false,
      error: '未找到元素',
    };
  }
  if (matches.length > 1) {
    return {
      count: matches.length,
      unique: false,
      visible: false,
      enabled: false,
      actionable: false,
      error: `定位器不唯一（匹配 ${matches.length} 个）`,
    };
  }
  const target = matches[0];
  const visible = isVisible(target);
  const enabled = isEnabled(target);
  const actionable = isActionable(target, action);
  const summary = {
    role: normalizeControlType(target.controlType),
    ...(target.name !== undefined ? { name: target.name } : {}),
    ...(target.automationId !== undefined ? { automationId: target.automationId } : {}),
    ...(target.isPassword
      ? { value: '***' }
      : target.value !== undefined
        ? { value: target.value }
        : {}),
    enabled,
    visible,
  };
  return {
    count: 1,
    unique: true,
    visible,
    enabled,
    actionable,
    ...(visible && actionable ? { element: summary } : { element: summary }),
    ...(!visible ? { error: '元素不可见' } : {}),
    ...(visible && !actionable ? { error: '元素不可操作' } : {}),
  };
}

function clickTarget(session: SessionState, target: DesktopTreeNode): void {
  const id = target.automationId ?? '';
  if (id === 'loginButton') {
    if (session.email.trim() && session.password.trim()) {
      session.loggedIn = true;
      session.loginError = '';
    } else {
      session.loginError = '请填写邮箱和密码';
    }
    return;
  }
  if (id === 'addTodoButton') {
    const title = session.newTodo.trim();
    if (title) {
      session.todos.push({ id: session.nextTodoId, title, done: false });
      session.nextTodoId += 1;
      session.newTodo = '';
    }
    return;
  }
  if (id.startsWith('done-')) {
    const todoId = Number(id.slice('done-'.length));
    const todo = session.todos.find((item) => item.id === todoId);
    if (todo) todo.done = true;
    return;
  }
  if (id.startsWith('delete-')) {
    const todoId = Number(id.slice('delete-'.length));
    session.todos = session.todos.filter((item) => item.id !== todoId);
    return;
  }
  if (id === 'openDetailButton') {
    session.window = 'detail';
    return;
  }
  if (id === 'closeDetailButton') {
    session.window = 'main';
  }
}

function fillTarget(session: SessionState, target: DesktopTreeNode, value: string): void {
  const id = target.automationId ?? '';
  if (id === 'emailInput') session.email = value;
  else if (id === 'passwordInput') session.password = value;
  else if (id === 'newTodoInput') session.newTodo = value;
}

function performAction(
  session: SessionState,
  target: DesktopTreeNode,
  action: string,
  value: string | undefined,
): { ok: boolean; error?: string; actual?: string } {
  const role = normalizeControlType(target.controlType);
  switch (action) {
    case 'click':
      clickTarget(session, target);
      return { ok: true };
    case 'fill':
      if (!['edit', 'combobox', 'document'].includes(role)) {
        return { ok: false, error: '元素不可输入' };
      }
      fillTarget(session, target, value ?? '');
      return { ok: true };
    case 'press': {
      if ((value || 'Enter') === 'Enter' && target.automationId === 'newTodoInput') {
        clickTarget(session, { controlType: 'Button', automationId: 'addTodoButton' });
      }
      return { ok: true };
    }
    case 'check':
    case 'uncheck':
    case 'hover':
    case 'waitFor':
    case 'select':
      return { ok: true };
    default:
      return { ok: false, error: `不支持的动作：${action}` };
  }
}

function compareText(actual: string, expected: string, match: 'exact' | 'contains'): boolean {
  const left = normalizeText(actual);
  const right = normalizeText(expected);
  return match === 'contains' ? left.includes(right) : left === right;
}

function evaluateAssertion(
  session: SessionState,
  target: DesktopTreeNode,
  action: string,
  expected: string,
  match: 'exact' | 'contains',
): { ok: boolean; actual: string; error?: string } {
  if (action === 'assertVisible') {
    const ok = isVisible(target);
    return { ok, actual: ok ? 'visible' : 'hidden', ...(ok ? {} : { error: '元素不可见' }) };
  }
  if (action === 'assertEnabled') {
    const ok = isEnabled(target);
    return { ok, actual: ok ? 'enabled' : 'disabled', ...(ok ? {} : { error: '元素不可用' }) };
  }
  if (action === 'assertText') {
    const actual = target.name ?? '';
    const ok = compareText(actual, expected, match);
    return { ok, actual, ...(ok ? {} : { error: `期望 "${expected}"，实际 "${actual}"` }) };
  }
  if (action === 'assertValue') {
    const actual = target.value ?? '';
    const ok = compareText(actual, expected, match);
    return { ok, actual, ...(ok ? {} : { error: `期望 "${expected}"，实际 "${actual}"` }) };
  }
  if (action === 'assertWindow') {
    const actual = currentWindowTitle(session);
    const ok = compareText(actual, expected, match);
    return { ok, actual, ...(ok ? {} : { error: `期望 "${expected}"，实际 "${actual}"` }) };
  }
  return { ok: false, actual: '', error: `不支持的断言：${action}` };
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2_000_000) throw new Error('request body too large');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Protocol-compatible Windows Agent simulator backed by an in-memory sample desktop app.
 * Used for local development, tests and CI where a real Windows/FlaUI host is unavailable.
 */
export function startDesktopAgentSimulator(
  options: DesktopAgentSimulatorOptions = {},
): Promise<DesktopAgentSimulator> {
  let defaultVariant = normalizeVariant(options.variant);
  const sessions = new Map<string, SessionState>();
  let processCounter = 20_000;

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });

  const authorized = (req: IncomingMessage): boolean => {
    if (!options.token) return true;
    return req.headers['x-agent-token'] === options.token;
  };

  const getSession = (sessionId: string): SessionState | undefined => sessions.get(sessionId);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (!authorized(req)) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    if (path === '/health' && req.method === 'GET') {
      sendJson(res, 200, { status: 'ok', engine: 'desktop-agent-simulator', version: '1.0.0' });
      return;
    }
    if (path === '/sessions' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const appPath = typeof body.appPath === 'string' ? body.appPath : '';
      if (!appPath.trim()) {
        sendJson(res, 400, { error: 'appPath is required' });
        return;
      }
      const env = (body.env ?? {}) as Record<string, unknown>;
      const args = Array.isArray(body.args) ? body.args.map(String) : [];
      const variantArg = args.find((item) => item.startsWith('--variant='));
      const variant = normalizeVariant(
        env.TESTMIND_VARIANT ??
          (variantArg ? variantArg.slice('--variant='.length) : defaultVariant),
      );
      const id = randomUUID();
      processCounter += 1;
      sessions.set(id, {
        id,
        processId: processCounter,
        appPath,
        variant,
        loggedIn: false,
        email: '',
        password: '',
        newTodo: '',
        loginError: '',
        todos: [],
        nextTodoId: 1,
        window: 'main',
      });
      sendJson(res, 200, {
        sessionId: id,
        processId: processCounter,
        windowTitle: MAIN_TITLE,
        windows: windowsOf(sessions.get(id) as SessionState),
      });
      return;
    }
    const sessionMatch =
      /^\/sessions\/([^/]+)(?:\/(snapshot|resolve|action|assert|screenshot|window))?$/.exec(path);
    if (!sessionMatch) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const sessionId = decodeURIComponent(sessionMatch[1]);
    const sub = sessionMatch[2];
    const session = getSession(sessionId);
    if (!session) {
      sendJson(res, 404, { error: `会话不存在：${sessionId}` });
      return;
    }
    if (!sub && req.method === 'DELETE') {
      sessions.delete(sessionId);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (sub === 'snapshot' && req.method === 'GET') {
      sendJson(res, 200, {
        windowTitle: currentWindowTitle(session),
        windows: windowsOf(session),
        nodes: [currentWindowTree(session)],
      });
      return;
    }
    if (sub === 'screenshot' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': SIMULATED_PNG.length });
      res.end(SIMULATED_PNG);
      return;
    }
    if (sub === 'window') {
      if (req.method === 'GET') {
        sendJson(res, 200, {
          windowTitle: currentWindowTitle(session),
          windows: windowsOf(session),
        });
        return;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const title = typeof body.title === 'string' ? body.title : '';
        const normalized = normalizeText(title);
        let target: 'main' | 'detail' | undefined;
        if (!title || title === '*') target = 'main';
        else if (normalizeText(MAIN_TITLE).includes(normalized)) target = 'main';
        else if (normalizeText(DETAIL_TITLE).includes(normalized)) target = 'detail';
        if (!target) {
          sendJson(res, 404, { error: `未找到窗口：${title}` });
          return;
        }
        session.window = target;
        sendJson(res, 200, {
          windowTitle: currentWindowTitle(session),
          windows: windowsOf(session),
        });
        return;
      }
    }
    if (sub === 'resolve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const locator = (body.locator ?? {}) as UiLocator;
      const action = typeof body.action === 'string' ? body.action : 'click';
      sendJson(res, 200, resolveLocator(session, locator, action));
      return;
    }
    if (sub === 'action' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const locator = (body.locator ?? {}) as UiLocator;
      const action = typeof body.action === 'string' ? body.action : 'click';
      const value = typeof body.value === 'string' ? body.value : undefined;
      const resolved = resolveLocator(session, locator, action);
      if (!resolved.unique || !resolved.visible || !resolved.actionable) {
        sendJson(res, 200, {
          ok: false,
          error: resolved.error ?? '元素不可操作',
          verification: {
            unique: resolved.unique,
            visible: resolved.visible,
            actionable: resolved.actionable,
            actionSucceeded: false,
          },
        });
        return;
      }
      const matches = findMatches(session, locator);
      const target = matches[0];
      const result = performAction(session, target, action, value);
      sendJson(res, 200, {
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
        ...(result.actual ? { actual: result.actual } : {}),
        verification: {
          unique: true,
          visible: true,
          actionable: true,
          actionSucceeded: result.ok,
        },
      });
      return;
    }
    if (sub === 'assert' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const locator = (body.locator ?? {}) as UiLocator;
      const action = typeof body.action === 'string' ? body.action : 'assertVisible';
      const expected = typeof body.expected === 'string' ? body.expected : '';
      const match = body.match === 'contains' ? 'contains' : 'exact';
      if (action === 'assertWindow') {
        const result = evaluateAssertion(
          session,
          currentWindowTree(session),
          action,
          expected,
          match,
        );
        sendJson(res, 200, {
          ok: result.ok,
          resolved: true,
          stage: result.ok ? 'ok' : 'assert',
          actual: result.actual,
          ...(result.error ? { error: result.error } : {}),
          verification: {
            unique: true,
            visible: true,
            actionable: true,
            actionSucceeded: true,
          },
        });
        return;
      }
      if (action === 'assertHidden') {
        const matches = findMatches(session, locator);
        const visibleCount = matches.filter(isVisible).length;
        const ok = matches.length === 0 || visibleCount === 0;
        sendJson(res, 200, {
          ok,
          resolved: true,
          stage: ok ? 'ok' : 'assert',
          actual: matches.length === 0 ? 'not_found' : ok ? 'hidden' : 'visible',
          ...(ok ? {} : { error: '元素仍然可见' }),
          verification: {
            unique: true,
            visible: !ok,
            actionable: true,
            actionSucceeded: true,
          },
        });
        return;
      }
      const resolved = resolveLocator(session, locator, action);
      if (!resolved.unique || !resolved.visible) {
        sendJson(res, 200, {
          ok: false,
          resolved: false,
          stage: 'resolve',
          error: resolved.error ?? '未找到元素',
          verification: {
            unique: resolved.unique,
            visible: resolved.visible,
            actionable: resolved.actionable,
            actionSucceeded: false,
          },
        });
        return;
      }
      const target = findMatches(session, locator)[0];
      const result = evaluateAssertion(session, target, action, expected, match);
      sendJson(res, 200, {
        ok: result.ok,
        resolved: true,
        stage: result.ok ? 'ok' : 'assert',
        actual: result.actual,
        ...(result.error ? { error: result.error } : {}),
        verification: {
          unique: true,
          visible: true,
          actionable: true,
          actionSucceeded: true,
        },
      });
      return;
    }
    sendJson(res, 404, { error: 'Not Found' });
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        setVariant(next: string) {
          defaultVariant = normalizeVariant(next);
        },
        getVariant() {
          return defaultVariant;
        },
        close() {
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

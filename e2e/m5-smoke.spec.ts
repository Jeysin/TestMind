import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

let mockServer: Server;
let mockBaseUrl = '';

test.beforeAll(async () => {
  mockServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    for await (const _chunk of req) {
      // drain body
    }
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (method === 'GET' && url.pathname === '/health') return send(200, { status: 'ok' });
    if (method === 'POST' && url.pathname === '/auth/login') return send(200, { token: 'mock-token' });
    if (!(req.headers.authorization ?? '').startsWith('Bearer ')) {
      return send(401, { error: 'unauthorized' });
    }
    const seed = { id: '1', title: 'Sample todo', status: 'open', priority: '1' };
    if (method === 'GET' && url.pathname === '/todos') return send(200, [seed]);
    if (method === 'GET' && url.pathname === '/todos/stats') return send(200, { total: 1, open: 1 });
    if (method === 'GET' && url.pathname === '/todos/1') return send(200, seed);
    if (method === 'POST' && url.pathname === '/todos') return send(201, { ...seed, id: '2' });
    return send(404, { error: 'not found' });
  });
  await new Promise<void>((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const address = mockServer.address() as AddressInfo;
  mockBaseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolveClose) => mockServer.close(() => resolveClose()));
});

async function waitTask(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  projectId: string,
  taskId: string,
) {
  for (let index = 0; index < 120; index += 1) {
    const response = await request.get(`${API}/projects/${projectId}/generation-tasks/${taskId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const task = (await response.json()) as { status: string };
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  }
  throw new Error('generation task timed out');
}

test('M5 UI: OpenAPI change sync, proposal diff/accept, apply model and rerun affected suites', async ({
  page,
  request,
}) => {
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const loginResponse = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(loginResponse.ok()).toBeTruthy();
  const auth = (await loginResponse.json()) as { accessToken: string };
  const token = auth.accessToken;
  const headers = { authorization: `Bearer ${token}` };

  const project = (await (
    await request.post(`${API}/projects`, {
      headers,
      data: { name: `E2E M5 Project ${Date.now()}`, description: 'M5 E2E' },
    })
  ).json()) as { id: string };
  const projectId = project.id;

  await request.post(`${API}/projects/${projectId}/environments`, {
    headers,
    data: { name: 'local', baseUrl: mockBaseUrl },
  });
  await request.post(`${API}/projects/${projectId}/secrets`, {
    headers,
    data: { key: 'AUTH_TOKEN', value: 'mock-token' },
  });
  const v1Spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await request.post(`${API}/projects/${projectId}/system-model/import-openapi`, {
    headers,
    data: { sourceType: 'file', filename: 'todo-api.yaml', content: v1Spec },
  });
  const planTask = (await (
    await request.post(`${API}/projects/${projectId}/generation-tasks`, {
      headers,
      data: { type: 'test_plan' },
    })
  ).json()) as { id: string };
  await waitTask(request, token, projectId, planTask.id);
  const casesTask = (await (
    await request.post(`${API}/projects/${projectId}/generation-tasks`, {
      headers,
      data: { type: 'api_cases' },
    })
  ).json()) as { id: string };
  await waitTask(request, token, projectId, casesTask.id);
  const casesResponse = (await (
    await request.get(`${API}/projects/${projectId}/test-cases?page=1&pageSize=100`, { headers })
  ).json()) as { items: Array<{ id: string; method: string; path: string; scenario: string }> };
  const postTodo = casesResponse.items.find(
    (item) => item.method === 'POST' && item.path === '/todos' && item.scenario === 'positive',
  );
  expect(postTodo).toBeTruthy();
  await request.post(`${API}/projects/${projectId}/suites`, {
    headers,
    data: { name: 'm5-e2e-suite', type: 'regression', caseIds: [postTodo?.id] },
  });

  // Login through UI
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/projects/);
  await page.goto(`/projects/${projectId}`);

  const changesTab = page.getByRole('tab', { name: '变更同步' });
  if (await changesTab.isVisible().catch(() => false)) {
    await changesTab.click();
  } else {
    await page.locator('.ant-tabs-nav-more').click();
    const moreItem = page.locator('.ant-tabs-dropdown-menu-item', { hasText: '变更同步' });
    await moreItem.waitFor({ state: 'visible', timeout: 5000 });
    await moreItem.click();
  }
  await expect(page.getByRole('button', { name: '同步 OpenAPI 变更' })).toBeVisible();

  // Sync OpenAPI v2 through the UI
  await page.getByRole('button', { name: '同步 OpenAPI 变更' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '同步 OpenAPI 变更' })).toBeVisible();
  const v2Spec = readFileSync(
    resolve(process.cwd(), 'examples/sample-openapi/todo-api-v2.yaml'),
    'utf8',
  );
  await page.getByPlaceholder('粘贴新的 OpenAPI 文档内容').fill(v2Spec);
  await page.getByPlaceholder('如 todo-api-v2.yaml').fill('todo-api-v2.yaml');
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/分析完成/)).toBeVisible({ timeout: 20000 });

  const drawer = page.locator('.ant-drawer-body', { hasText: '变更清单' });
  await expect(drawer).toBeVisible({ timeout: 15000 });
  await expect(drawer.getByText('删除接口').first()).toBeVisible();
  await expect(drawer.getByText('会失败').first()).toBeVisible();
  await expect(drawer.getByText('更新建议', { exact: false }).first()).toBeVisible();

  // View proposal diff and accept
  await drawer.getByRole('button', { name: '查看 Diff' }).first().click();
  const proposalModal = page.locator('.ant-modal', { hasText: '更新建议 —' });
  await expect(proposalModal).toBeVisible();
  await expect(proposalModal.getByText('变更 Diff')).toBeVisible();
  await expect(proposalModal.getByText('建议用例快照')).toBeVisible();
  await proposalModal.getByRole('button', { name: '接受并应用' }).click();
  await expect(page.getByText(/已应用建议/)).toBeVisible();

  // Apply event as new system model version
  await drawer.getByRole('button', { name: '应用为新系统画像版本' }).click();
  await expect(
    page.locator('.ant-message-notice-title', { hasText: '已应用为系统画像 v2' }),
  ).toBeVisible({ timeout: 15000 });

  // Rerun affected suites
  await drawer.getByRole('button', { name: '重跑受影响套件' }).click();
  await expect(page.getByText(/已触发 1 个受影响套件运行/)).toBeVisible({ timeout: 15000 });

  // Close drawer and check webhook secret modal
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);
  await page.getByRole('button', { name: 'Webhook 密钥' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: 'Git Webhook 密钥与地址' })).toBeVisible();
  await expect(page.getByText('签名密钥（请妥善保存，仅显示本次）')).toBeVisible();
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
});

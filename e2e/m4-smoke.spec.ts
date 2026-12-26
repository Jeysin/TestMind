import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

async function openProjectTab(page: Page, name: string) {
  await expect(page.locator('.ant-tabs-tab').first()).toBeVisible({ timeout: 15000 });
  const tab = page.getByRole('tab', { name });
  if (await tab.isVisible().catch(() => false)) {
    await tab.click();
    return;
  }
  await page.locator('.ant-tabs-nav-more').first().click();
  const moreItem = page.locator('.ant-tabs-dropdown-menu-item', { hasText: name });
  await moreItem.waitFor({ state: 'visible', timeout: 5000 });
  await moreItem.click();
}

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

let mockServer: Server;
let mockBaseUrl = '';
const mockState = { fixed: false };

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
    if (method === 'GET' && url.pathname === '/health') {
      return send(200, { status: 'ok' });
    }
    if (method === 'POST' && url.pathname === '/auth/login') {
      return send(200, { token: 'mock-token' });
    }
    if (!(req.headers.authorization ?? '').startsWith('Bearer ')) {
      return send(401, { error: 'unauthorized' });
    }
    const seed = { id: '1', title: 'Sample todo', status: 'open', priority: 3 };
    if (method === 'GET' && url.pathname === '/todos') return send(200, [seed]);
    if (method === 'GET' && url.pathname.startsWith('/todos/')) {
      if (mockState.fixed) {
        const id = url.pathname.split('/')[2];
        return send(200, { id, title: 'Fixed todo', status: 'open' });
      }
      return url.pathname === '/todos/1' ? send(200, seed) : send(404, { error: 'not found' });
    }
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

async function waitRun(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  projectId: string,
  runId: string,
) {
  for (let index = 0; index < 150; index += 1) {
    const response = await request.get(`${API}/projects/${projectId}/runs/${runId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const run = (await response.json()) as { status: string };
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return run;
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error('run timed out');
}

test('M4 UI: defect creation from failed result, regression loop and close', async ({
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
      data: { name: `E2E M4 Project ${Date.now()}`, description: 'M4 E2E' },
    })
  ).json()) as { id: string };
  const projectId = project.id;

  const env = (await (
    await request.post(`${API}/projects/${projectId}/environments`, {
      headers,
      data: { name: 'local', baseUrl: mockBaseUrl },
    })
  ).json()) as { id: string };
  await request.post(`${API}/projects/${projectId}/secrets`, {
    headers,
    data: { key: 'AUTH_TOKEN', value: 'mock-token', environmentId: env.id },
  });
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await request.post(`${API}/projects/${projectId}/system-model/import-openapi`, {
    headers,
    data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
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
  ).json()) as {
    items: Array<{
      id: string;
      method: string;
      path: string;
      scenario: string;
      request: Record<string, unknown>;
    }>;
  };
  const brokenCase = casesResponse.items.find(
    (item) => item.method === 'GET' && item.path === '/todos/{id}' && item.scenario === 'positive',
  );
  expect(brokenCase).toBeTruthy();
  await request.patch(`${API}/projects/${projectId}/test-cases/${brokenCase?.id}`, {
    headers,
    data: { request: { ...brokenCase?.request, pathParams: { id: '999' } } },
  });
  const failRun = (await (
    await request.post(`${API}/projects/${projectId}/runs`, {
      headers,
      data: { caseIds: [brokenCase?.id], environmentId: env.id, name: 'E2E failure run' },
    })
  ).json()) as { id: string };
  const finishedRun = await waitRun(request, token, projectId, failRun.id);
  expect(finishedRun.status).toBe('failed');

  // Login through UI
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);
  await page.goto(`/projects/${projectId}`);

  // Runs tab -> open report -> expand failed result -> create defect
  await openProjectTab(page, '测试报告');
  await expect(
    page.locator('[role="tabpanel"]:visible').getByText('失败').first(),
  ).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '查看报告' }).first().click();
  const reportDrawer = page.locator('.ant-drawer:visible', { hasText: '运行报告 —' });
  await expect(reportDrawer).toBeVisible();
  await reportDrawer.locator('.ant-table-row-expand-icon').first().click();
  await reportDrawer.getByRole('button', { name: '创建缺陷' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '创建缺陷' })).toBeVisible();
  await page.getByPlaceholder('如 1.0.0').fill('1.0.0');
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已创建缺陷 BUG-1/)).toBeVisible();
  await expect(page.getByText('关联缺陷（共 1')).toBeVisible();
  await reportDrawer.locator('.ant-drawer-footer button').click();
  await expect(page.locator('.ant-drawer-title', { hasText: '运行报告 —' })).toHaveCount(0);

  // Defects tab -> open detail drawer
  await openProjectTab(page, '缺陷管理');
  await expect(page.getByText('BUG-1').first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('严重级别分布')).toBeVisible();
  await page.getByRole('button', { name: '查看详情' }).first().click();
  const drawer = page.locator('.ant-drawer-body', { hasText: 'BUG-1' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('证据快照（历史记录')).toBeVisible();
  await expect(drawer.getByText('请求快照（创建时）')).toBeVisible();
  await expect(drawer.getByText('关联用例与最新执行结果')).toBeVisible();
  await expect(drawer.getByText('failed').first()).toBeVisible();

  // Transition new -> in_progress -> fixed
  await drawer.getByRole('button', { name: '开始处理' }).click();
  await expect(page.getByText(/状态已更新为「处理中」/)).toBeVisible();
  await drawer.getByRole('button', { name: '标记已修复' }).click();
  await expect(page.getByText(/状态已更新为「已修复」/)).toBeVisible();

  // Regression fails first -> reopened with recurrence hint
  await drawer.getByRole('button', { name: '重新运行关联用例' }).click();
  await expect(page.getByText(/缺陷可能复发/).first()).toBeVisible({ timeout: 20000 });
  await expect(drawer.getByText('已重新打开').first()).toBeVisible();

  // Fix the mock service -> regression passes -> verified -> close
  mockState.fixed = true;
  await drawer.getByRole('button', { name: '重新运行关联用例' }).click();
  await expect(page.getByText(/回归通过/).first()).toBeVisible({ timeout: 20000 });
  await expect(drawer.getByText('已验证').first()).toBeVisible();
  await drawer.getByRole('button', { name: '关闭缺陷' }).click();
  await expect(page.getByText(/状态已更新为「已关闭」/)).toBeVisible();
  await expect(drawer.getByText('已关闭').first()).toBeVisible();

  // Comment
  await drawer.getByPlaceholder('添加评论...').fill('E2E comment: verified fix');
  await drawer.getByRole('button', { name: '发表评论' }).click();
  await expect(page.getByText(/评论已添加/)).toBeVisible();
  await expect(drawer.getByText('E2E comment: verified fix')).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Manual defect creation through UI
  await page.getByRole('button', { name: '新建缺陷' }).click();
  await expect(page.locator('.ant-drawer-title', { hasText: '新建缺陷' })).toBeVisible();
  await page.getByLabel('缺陷标题').fill('E2E manual defect');
  await page.locator('.ant-drawer-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已创建缺陷 BUG-2/)).toBeVisible();
  const secondDrawer = page.locator('.ant-drawer-body', { hasText: 'BUG-2' });
  await expect(secondDrawer).toBeVisible();
  await expect(secondDrawer.getByText(/手动创建的缺陷暂无执行证据快照/)).toBeVisible();
});

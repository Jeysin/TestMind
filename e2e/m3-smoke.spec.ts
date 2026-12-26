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

test.beforeAll(async () => {
  mockServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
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
    if (method === 'POST' && url.pathname === '/todos') {
      return send(201, { ...seed, id: '2' });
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

test('M3 UI: asset versions, suites, runs/reports and share page', async ({ page, request }) => {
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
      data: { name: `E2E M3 Project ${Date.now()}`, description: 'M3 E2E' },
    })
  ).json()) as { id: string };
  const projectId = project.id;

  await request.post(`${API}/projects/${projectId}/environments`, {
    headers,
    data: { name: 'local', baseUrl: mockBaseUrl },
  });
  await request.post(`${API}/projects/${projectId}/secrets`, {
    headers,
    data: { key: 'AUTH_TOKEN', value: 'mock-token', description: 'e2e secret' },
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
  ).json()) as { items: Array<{ id: string; method: string; path: string; scenario: string }> };
  const cases = casesResponse.items;
  const findCase = (method: string, path: string, scenario: string) => {
    const found = cases.find(
      (item) => item.method === method && item.path === path && item.scenario === scenario,
    );
    if (!found) throw new Error(`case not found: ${method} ${path} ${scenario}`);
    return found;
  };
  const suite = (await (
    await request.post(`${API}/projects/${projectId}/suites`, {
      headers,
      data: {
        name: 'e2e-smoke-suite',
        type: 'smoke',
        caseIds: [
          findCase('GET', '/health', 'positive').id,
          findCase('POST', '/auth/login', 'positive').id,
          findCase('GET', '/todos', 'positive').id,
          findCase('POST', '/todos', 'positive').id,
        ],
      },
    })
  ).json()) as { id: string };

  // Login through UI
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);

  await page.goto(`/projects/${projectId}`);

  // Test cases tab: search, export, version history and edit -> v2
  await openProjectTab(page, '测试用例');
  await expect(page.getByText(`共 ${cases.length} 条`)).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: '导出 JSON' })).toBeVisible();

  const searchInput = page.getByPlaceholder('搜索名称 / 描述 / 路径');
  await searchInput.fill('health');
  await searchInput.press('Enter');
  await expect(page.getByText('共 1 条')).toBeVisible();
  await searchInput.fill('');
  await searchInput.press('Enter');
  await expect(page.getByText(`共 ${cases.length} 条`)).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain('testmind-assets-');

  await searchInput.fill('health');
  await searchInput.press('Enter');
  await expect(page.getByText('共 1 条')).toBeVisible();
  const healthRow = page.locator('tr', { hasText: 'GET /health - positive' }).first();
  await healthRow.getByRole('button', { name: '版本' }).click();
  await expect(page.getByText('版本历史').first()).toBeVisible();
  await expect(page.locator('.ant-drawer').getByText('v1', { exact: true }).first()).toBeVisible();
  await page.locator('.ant-drawer-close').last().click();

  await healthRow.getByRole('button', { name: '编辑' }).click();
  await expect(page.locator('.ant-drawer')).toBeVisible();
  await page.getByLabel('描述').fill('E2E 更新描述');
  await page.getByLabel('变更说明').fill('E2E 变更说明');
  await page.locator('.ant-drawer-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/用例已保存/)).toBeVisible();

  await healthRow.getByRole('button', { name: '版本' }).click();
  await expect(page.getByText('版本历史').first()).toBeVisible();
  await expect(page.locator('.ant-drawer').getByText('v2', { exact: true }).first()).toBeVisible();
  await expect(
    page.locator('.ant-drawer').getByText('description', { exact: true }),
  ).toBeVisible();
  await page.locator('.ant-drawer-close').last().click();

  await searchInput.fill('');
  await searchInput.press('Enter');
  await expect(page.getByText(`共 ${cases.length} 条`)).toBeVisible();

  // Suites tab: run the suite against the local mock API
  await openProjectTab(page, '测试套件');
  await expect(page.getByText('e2e-smoke-suite')).toBeVisible();
  await page.getByRole('button', { name: '运行' }).click();
  await expect(page.locator('.ant-drawer-title', { hasText: '运行套件' })).toBeVisible();
  await page.locator('.ant-drawer-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已创建运行/)).toBeVisible();
  await expect(page.locator('.ant-drawer-title', { hasText: '运行套件' })).toHaveCount(0);

  // Runs tab: wait for success and open the report
  await openProjectTab(page, '测试报告');
  await expect(
    page.locator('[role="tabpanel"]:visible').getByText('成功').first(),
  ).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: '查看报告' }).first().click();
  await expect(page.getByText(/运行报告 —/)).toBeVisible();
  await expect(page.getByText('通过率').first()).toBeVisible();
  await page.locator('.ant-drawer .ant-table-row-expand-icon').first().click();
  await expect(page.getByText('请求快照')).toBeVisible();
  await page.locator('.ant-drawer-footer button').click();

  // Share page (public read-only report)
  const runsResponse = (await (
    await request.get(`${API}/projects/${projectId}/runs?page=1&pageSize=10`, { headers })
  ).json()) as { items: Array<{ id: string; status: string }> };
  const succeeded = runsResponse.items.find((item) => item.status === 'succeeded');
  expect(succeeded).toBeTruthy();
  const shareResponse = (await (
    await request.post(`${API}/projects/${projectId}/runs/${succeeded?.id}/share`, { headers })
  ).json()) as { shareToken: string };
  await page.goto(`/share/runs/${shareResponse.shareToken}`);
  await expect(page.getByText('TestMind 运行报告')).toBeVisible();
  await expect(page.getByText('通过率')).toBeVisible();

  // Data sets tab: create a dataset through the UI
  await page.goto(`/projects/${projectId}`);
  await openProjectTab(page, '测试数据');
  await page.getByRole('button', { name: '新建数据集' }).click();
  await page.getByLabel('名称').fill('e2e-dataset');
  await page.getByRole('tab', { name: '数据行' }).click();
  await page.getByLabel('数据行（JSON 对象数组）').fill('[{"statusFilter":"open"}]');
  await page.locator('.ant-drawer-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/数据集已创建/)).toBeVisible();
  await expect(page.getByText('e2e-dataset')).toBeVisible();
});

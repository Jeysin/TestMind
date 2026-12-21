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
      // drain
    }
    const send = (status: number, payload?: unknown) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (method === 'GET' && url.pathname === '/health') {
      await new Promise((resolveWait) => setTimeout(resolveWait, 60));
      return send(200, { status: 'ok' });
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

test('M6 UI: generate/approve perf scenario, run k6, report, baseline activation and comparison', async ({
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
      data: { name: `E2E M6 Project ${Date.now()}`, description: 'M6 E2E' },
    })
  ).json()) as { id: string };
  const projectId = project.id;
  await request.post(`${API}/projects/${projectId}/environments`, {
    headers,
    data: { name: 'local', baseUrl: mockBaseUrl },
  });
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await request.post(`${API}/projects/${projectId}/system-model/import-openapi`, {
    headers,
    data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
  });

  // Login through UI
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);
  await page.goto(`/projects/${projectId}`);

  await expect(page.locator('.ant-tabs-tab').first()).toBeVisible({ timeout: 15000 });
  const perfTab = page.getByRole('tab', { name: '性能测试' });
  if (await perfTab.isVisible().catch(() => false)) {
    await perfTab.click();
  } else {
    await page.locator('.ant-tabs-nav-more').first().click();
    const moreItem = page.locator('.ant-tabs-dropdown-menu-item', { hasText: '性能测试' });
    await moreItem.waitFor({ state: 'visible', timeout: 5000 });
    await moreItem.click();
  }
  await expect(page.getByRole('button', { name: 'AI 生成性能场景' })).toBeVisible();

  // Generate scenario draft through the UI
  await page.getByRole('button', { name: 'AI 生成性能场景' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: 'AI 生成性能场景' })).toBeVisible();
  await page.getByLabel('场景名称（可选）').fill('E2E 性能场景');
  await page.getByLabel('负载模板').click();
  await page.locator('.ant-select-item-option', { hasText: '冒烟' }).click();
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已生成性能场景草稿/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('E2E 性能场景')).toBeVisible();

  // Approve then run
  await page.getByRole('button', { name: '确认场景' }).first().click();
  await expect(page.getByText(/场景已确认/)).toBeVisible();
  await page.getByRole('button', { name: '运行' }).first().click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行性能场景' })).toBeVisible();
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已创建性能运行/)).toBeVisible();

  const drawer = page.locator('.ant-drawer-body', { hasText: '阈值结果' });
  await expect(drawer).toBeVisible({ timeout: 15000 });
  await expect(drawer.getByText('成功').first()).toBeVisible({ timeout: 30000 });
  await expect(drawer.getByText('阈值达标').first()).toBeVisible();
  await expect(drawer.getByText('P95 耗时').first()).toBeVisible();
  await expect(drawer.getByText('指标趋势')).toBeVisible();
  await expect(drawer.getByText('RPS（每秒请求数）')).toBeVisible();
  await expect(drawer.getByText('AI 解读').first()).toBeVisible();
  await expect(drawer.getByText(/来源：/).first()).toBeVisible();

  // Create baseline (pending) and confirm in baselines tab
  await drawer.getByRole('button', { name: '设为基线（待确认）' }).click();
  await expect(page.getByText(/已创建待确认基线/)).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  await page.getByRole('tab', { name: /基线管理/ }).click();
  await expect(page.getByText('待确认').first()).toBeVisible();
  await page.getByRole('button', { name: '确认启用基线' }).first().click();
  await page.locator('.ant-popconfirm-buttons .ant-btn-primary').click();
  await expect(page.getByText(/基线已激活/)).toBeVisible();
  await expect(page.getByText('已激活').first()).toBeVisible();

  // Run again and check baseline comparison in report
  await page.getByRole('tab', { name: /性能场景/ }).click();
  await page.getByRole('button', { name: '运行' }).first().click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行性能场景' })).toBeVisible();
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/已创建性能运行/)).toBeVisible();
  const secondDrawer = page.locator('.ant-drawer-body', { hasText: '阈值结果' });
  await expect(secondDrawer).toBeVisible({ timeout: 15000 });
  await expect(secondDrawer.getByText('成功').first()).toBeVisible({ timeout: 30000 });
  await expect(secondDrawer.getByText(/基线对比：(持平|改善|退化)/).first()).toBeVisible();
});

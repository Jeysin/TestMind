import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

let sampleProcess: ChildProcess | undefined;
let sampleUrl = '';

async function freePort(): Promise<number> {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const port = address.port;
      server.close(() => resolvePort(port));
    });
  });
}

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

test.beforeAll(async () => {
  const port = await freePort();
  sampleUrl = `http://127.0.0.1:${port}`;
  sampleProcess = spawn(
    process.execPath,
    [resolve(process.cwd(), 'examples/sample-web-app/server.mjs'), '--port', String(port)],
    { stdio: 'ignore' },
  );
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${sampleUrl}/__health`);
      if (response.ok) return;
    } catch {
      // not ready yet
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error('sample web app failed to start');
});

test.afterAll(() => {
  sampleProcess?.kill();
});

test('M7 UI: generate UI cases, run with Playwright, layer-2 heal, proposals and metrics', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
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
      data: { name: `E2E M7 Project ${Date.now()}`, description: 'M7 E2E' },
    })
  ).json()) as { id: string };
  const projectId = project.id;
  await request.post(`${API}/projects/${projectId}/environments`, {
    headers,
    data: { name: 'local-web', baseUrl: sampleUrl },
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

  await openProjectTab(page, 'UI 自动化');
  await expect(page.getByRole('button', { name: 'AI 生成 UI 用例' })).toBeVisible();
  await expect(page.getByText('自愈成功率')).toBeVisible();

  // Generate fixture UI cases through the UI
  await page.getByRole('button', { name: 'AI 生成 UI 用例' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: 'AI 生成 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始生成' }).click();
  await expect(page.getByText(/已生成 \d+ 条 UI 用例/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('登录核心流程')).toBeVisible();

  const loginCaseRow = page
    .locator('.ant-table-tbody tr', { hasText: '登录核心流程' })
    .first();

  // Edit modal opens (manual editing entry)
  await loginCaseRow.getByRole('button', { name: /编\s*辑/ }).click();
  await expect(page.locator('.ant-drawer-title', { hasText: '编辑 UI 用例' })).toBeVisible();
  await page.locator('.ant-drawer-close').last().click();
  await expect(page.locator('.ant-drawer-title', { hasText: '编辑 UI 用例' })).toHaveCount(0);

  // Run the login case and view report drawer (steps + artifacts)
  await loginCaseRow.getByRole('button', { name: /运\s*行/ }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始运行' }).click();
  await expect(page.getByText('已创建 UI 运行')).toBeVisible();
  const drawer = page.locator('.ant-drawer-body', { hasText: '运行产物' });
  await expect(drawer).toBeVisible({ timeout: 15000 });
  await expect(drawer.getByText('打开登录页')).toBeVisible({ timeout: 30000 });
  await expect(drawer.getByText('通过').first()).toBeVisible({ timeout: 30000 });
  await expect(drawer.getByRole('button', { name: 'final.png' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'trace.zip' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'video.webm' })).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Change page elements (rename labels/buttons) and rerun -> layer-2 self-healing
  const variantResponse = await request.post(`${sampleUrl}/__variant`, {
    data: { variant: 'renamed' },
  });
  expect(variantResponse.ok()).toBeTruthy();

  await loginCaseRow.getByRole('button', { name: /运\s*行/ }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始运行' }).click();
  await expect(page.getByText('已创建 UI 运行')).toBeVisible();
  const healedDrawer = page.locator('.ant-drawer-body', { hasText: '自愈记录' });
  await expect(healedDrawer).toBeVisible({ timeout: 15000 });
  await expect(healedDrawer.getByText('已自愈').first()).toBeVisible({ timeout: 30000 });
  await expect(healedDrawer.getByText('L2 可访问性树').first()).toBeVisible({ timeout: 30000 });
  await expect(healedDrawer.getByText(/电子邮箱|登录系统/).first()).toBeVisible();
  await expect(healedDrawer.getByText('护栏 / 非自愈')).toHaveCount(0);
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Heal proposals: accept a pending locator proposal
  await page.getByRole('tab', { name: '自愈建议' }).click();
  await expect(page.getByText('定位器修复').first()).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: /接\s*受/ }).first().click();
  await page.locator('.ant-popconfirm-buttons .ant-btn-primary').click();
  await expect(page.getByText(/已应用自愈建议/)).toBeVisible({ timeout: 15000 });

  // Heal events audit trail
  await page.getByRole('tab', { name: '自愈记录' }).click();
  await expect(
    page.getByText('L2 可访问性树').filter({ visible: true }).first(),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('已自愈').filter({ visible: true }).first()).toBeVisible();

  // Metrics reflect the heal
  await expect(page.getByText('自愈成功率')).toBeVisible();
  await expect(page.getByText('100.00%').first()).toBeVisible();
});

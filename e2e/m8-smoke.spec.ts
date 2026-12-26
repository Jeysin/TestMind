import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { startDesktopAgentSimulator } from '../packages/runner-ui-desktop/dist/index.js';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';
const ELECTRON_APP = resolve(process.cwd(), 'examples/sample-electron-app/main.cjs');
const ELECTRON_BINARIES = [
  resolve(process.cwd(), 'examples/sample-electron-app/node_modules/electron/dist/electron.exe'),
  resolve(process.cwd(), 'examples/sample-electron-app/node_modules/electron/dist/electron'),
];
const ELECTRON_AVAILABLE =
  existsSync(ELECTRON_APP) && ELECTRON_BINARIES.some((candidate) => existsSync(candidate));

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

async function loginUi(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);
}

async function createProjectWithEnvironment(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  name: string,
  variables: Record<string, string>,
) {
  const headers = { authorization: `Bearer ${token}` };
  const project = (await (
    await request.post(`${API}/projects`, {
      headers,
      data: { name, description: 'M8 E2E' },
    })
  ).json()) as { id: string };
  await request.post(`${API}/projects/${project.id}/environments`, {
    headers,
    data: { name: 'local-desktop', baseUrl: '', variables },
  });
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await request.post(`${API}/projects/${project.id}/system-model/import-openapi`, {
    headers,
    data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
  });
  return project.id;
}

let simulator: Awaited<ReturnType<typeof startDesktopAgentSimulator>>;

test.beforeAll(async () => {
  simulator = await startDesktopAgentSimulator({ port: 0, variant: 'normal' });
});

test.afterAll(async () => {
  await simulator?.close();
});

test('M8 Windows desktop: generate fixture cases, run via Agent, self-heal and review proposals', async ({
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
  const auth = (await loginResponse.json()) as { accessToken: string };
  const projectId = await createProjectWithEnvironment(
    request,
    auth.accessToken,
    `E2E M8 Windows ${Date.now()}`,
    { APP_PATH: 'SampleWindowsApp.exe', AGENT_URL: simulator.url },
  );

  await loginUi(page);
  await page.goto(`/projects/${projectId}`);
  await openProjectTab(page, 'UI 自动化');
  await expect(page.getByText('运行平台：')).toBeVisible();

  // Switch platform to Windows native
  await page.locator('.ant-segmented-item', { hasText: 'Windows 原生' }).click();
  await expect(page.getByRole('button', { name: 'AI 生成 UI 用例' })).toBeVisible();

  // Generate desktop fixture cases through the UI
  await page.getByRole('button', { name: 'AI 生成 UI 用例' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: 'AI 生成 UI 用例' })).toBeVisible();
  await expect(page.getByText('当前生成平台：Windows 原生桌面应用')).toBeVisible();
  await page.getByRole('button', { name: '开始生成' }).click();
  await expect(page.getByText(/已生成 \d+ 条 UI 用例/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Windows 原生 登录核心流程')).toBeVisible();

  const loginCaseRow = page
    .locator('.ant-table-tbody tr', { hasText: 'Windows 原生 登录核心流程' })
    .first();

  // Desktop case editor shows Windows control-tree locator hint
  await loginCaseRow.getByRole('button', { name: /编\s*辑/ }).click();
  await expect(page.locator('.ant-drawer-title', { hasText: '编辑 UI 用例' })).toBeVisible();
  await page.locator('.ant-drawer:visible').getByRole('tab', { name: '步骤' }).click();
  await expect(page.getByText(/Windows 控件树定位器/)).toBeVisible();
  await page.locator('.ant-drawer-close').last().click();
  await expect(page.locator('.ant-drawer-title', { hasText: '编辑 UI 用例' })).toHaveCount(0);

  // Run login case through the Windows Agent simulator
  await loginCaseRow.getByRole('button', { name: /运\s*行/ }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始运行' }).click();
  await expect(page.getByText('已创建 UI 运行')).toBeVisible();
  const drawer = page.locator('.ant-drawer-body', { hasText: '桌面应用：Windows 原生' });
  await expect(drawer).toBeVisible({ timeout: 15000 });
  await expect(drawer.getByText('通过').first()).toBeVisible({ timeout: 30000 });
  await expect(drawer.getByRole('button', { name: 'final.png' })).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Rename controls -> layer-2 control-tree healing
  simulator.setVariant('renamed');
  await loginCaseRow.getByRole('button', { name: /运\s*行/ }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始运行' }).click();
  await expect(page.getByText('已创建 UI 运行')).toBeVisible();
  const healedDrawer = page.locator('.ant-drawer-body', { hasText: '自愈记录' });
  await expect(healedDrawer).toBeVisible({ timeout: 15000 });
  await expect(healedDrawer.getByText('已自愈').first()).toBeVisible({ timeout: 30000 });
  await expect(healedDrawer.getByText('L2 可访问性树').first()).toBeVisible({ timeout: 30000 });
  await expect(healedDrawer.getByText(/电子邮箱|登录系统/).first()).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Accept a pending locator proposal
  await page.getByRole('tab', { name: '自愈建议' }).click();
  await expect(page.getByText('定位器修复').first()).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: /接\s*受/ }).first().click();
  await page.locator('.ant-popconfirm-buttons .ant-btn-primary').click();
  await expect(page.getByText(/已应用自愈建议/)).toBeVisible({ timeout: 15000 });

  // Audit trail + metrics
  await page.getByRole('tab', { name: '自愈记录' }).click();
  await expect(page.getByText('L2 可访问性树').filter({ visible: true }).first()).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText('自愈成功率')).toBeVisible();
  await expect(page.getByText('100.00%').first()).toBeVisible();
});

test('M8 Electron desktop: generate cases and run with trace/video artifacts', async ({
  page,
  request,
}) => {
  test.skip(!ELECTRON_AVAILABLE, 'Electron binary is not installed in examples/sample-electron-app');
  test.setTimeout(240_000);
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const loginResponse = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const auth = (await loginResponse.json()) as { accessToken: string };
  const projectId = await createProjectWithEnvironment(
    request,
    auth.accessToken,
    `E2E M8 Electron ${Date.now()}`,
    { APP_PATH: ELECTRON_APP, APP_VARIANT: 'normal' },
  );

  await loginUi(page);
  await page.goto(`/projects/${projectId}`);
  await openProjectTab(page, 'UI 自动化');
  await page.locator('.ant-segmented-item', { hasText: 'Electron 桌面' }).click();

  await page.getByRole('button', { name: 'AI 生成 UI 用例' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: 'AI 生成 UI 用例' })).toBeVisible();
  await expect(page.getByText('当前生成平台：Electron 桌面应用')).toBeVisible();
  await page.getByRole('button', { name: '开始生成' }).click();
  await expect(page.getByText(/已生成 \d+ 条 UI 用例/)).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Electron 登录核心流程')).toBeVisible();

  const loginCaseRow = page
    .locator('.ant-table-tbody tr', { hasText: 'Electron 登录核心流程' })
    .first();
  await loginCaseRow.getByRole('button', { name: /运\s*行/ }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '运行 UI 用例' })).toBeVisible();
  await page.getByRole('button', { name: '开始运行' }).click();
  await expect(page.getByText('已创建 UI 运行')).toBeVisible();
  const drawer = page.locator('.ant-drawer-body', { hasText: '桌面应用：Electron' });
  await expect(drawer).toBeVisible({ timeout: 90000 });
  await expect(drawer.getByText('通过').first()).toBeVisible({ timeout: 90000 });
  await expect(drawer.getByRole('button', { name: 'final.png' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'trace.zip' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'video.webm' })).toBeVisible();
  await page.locator('.ant-drawer-close').click();
});

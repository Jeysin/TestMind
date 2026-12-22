import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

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

test('new navigation, theme switch, global model settings, members and rich project overview', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const authResponse = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const { accessToken } = (await authResponse.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };

  await loginUi(page);

  // Sidebar menu: 项目管理 / 成员管理 / 设置
  await expect(page.locator('.ant-menu-item', { hasText: '项目管理' })).toBeVisible();
  await expect(page.locator('.ant-menu-item', { hasText: '成员管理' })).toBeVisible();
  await expect(page.locator('.ant-menu-item', { hasText: '设置' })).toBeVisible();

  // Dark / light theme toggle (persisted on <html data-theme>)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '切换主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Members page
  await page.locator('.ant-menu-item', { hasText: '成员管理' }).click();
  await expect(page).toHaveURL(/\/members/);
  await expect(page.getByText('当前账号')).toBeVisible();
  await expect(page.getByText('实例用户')).toBeVisible();
  await expect(page.getByText(ADMIN_EMAIL).first()).toBeVisible();

  // Settings page: create a global model config
  const modelName = `E2E Global Model ${Date.now()}`;
  await page.locator('.ant-menu-item', { hasText: '设置' }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(page.getByRole('button', { name: '外观' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'SSH 密钥' })).toBeVisible();
  await page.getByRole('button', { name: 'SSH 密钥' }).click();
  await expect(page).toHaveURL(/section=ssh/);
  await expect(page.getByText('当前账号密钥')).toBeVisible();
  await expect(page.getByText('公钥 Public Key')).toBeVisible();
  await page.getByRole('button', { name: '模型配置' }).click();
  await expect(page).toHaveURL(/section=models/);
  await page.getByRole('button', { name: '新建模型配置' }).click();
  await expect(page.locator('.ant-modal-title', { hasText: '新建模型配置' })).toBeVisible();
  await page.getByLabel('配置名称').fill(modelName);
  await page.getByLabel('Base URL').fill('https://api.example.com/v1');
  await page.getByLabel('模型名称').fill('e2e-demo-model');
  await page.getByLabel('API Key').fill('sk-e2e-demo-1234');
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText('模型配置已创建')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(modelName)).toBeVisible();

  const modelsResponse = await request.get(`${API}/model-configs`, { headers });
  const modelsData = (await modelsResponse.json()) as {
    items: Array<{ id: string; name: string }>;
  };
  const createdModel = modelsData.items.find((item) => item.name === modelName);
  expect(createdModel).toBeTruthy();

  // Create a project with Git repo URL via API
  const projectName = `E2E UI UX ${Date.now()}`;
  const repoUrl = 'https://github.com/acme/e2e-demo.git';
  const projectResponse = await request.post(`${API}/projects`, {
    headers,
    data: { name: projectName, description: 'UI/UX overhaul verification', repoUrl },
  });
  const project = (await projectResponse.json()) as { id: string };

  // Removed legacy APIs are gone
  expect((await request.get(`${API}/projects/${project.id}/requirements`, { headers })).status()).toBe(404);
  expect((await request.get(`${API}/projects/${project.id}/iterations`, { headers })).status()).toBe(404);
  expect(
    (await request.get(`${API}/projects/${project.id}/model-configs`, { headers })).status(),
  ).toBe(404);

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole('button', { name: '编辑项目' })).toBeVisible();

  // Project header & overview show code sync status instead of active/archived
  await expect(page.getByText('已同步最新代码').first()).toBeVisible();
  await expect(page.getByText(repoUrl)).toBeVisible();
  await expect(page.locator('.ant-tag', { hasText: /^进行中$/ })).toHaveCount(0);
  await expect(page.locator('.ant-tag', { hasText: /^已归档$/ })).toHaveCount(0);

  // Old tabs removed; new tab structure present
  await expect(page.getByText('系统画像', { exact: true })).toHaveCount(0);
  await expect(page.getByText('需求与迭代', { exact: true })).toHaveCount(0);
  await expect(page.getByText('变更同步', { exact: true }).first()).toBeVisible();

  // Associate the global model with the project from the overview
  const modelCard = page.locator('#overview-model-config');
  await modelCard.locator('.ant-select').click();
  await page.locator('.ant-select-item-option', { hasText: modelName }).click();
  await expect(page.getByText('项目关联模型已更新')).toBeVisible({ timeout: 15000 });
  await expect(modelCard.getByText(modelName, { exact: true }).first()).toBeVisible();

  // KPI card jump: 接口与业务流 -> 接口列表
  await page.locator('.tm-clickable-card', { hasText: '接口与业务流' }).click();
  await expect(page).toHaveURL(/tab=endpoints/);
  await expect(page.getByRole('button', { name: '导入 OpenAPI' })).toBeVisible();

  // Import OpenAPI and inspect endpoint data model in detail drawer
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await page.getByRole('button', { name: '导入 OpenAPI' }).click();
  await page.getByPlaceholder('openapi: 3.1.0 ...').fill(spec);
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(
    page.locator('.ant-card-head-title', { hasText: 'Todo API · 接口列表' }),
  ).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '查看数据模型' }).first().click();
  const detailDrawer = page.locator('.ant-drawer-body', { hasText: '请求数据模型' });
  await expect(detailDrawer).toBeVisible();
  await expect(detailDrawer.getByText('响应数据模型（Response Schema）')).toBeVisible();
  await expect(detailDrawer.getByText('请求参数（Parameters）')).toBeVisible();
  await page.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer-body')).toHaveCount(0);

  // Business flows tab is independent
  await openProjectTab(page, '业务流');
  await expect(page.getByRole('tab', { name: '业务流' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('业务流列表')).toBeVisible();
  const flowsPanel = page.locator('[role="tabpanel"]', { hasText: '业务流列表' });
  await expect(flowsPanel.getByText('todos').first()).toBeVisible({ timeout: 15000 });
  await expect(flowsPanel.getByRole('button', { name: '查看接口列表' })).toBeVisible();

  // Back to overview: sync panel embedded + clickable report/defect KPI navigation
  await openProjectTab(page, '概览');
  await expect(page.getByRole('button', { name: '同步 OpenAPI 变更' })).toBeVisible();
  await expect(page.getByRole('button', { name: '检测代码变更' })).toBeVisible();
  await page.locator('.tm-clickable-card', { hasText: '测试报告' }).click();
  await expect(page).toHaveURL(/tab=runs/);
  await openProjectTab(page, '概览');
  await page.locator('.tm-clickable-card', { hasText: '未关闭缺陷' }).click();
  await expect(page).toHaveURL(/tab=defects/);
  await expect(page.getByRole('button', { name: '新建缺陷' })).toBeVisible();

  // Clean up global model so other tests stay deterministic
  await request.delete(`${API}/model-configs/${createdModel?.id}`, { headers });
});

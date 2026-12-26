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

test('import OpenAPI and generate API cases through the UI', async ({ page, request }) => {
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const authResponse = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const { accessToken } = (await authResponse.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };

  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);

  const projectName = `E2E M2 Project ${Date.now()}`;
  await page.getByRole('button', { name: '创建项目' }).click();
  await page.getByPlaceholder('例如：订单系统').fill(projectName);
  await page.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: '编辑项目' })).toBeVisible();
  const projectId = new URL(page.url()).pathname.split('/').pop() as string;

  await openProjectTab(page, '接口列表');
  await page.getByRole('button', { name: '导入 OpenAPI' }).click();
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await page.getByPlaceholder('openapi: 3.1.0 ...').fill(spec);
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();

  await expect(
    page.locator('.ant-card-head-title', { hasText: 'Todo API · 接口列表' }),
  ).toBeVisible({ timeout: 15000 });

  await page.getByRole('button', { name: 'AI 生成接口用例' }).click();
  await page.getByRole('button', { name: '全选' }).click();
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();
  await expect(page.getByText(/生成任务已创建/)).toBeVisible();
  await expect
    .poll(
      async () => {
        const response = await request.get(`${API}/projects/${projectId}/generation-tasks`, {
          headers,
        });
        const data = (await response.json()) as { items?: Array<{ status: string }> };
        return data.items?.[0]?.status;
      },
      { timeout: 30000 },
    )
    .toBe('succeeded');

  await openProjectTab(page, '测试用例');
  await expect(page.getByRole('button', { name: '一键采纳全部草稿' })).toBeVisible();
  await expect(page.getByText('positive').first()).toBeVisible();
  await expect(
    page.locator('[role="tabpanel"]:visible').getByText(/共 \d+ 条/),
  ).toBeVisible();
});

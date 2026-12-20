import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

test('import OpenAPI and generate API cases through the UI', async ({ page, request }) => {
  const setup = await request.post('http://127.0.0.1:3000/api/auth/setup', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());

  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/projects/);

  const projectName = `E2E M2 Project ${Date.now()}`;
  await page.getByRole('button', { name: '创建项目' }).click();
  await page.getByPlaceholder('例如：订单系统').fill(projectName);
  await page.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: '编辑项目' })).toBeVisible();

  const modelTab = page.getByRole('tab', { name: '系统画像' });
  await modelTab.click();
  await expect(modelTab).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '导入 OpenAPI' }).click();
  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  await page.getByPlaceholder('openapi: 3.1.0 ...').fill(spec);
  await page.locator('.ant-modal-footer .ant-btn-primary').last().click();

  await expect(page.getByText('接口列表')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.ant-card-head-title', { hasText: 'Todo API（v1）' })).toBeVisible();

  await page.getByRole('button', { name: '生成接口用例' }).click();
  await expect(page.getByText('succeeded', { exact: true }).first()).toBeVisible({ timeout: 30000 });

  await page.getByRole('tab', { name: '接口用例' }).click();
  await expect(page.getByRole('button', { name: '一键采纳全部草稿' })).toBeVisible();
  await expect(page.getByText('positive').first()).toBeVisible();
  await expect(page.getByText(/共 \d+ 条/)).toBeVisible();
});

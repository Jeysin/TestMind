import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

test('admin can log in and create a project', async ({ page, request }) => {
  // Ensure the initial admin exists (201 on first run, 409 if already initialized).
  const setup = await request.post('http://127.0.0.1:3000/api/auth/setup', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());

  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();

  await expect(page).toHaveURL(/\/workbench/);
  await expect(page.getByRole('button', { name: '创建项目' })).toBeVisible();

  const projectName = `E2E Project ${Date.now()}`;
  await page.getByRole('button', { name: '创建项目' }).click();
  await page.getByPlaceholder('例如：订单系统').fill(projectName);
  await page.locator('.ant-modal-footer .ant-btn-primary').click();

  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  await expect(page.getByText(projectName).first()).toBeVisible();
  await expect(page.getByRole('tab', { name: '概览' })).toBeVisible();
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type APIRequestContext, type Page, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

interface CaseRecord {
  id: string;
  name: string;
  type: string;
  status: string;
  version: number;
  tags: string[];
  platform: string;
  steps: unknown[];
  planId: string | null;
}

interface PlanRecord {
  id: string;
  name: string;
}

interface SuiteRecord {
  id: string;
  name: string;
  caseIds: string[];
}

async function openProjectTab(page: Page, name: string) {
  await expect(page.locator('.ant-tabs-tab').first()).toBeVisible({ timeout: 15000 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const tab = page.getByRole('tab', { name });
    if (await tab.isVisible().catch(() => false)) {
      await tab.click();
    } else {
      await page.locator('.ant-tabs-nav-more').first().click();
      const moreItem = page.locator('.ant-tabs-dropdown-menu-item', { hasText: name });
      await moreItem.waitFor({ state: 'visible', timeout: 5000 });
      await moreItem.click();
    }
    if (await page.getByRole('tab', { name, selected: true }).isVisible().catch(() => false)) {
      return;
    }
    await page.waitForTimeout(300);
  }
  await expect(page.getByRole('tab', { name, selected: true })).toBeVisible();
}

async function loginUi(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);
}

async function waitForTask(
  request: APIRequestContext,
  headers: Record<string, string>,
  projectId: string,
  taskId: string,
) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await request.get(`${API}/projects/${projectId}/generation-tasks/${taskId}`, {
      headers,
    });
    const task = (await response.json()) as { status: string; error?: string | null };
    if (task.status === 'succeeded') return task;
    if (task.status === 'failed' || task.status === 'cancelled') {
      throw new Error(`generation task ${taskId} ended with ${task.status}: ${task.error ?? ''}`);
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
  }
  throw new Error(`generation task ${taskId} timed out`);
}

test('unified test cases: type filter, common operations and type-specific editors', async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const loginResponse = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const { accessToken } = (await loginResponse.json()) as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };

  // Prepare a project with API cases, Web UI cases, desktop UI cases, a plan and a suite
  const projectResponse = await request.post(`${API}/projects`, {
    headers,
    data: { name: `E2E Unified Cases ${Date.now()}`, description: 'Unified test case assets' },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()) as { id: string };
  const projectId = project.id;

  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  const importResponse = await request.post(
    `${API}/projects/${projectId}/system-model/import-openapi`,
    { headers, data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec } },
  );
  expect(importResponse.ok()).toBeTruthy();

  const apiTaskResponse = await request.post(`${API}/projects/${projectId}/generation-tasks`, {
    headers,
    data: { type: 'api_cases' },
  });
  const apiTask = (await apiTaskResponse.json()) as { id: string };
  await waitForTask(request, headers, projectId, apiTask.id);

  const planTaskResponse = await request.post(`${API}/projects/${projectId}/generation-tasks`, {
    headers,
    data: { type: 'test_plan' },
  });
  const planTask = (await planTaskResponse.json()) as { id: string };
  await waitForTask(request, headers, projectId, planTask.id);

  const webGen = await request.post(`${API}/projects/${projectId}/ui/cases/generate`, {
    headers,
    data: { platform: 'web' },
  });
  expect(webGen.status()).toBe(201);
  const desktopGen = await request.post(`${API}/projects/${projectId}/ui/cases/generate`, {
    headers,
    data: { platform: 'electron' },
  });
  expect(desktopGen.status()).toBe(201);

  const casesResponse = await request.get(`${API}/projects/${projectId}/test-cases?pageSize=100`, {
    headers,
  });
  const casesPayload = (await casesResponse.json()) as { items: CaseRecord[] };
  const allCases = casesPayload.items;
  const apiCases = allCases.filter((item) => item.type === 'api');
  const webCases = allCases.filter((item) => item.type === 'ui_web');
  const desktopCases = allCases.filter((item) => item.type === 'ui_desktop');
  expect(apiCases.length).toBeGreaterThan(0);
  expect(webCases.length).toBeGreaterThan(0);
  expect(desktopCases.length).toBeGreaterThan(0);

  const plansResponse = await request.get(`${API}/projects/${projectId}/test-plans`, { headers });
  const plans = ((await plansResponse.json()) as { items: PlanRecord[] }).items;
  expect(plans.length).toBeGreaterThan(0);

  const suiteName = `e2e-unified-suite-${Date.now()}`;
  const suiteResponse = await request.post(`${API}/projects/${projectId}/suites`, {
    headers,
    data: { name: suiteName, description: 'E2E unified suite', type: 'custom', caseIds: [] },
  });
  expect(suiteResponse.status()).toBe(201);
  const suite = (await suiteResponse.json()) as SuiteRecord;

  await loginUi(page);
  await page.goto(`/projects/${projectId}?tab=test-cases`);
  await expect(page.getByRole('tab', { name: '测试用例' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: '接口用例' })).toHaveCount(0);

  const visiblePanel = () => page.locator('[role="tabpanel"]:visible');
  await expect(visiblePanel().getByText(`共 ${allCases.length} 条`)).toBeVisible({
    timeout: 15000,
  });

  // Type filter: 接口 / Web UI / 桌面 UI / 全部
  await visiblePanel().locator('.ant-segmented-item', { hasText: '接口' }).click();
  await expect(visiblePanel().getByText(`共 ${apiCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  await expect(visiblePanel().getByText(webCases[0].name, { exact: true })).toHaveCount(0);

  await visiblePanel().locator('.ant-segmented-item', { hasText: 'Web UI' }).click();
  await expect(visiblePanel().getByText(`共 ${webCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  await expect(visiblePanel().getByText(desktopCases[0].name, { exact: true })).toHaveCount(0);

  await visiblePanel().locator('.ant-segmented-item', { hasText: '桌面 UI' }).click();
  await expect(visiblePanel().getByText(`共 ${desktopCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });

  await visiblePanel().locator('.ant-segmented-item', { hasText: '全部' }).click();
  await expect(visiblePanel().getByText(`共 ${allCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });

  // API case keeps the request/assertion editor
  await visiblePanel().locator('.ant-segmented-item', { hasText: '接口' }).click();
  await expect(visiblePanel().getByText(`共 ${apiCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  const apiRow = visiblePanel()
    .locator('tr', { hasText: apiCases[0].name })
    .first();
  await apiRow.getByRole('button', { name: '编辑' }).click();
  const apiDrawer = page.locator('.ant-drawer:visible');
  await expect(apiDrawer.getByText('用例名称', { exact: true })).toBeVisible();
  await apiDrawer.getByRole('tab', { name: '请求配置' }).click();
  await expect(apiDrawer.getByText(/请求（JSON，支持/)).toBeVisible();
  await apiDrawer.getByRole('tab', { name: '断言与提取' }).click();
  await expect(apiDrawer.getByText('断言（JSON 数组）')).toBeVisible();
  await apiDrawer.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer:visible')).toHaveCount(0);

  // UI case keeps the steps/locator editor, and tags/version work for UI cases
  await visiblePanel().locator('.ant-segmented-item', { hasText: 'Web UI' }).click();
  await expect(visiblePanel().getByText(`共 ${webCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  const webCase = webCases[0];
  const webRow = () => visiblePanel().locator('tr', { hasText: webCase.name }).first();
  await webRow().getByRole('button', { name: '编辑' }).click();
  const uiDrawer = page.locator('.ant-drawer:visible');
  await expect(uiDrawer.locator('.ant-drawer-title')).toContainText('编辑 UI 用例');
  const tagSelect = uiDrawer.locator('.ant-form-item', { hasText: '标签' }).locator('.ant-select');
  await tagSelect.click();
  await page.keyboard.type('e2e-ui-tag');
  await page.keyboard.press('Enter');
  await uiDrawer.getByLabel('变更说明').fill('E2E UI 标签更新');
  await uiDrawer.getByRole('tab', { name: '步骤' }).click();
  await expect(uiDrawer.getByText(/步骤（JSON，语义定位器/)).toBeVisible();
  await uiDrawer.locator('.ant-drawer-footer .ant-btn-primary').click();
  await expect(page.getByText(/已保存 UI 用例/)).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.ant-drawer:visible')).toHaveCount(0);
  await expect(webRow().getByText('e2e-ui-tag')).toBeVisible({ timeout: 15000 });
  await expect(webRow().getByText('v2', { exact: true })).toBeVisible();

  // Version history works for UI cases
  await webRow().getByRole('button', { name: '版本' }).click();
  const versionsDrawer = page.locator('.ant-drawer:visible');
  await expect(versionsDrawer.getByText('版本历史').first()).toBeVisible();
  await expect(versionsDrawer.getByText('E2E UI 标签更新')).toBeVisible({ timeout: 15000 });
  await expect(versionsDrawer.getByText('v2', { exact: true }).first()).toBeVisible();
  await versionsDrawer.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer:visible')).toHaveCount(0);

  // Link UI case to a test plan (common operation)
  await webRow().getByRole('button', { name: '更多' }).click();
  await page.locator('.ant-dropdown-menu-item', { hasText: '关联计划' }).click();
  const planModal = page.locator('.ant-modal:visible');
  await expect(planModal.getByText(/关联计划/).first()).toBeVisible();
  await planModal.locator('.ant-select').click();
  await page
    .locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: plans[0].name })
    .click();
  await planModal.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(page.getByText('关联计划已更新')).toBeVisible({ timeout: 15000 });
  const linkedCase = (await (
    await request.get(`${API}/projects/${projectId}/test-cases/${webCase.id}`, { headers })
  ).json()) as CaseRecord;
  expect(linkedCase.planId).toBe(plans[0].id);

  // Add UI case to a suite (common operation)
  await webRow().getByRole('button', { name: '更多' }).click();
  await page.locator('.ant-dropdown-menu-item', { hasText: '加入套件' }).click();
  const suiteModal = page.locator('.ant-modal:visible');
  await expect(suiteModal.getByText(/加入套件/).first()).toBeVisible();
  await suiteModal.locator('.ant-select').click();
  await page
    .locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: suiteName })
    .click();
  await suiteModal.locator('.ant-modal-header').click();
  await suiteModal.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(page.getByText(/已更新 1 个套件的用例归属/)).toBeVisible({ timeout: 15000 });

  // View run results + UI heal records (common operation with UI-specific view)
  await webRow().getByRole('button', { name: '更多' }).click();
  await page.locator('.ant-dropdown-menu-item', { hasText: '查看运行结果' }).click();
  const resultsDrawer = page.locator('.ant-drawer:visible');
  await expect(resultsDrawer.getByText('最近执行记录', { exact: true })).toBeVisible();
  await expect(resultsDrawer.getByText('自愈记录', { exact: true })).toBeVisible();
  await resultsDrawer.locator('.ant-drawer-close').click();
  await expect(page.locator('.ant-drawer:visible')).toHaveCount(0);

  // Approve UI case (common review status)
  await webRow().getByRole('button', { name: '采纳' }).click();
  await expect(page.getByText('用例状态已更新')).toBeVisible({ timeout: 15000 });
  await expect(webRow().locator('.ant-tag', { hasText: '已采纳' }).first()).toBeVisible({
    timeout: 15000,
  });

  // Export filtered by type: desktop UI cases only
  await visiblePanel().locator('.ant-segmented-item', { hasText: '桌面 UI' }).click();
  await expect(visiblePanel().getByText(`共 ${desktopCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  const downloadPromise = page.waitForEvent('download');
  await visiblePanel().getByRole('button', { name: '导出 JSON' }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const exported = JSON.parse(readFileSync(downloadPath as string, 'utf8')) as {
    testCases: CaseRecord[];
  };
  expect(exported.testCases.length).toBe(desktopCases.length);
  expect(exported.testCases.every((item) => item.type === 'ui_desktop')).toBeTruthy();

  // Common operations also work for API cases (suite membership)
  await visiblePanel().locator('.ant-segmented-item', { hasText: '接口' }).click();
  await expect(visiblePanel().getByText(`共 ${apiCases.length} 条`)).toBeVisible({
    timeout: 10000,
  });
  const apiRowAgain = visiblePanel().locator('tr', { hasText: apiCases[0].name }).first();
  await apiRowAgain.getByRole('button', { name: '更多' }).click();
  await expect(page.locator('.ant-dropdown-menu-item', { hasText: '关联计划' })).toBeVisible();
  await expect(page.locator('.ant-dropdown-menu-item', { hasText: '加入套件' })).toBeVisible();
  await expect(page.locator('.ant-dropdown-menu-item', { hasText: '查看运行结果' })).toBeVisible();
  await page.locator('.ant-dropdown-menu-item', { hasText: '加入套件' }).click();
  const apiSuiteModal = page.locator('.ant-modal:visible');
  await apiSuiteModal.locator('.ant-select').click();
  await page
    .locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: suiteName })
    .click();
  await apiSuiteModal.locator('.ant-modal-header').click();
  await apiSuiteModal.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(page.getByText(/已更新 1 个套件的用例归属/)).toBeVisible({ timeout: 15000 });
  const suitesResponse = await request.get(`${API}/projects/${projectId}/suites`, { headers });
  const suites = ((await suitesResponse.json()) as { items: SuiteRecord[] }).items;
  const updatedSuite = suites.find((item) => item.id === suite.id);
  expect(updatedSuite?.caseIds).toEqual(
    expect.arrayContaining([webCase.id, apiCases[0].id]),
  );

  // UI automation tab keeps self-heal views
  await openProjectTab(page, 'UI 自动化');
  await expect(page.getByRole('tab', { name: '自愈建议' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('tab', { name: '自愈记录' })).toBeVisible();

  // Rollback restores UI steps/platform/tags as a new version
  const rollbackResponse = await request.post(
    `${API}/projects/${projectId}/test-cases/${webCase.id}/rollback`,
    { headers, data: { version: 1 } },
  );
  expect(rollbackResponse.status()).toBe(201);
  const rolledBack = (await rollbackResponse.json()) as CaseRecord;
  expect(rolledBack.version).toBe(3);
  expect(rolledBack.type).toBe('ui_web');
  expect(rolledBack.platform).toBe(webCase.platform);
  expect(rolledBack.steps).toEqual(webCase.steps);
  expect(rolledBack.tags).toEqual(webCase.tags);
});

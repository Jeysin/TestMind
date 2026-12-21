import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, type APIRequestContext, test } from '@playwright/test';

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
    if (method === 'POST' && url.pathname === '/todos') return send(201, { ...seed, id: '2' });
    return send(404, { error: 'not found' });
  });
  await new Promise<void>((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const address = mockServer.address() as AddressInfo;
  mockBaseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolveClose) => mockServer.close(() => resolveClose()));
});

async function authHeaders(request: APIRequestContext) {
  const setup = await request.post(`${API}/auth/setup`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
  });
  expect([201, 409]).toContain(setup.status());
  const login = await request.post(`${API}/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const auth = (await login.json()) as { accessToken: string };
  return { authorization: `Bearer ${auth.accessToken}` };
}

async function waitTask(
  request: APIRequestContext,
  headers: Record<string, string>,
  projectId: string,
  taskId: string,
) {
  for (let index = 0; index < 120; index += 1) {
    const response = await request.get(`${API}/projects/${projectId}/generation-tasks/${taskId}`, {
      headers,
    });
    const task = (await response.json()) as { status: string };
    if (task.status === 'succeeded') return task;
    if (task.status === 'failed' || task.status === 'cancelled') {
      throw new Error(`generation task ${taskId} ended with ${task.status}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  }
  throw new Error(`generation task ${taskId} timed out`);
}

async function waitRun(
  request: APIRequestContext,
  headers: Record<string, string>,
  projectId: string,
  runId: string,
) {
  for (let index = 0; index < 120; index += 1) {
    const response = await request.get(`${API}/projects/${projectId}/runs/${runId}`, { headers });
    const run = (await response.json()) as { status: string };
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return run;
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  }
  throw new Error(`run ${runId} timed out`);
}

test('M9 hardening: metrics, security headers, token scopes, SSRF, onboarding and 404', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const headers = await authHeaders(request);

  // Prometheus metrics + request id echo + security headers
  const metrics = await request.get(`${API}/metrics`);
  expect(metrics.status()).toBe(200);
  expect(metrics.headers()['content-type']).toContain('text/plain');
  const metricsText = await metrics.text();
  expect(metricsText).toContain('testmind_build_info');
  expect(metricsText).toContain('http_requests_total');
  expect(metricsText).toContain('testmind_queue_jobs');

  const health = await request.get(`${API}/healthz`, {
    headers: { 'x-request-id': 'e2e-trace-m9' },
  });
  expect(health.status()).toBe(200);
  expect(health.headers()['x-request-id']).toBe('e2e-trace-m9');
  expect(health.headers()['x-content-type-options']).toBe('nosniff');
  expect(health.headers()['x-frame-options']).toBe('DENY');

  // API token scope enforcement
  const tokenResponse = await request.post(`${API}/auth/api-tokens`, {
    headers,
    data: { name: `m9-scope-${Date.now()}`, scopes: ['projects:read'] },
  });
  expect(tokenResponse.status()).toBe(201);
  const createdToken = (await tokenResponse.json()) as {
    token: string;
    apiToken: { id: string };
  };
  const scopedHeaders = { authorization: `Bearer ${createdToken.token}` };
  expect((await request.get(`${API}/projects?page=1&pageSize=1`, { headers: scopedHeaders })).status()).toBe(200);
  const denied = await request.post(`${API}/projects`, {
    headers: scopedHeaders,
    data: { name: 'should be denied by scope' },
  });
  expect(denied.status()).toBe(403);
  expect((await denied.json()).error.message).toContain('scope');
  expect(
    (await request.delete(`${API}/auth/api-tokens/${createdToken.apiToken.id}`, { headers })).status(),
  ).toBe(200);

  // SSRF protection for OpenAPI URL import
  const projectResponse = await request.post(`${API}/projects`, {
    headers,
    data: { name: `E2E M9 Hardening ${Date.now()}`, description: 'M9 platform checks' },
  });
  const project = (await projectResponse.json()) as { id: string };
  const ssrf = await request.post(`${API}/projects/${project.id}/system-model/import-openapi`, {
    headers,
    data: { sourceType: 'url', url: 'http://169.254.169.254/latest/meta-data' },
  });
  expect(ssrf.status()).toBe(400);
  expect((await ssrf.json()).error.message).toMatch(/SSRF blocked/);

  // Onboarding guide on a fresh project + 404 page
  await page.goto('/login');
  await page.getByPlaceholder('admin@example.com').fill(ADMIN_EMAIL);
  await page.getByPlaceholder('请输入密码').fill(ADMIN_PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/workbench/);

  await page.goto(`/projects/${project.id}`);
  await expect(page.getByText('快速开始')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: '去接口列表接入' }).click();
  await expect(page).toHaveURL(/tab=endpoints/);

  await page.goto('/this-page-does-not-exist');
  await expect(page.getByText('你访问的页面可能已被移动或删除。')).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole('button', { name: '返回项目管理' }).click();
  await expect(page).toHaveURL(/\/projects/);
});

test('M9 journey: generate → API run/report → change sync/apply → defect loop → overview', async ({
  request,
}) => {
  test.setTimeout(180_000);
  const headers = await authHeaders(request);

  const project = (await (
    await request.post(`${API}/projects`, {
      headers,
      data: { name: `E2E M9 Journey ${Date.now()}`, description: 'M9 full journey' },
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
  expect(
    (
      await request.post(`${API}/projects/${projectId}/system-model/import-openapi`, {
        headers,
        data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
      })
    ).ok(),
  ).toBeTruthy();

  const planTask = (await (
    await request.post(`${API}/projects/${projectId}/generation-tasks`, {
      headers,
      data: { type: 'test_plan' },
    })
  ).json()) as { id: string };
  await waitTask(request, headers, projectId, planTask.id);
  const casesTask = (await (
    await request.post(`${API}/projects/${projectId}/generation-tasks`, {
      headers,
      data: { type: 'api_cases' },
    })
  ).json()) as { id: string };
  await waitTask(request, headers, projectId, casesTask.id);

  const cases = (await (
    await request.get(`${API}/projects/${projectId}/test-cases?page=1&pageSize=100`, { headers })
  ).json()) as { items: Array<{ id: string; method: string; path: string; scenario: string }> };
  const pick = (method: string, path: string, scenario: string) => {
    const found = cases.items.find(
      (item) => item.method === method && item.path === path && item.scenario === scenario,
    );
    if (!found) throw new Error(`case not found: ${method} ${path} ${scenario}`);
    return found.id;
  };
  const suite = (await (
    await request.post(`${API}/projects/${projectId}/suites`, {
      headers,
      data: {
        name: 'm9-smoke-suite',
        type: 'smoke',
        caseIds: [
          pick('GET', '/health', 'positive'),
          pick('POST', '/auth/login', 'positive'),
          pick('GET', '/todos', 'positive'),
          pick('POST', '/todos', 'positive'),
        ],
      },
    })
  ).json()) as { id: string };

  const run = (await (
    await request.post(`${API}/projects/${projectId}/suites/${suite.id}/run`, {
      headers,
      data: { environmentId: undefined },
    })
  ).json()) as { id: string };
  const finishedRun = await waitRun(request, headers, projectId, run.id);
  expect(finishedRun.status).toBe('succeeded');
  const report = (await (
    await request.get(`${API}/projects/${projectId}/runs/${run.id}/report`, { headers })
  ).json()) as { summary: { passed: number; failed: number; endpointCoverage: { ratio: number } } };
  expect(report.summary.passed).toBeGreaterThanOrEqual(4);
  expect(report.summary.failed).toBe(0);
  expect(report.summary.endpointCoverage.ratio).toBeGreaterThan(0);

  // Change sync: analyze v2 OpenAPI, apply new model version
  const v2 = readFileSync(
    resolve(process.cwd(), 'examples/sample-openapi/todo-api-v2.yaml'),
    'utf8',
  );
  const event = (await (
    await request.post(`${API}/projects/${projectId}/change-events/openapi`, {
      headers,
      data: { content: v2, filename: 'todo-api-v2.yaml' },
    })
  ).json()) as { id: string; status: string; diff?: { summary?: { total?: number } } };
  expect(event.status).toBe('analyzed');
  expect(event.diff?.summary?.total ?? 0).toBeGreaterThan(0);
  const eventDetail = (await (
    await request.get(`${API}/projects/${projectId}/change-events/${event.id}`, { headers })
  ).json()) as { proposals?: unknown[] };
  expect((eventDetail.proposals ?? []).length).toBeGreaterThan(0);
  const applied = await request.post(
    `${API}/projects/${projectId}/change-events/${event.id}/apply`,
    { headers },
  );
  expect(applied.ok()).toBeTruthy();

  // Defect loop: create → transition → closed
  const defect = (await (
    await request.post(`${API}/projects/${projectId}/defects`, {
      headers,
      data: {
        title: 'M9 缺陷闭环验证',
        description: 'created by M9 journey E2E',
        severity: 'major',
        priority: 'high',
        caseId: pick('GET', '/todos', 'positive'),
      },
    })
  ).json()) as { id: string; status: string };
  expect(defect.status).toBe('new');
  for (const status of ['in_progress', 'fixed', 'verified', 'closed']) {
    const transitioned = await request.post(
      `${API}/projects/${projectId}/defects/${defect.id}/transition`,
      { headers, data: { status, comment: `M9 → ${status}` } },
    );
    expect(transitioned.ok()).toBeTruthy();
  }
  const closedDefect = (await (
    await request.get(`${API}/projects/${projectId}/defects/${defect.id}`, { headers })
  ).json()) as { status: string };
  expect(closedDefect.status).toBe('closed');

  // Overview metrics & project list sync status
  const overview = (await (
    await request.get(`${API}/projects/${projectId}/overview`, { headers })
  ).json()) as {
    counts: {
      endpoints: number;
      testPlans: number;
      testCases: number;
      suites: number;
      runs: number;
      runsSucceeded: number;
      defects: number;
      openDefects: number;
    };
    sync: { status: string };
  };
  expect(overview.counts.endpoints).toBeGreaterThan(0);
  expect(overview.counts.testPlans).toBeGreaterThanOrEqual(1);
  expect(overview.counts.testCases).toBeGreaterThanOrEqual(4);
  expect(overview.counts.suites).toBeGreaterThanOrEqual(1);
  expect(overview.counts.runs).toBeGreaterThanOrEqual(1);
  expect(overview.counts.runsSucceeded).toBeGreaterThanOrEqual(1);
  expect(overview.counts.defects).toBeGreaterThanOrEqual(1);
  expect(overview.counts.openDefects).toBe(0);
  expect(['unlinked', 'pending', 'synced', 'syncing']).toContain(overview.sync.status);

  const projectList = (await (
    await request.get(`${API}/projects?page=1&pageSize=100`, { headers })
  ).json()) as { items: Array<{ id: string; syncStatus: string }> };
  const listed = projectList.items.find((item) => item.id === projectId);
  expect(listed?.syncStatus).toBeTruthy();
});

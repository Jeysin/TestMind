import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type APIRequestContext, test } from '@playwright/test';

const API = 'http://127.0.0.1:3000/api';
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

interface CaseRecord {
  id: string;
  name: string;
  method: string;
  path: string;
  status: string;
  planId: string | null;
  planIds?: string[];
}

interface PlanRecord {
  id: string;
  name: string;
  updatedAt: string;
  caseCount: number;
  approvedCaseCount: number;
}

interface RunRecord {
  id: string;
  planId: string | null;
  planName?: string | null;
  planSnapshot: { name?: string };
  status: string;
  stats: {
    planEvaluation?: {
      passed: boolean;
      reasons: string[];
    } | null;
  };
}

interface ReportRecord {
  run: RunRecord & { planId: string | null };
  summary: {
    planEvaluation?: {
      passed: boolean;
      reasons: string[];
    } | null;
  };
  results: Array<{
    caseId: string | null;
    caseName: string;
    caseSnapshot?: Record<string, unknown>;
  }>;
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
    const task = (await response.json()) as {
      status: string;
      error?: string | null;
      result?: Record<string, unknown>;
    };
    if (task.status === 'succeeded') return task;
    if (task.status === 'failed' || task.status === 'cancelled') {
      throw new Error(`generation task ${taskId} ended with ${task.status}: ${task.error ?? ''}`);
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
  }
  throw new Error(`generation task ${taskId} timed out`);
}

async function waitForRun(
  request: APIRequestContext,
  headers: Record<string, string>,
  projectId: string,
  runId: string,
) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    const response = await request.get(`${API}/projects/${projectId}/runs/${runId}`, { headers });
    const run = (await response.json()) as RunRecord;
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) return run;
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 500));
  }
  throw new Error(`run ${runId} timed out`);
}

test('test plan loop: multi-plan association, scoped generation, execution and evaluation', async ({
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

  const projectResponse = await request.post(`${API}/projects`, {
    headers,
    data: { name: `E2E Plan Loop ${Date.now()}`, description: 'Plan loop integration' },
  });
  expect(projectResponse.status()).toBe(201);
  const projectId = ((await projectResponse.json()) as { id: string }).id;

  const spec = readFileSync(resolve(process.cwd(), 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  const importResponse = await request.post(
    `${API}/projects/${projectId}/system-model/import-openapi`,
    { headers, data: { sourceType: 'file', filename: 'todo-api.yaml', content: spec } },
  );
  expect(importResponse.ok()).toBeTruthy();

  const createPlan = async (name: string, endpoints: string[]) => {
    const response = await request.post(`${API}/projects/${projectId}/test-plans`, {
      headers,
      data: {
        name,
        riskLevel: 'high',
        scope: { endpoints, excluded: [] },
        strategy: { approach: 'Risk-first', scenarios: ['positive'] },
        passCriteria: { minPassRate: 1, minCoverage: 0.5, maxHighRiskFailures: 0 },
      },
    });
    expect(response.status()).toBe(201);
    return (await response.json()) as PlanRecord;
  };
  const planA = await createPlan(`Plan A ${Date.now()}`, ['GET /todos', 'POST /todos']);
  const planB = await createPlan(`Plan B ${Date.now()}`, ['GET /todos/{id}']);

  const manualCaseResponse = await request.post(`${API}/projects/${projectId}/test-cases`, {
    headers,
    data: {
      name: 'Manual todo list case',
      method: 'GET',
      path: '/todos',
      scenario: 'positive',
      assertions: [{ type: 'status', expected: 200 }],
    },
  });
  expect(manualCaseResponse.status()).toBe(201);
  const manualCase = (await manualCaseResponse.json()) as CaseRecord;

  // One case can be linked to multiple plans.
  for (const plan of [planA, planB]) {
    const attach = await request.post(`${API}/projects/${projectId}/test-plans/${plan.id}/cases`, {
      headers,
      data: { caseIds: [manualCase.id] },
    });
    expect(attach.status()).toBe(201);
  }
  const manualDetail = (await (
    await request.get(`${API}/projects/${projectId}/test-cases/${manualCase.id}`, { headers })
  ).json()) as CaseRecord;
  expect(manualDetail.planIds).toEqual(expect.arrayContaining([planA.id, planB.id]));

  const plansList = (await (
    await request.get(`${API}/projects/${projectId}/test-plans`, { headers })
  ).json()) as { items: PlanRecord[] };
  expect(plansList.items.find((item) => item.id === planA.id)?.caseCount).toBe(1);
  expect(plansList.items.find((item) => item.id === planB.id)?.caseCount).toBe(1);

  // AI generation in a plan must stay inside the plan scope, draft-only, and auto-linked.
  const taskResponse = await request.post(`${API}/projects/${projectId}/generation-tasks`, {
    headers,
    data: { type: 'api_cases', planId: planA.id },
  });
  expect(taskResponse.status()).toBe(201);
  const task = (await taskResponse.json()) as { id: string };
  const finished = await waitForTask(request, headers, projectId, task.id);
  const result = finished.result ?? {};
  expect(result.planId).toBe(planA.id);
  const generatedIds = Array.isArray(result.caseIds) ? result.caseIds.map(String) : [];
  expect(generatedIds.length).toBeGreaterThan(0);

  const revisionTaskResponse = await request.post(`${API}/projects/${projectId}/generation-tasks`, {
    headers,
    data: { type: 'test_plan', planId: planA.id, prompt: '补充鉴权场景的验证说明' },
  });
  expect(revisionTaskResponse.status()).toBe(201);
  const revisionTask = (await revisionTaskResponse.json()) as { id: string };
  const revisionFinished = await waitForTask(request, headers, projectId, revisionTask.id);
  expect(revisionFinished.result?.planId).toBe(planA.id);
  expect(revisionFinished.result?.updated).toBe(true);
  const revisedPlan = (await (
    await request.get(`${API}/projects/${projectId}/test-plans/${planA.id}`, { headers })
  ).json()) as PlanRecord & { summary: string };
  expect(revisedPlan.id).toBe(planA.id);
  expect(revisedPlan.updatedAt).not.toBe(planA.updatedAt);
  expect(revisedPlan.summary).not.toMatch(/通过率|覆盖率/);

  const planACases = (await (
    await request.get(`${API}/projects/${projectId}/test-plans/${planA.id}/cases`, { headers })
  ).json()) as { items: CaseRecord[] };
  const allowed = new Set(['GET /todos', 'POST /todos']);
  for (const item of planACases.items) {
    expect(allowed.has(`${item.method.toUpperCase()} ${item.path}`)).toBe(true);
  }
  for (const id of generatedIds) {
    const generated = planACases.items.find((item) => item.id === id);
    expect(generated).toBeTruthy();
    expect(generated?.status).toBe('draft');
  }

  // A plan without approved cases must reject execution instead of creating an empty run.
  const envResponse = await request.post(`${API}/projects/${projectId}/environments`, {
    headers,
    data: { name: 'Local', baseUrl: 'http://127.0.0.1:3000/api' },
  });
  expect(envResponse.status()).toBe(201);
  const environmentId = ((await envResponse.json()) as { id: string }).id;
  const emptyRun = await request.post(`${API}/projects/${projectId}/test-plans/${planA.id}/runs`, {
    headers,
    data: { environmentId },
  });
  expect(emptyRun.status()).toBe(400);

  const approveResponse = await request.post(`${API}/projects/${projectId}/test-cases/bulk-approve`, {
    headers,
    data: { caseIds: planACases.items.map((item) => item.id) },
  });
  expect(approveResponse.ok()).toBeTruthy();

  const runResponse = await request.post(`${API}/projects/${projectId}/test-plans/${planA.id}/runs`, {
    headers,
    data: { environmentId, name: 'Plan A regression' },
  });
  expect(runResponse.status()).toBe(201);
  const createdRun = (await runResponse.json()) as RunRecord;
  expect(createdRun.planId).toBe(planA.id);
  expect(createdRun.planSnapshot?.name).toBe(planA.name);
  const finishedRun = await waitForRun(request, headers, projectId, createdRun.id);
  expect(finishedRun.stats.planEvaluation).toBeTruthy();
  expect(typeof finishedRun.stats.planEvaluation?.passed).toBe('boolean');
  expect(Array.isArray(finishedRun.stats.planEvaluation?.reasons)).toBe(true);

  const planRuns = (await (
    await request.get(`${API}/projects/${projectId}/test-plans/${planA.id}/runs`, { headers })
  ).json()) as { items: RunRecord[] };
  expect(planRuns.items.some((item) => item.id === createdRun.id)).toBe(true);

  const firstReport = (await (
    await request.get(`${API}/projects/${projectId}/runs/${createdRun.id}/report`, { headers })
  ).json()) as ReportRecord;
  expect(firstReport.summary.planEvaluation).toBeTruthy();
  expect(firstReport.results.length).toBeGreaterThan(0);
  expect(firstReport.results[0].caseSnapshot).toBeTruthy();

  // Deleting a case must not affect historical result traceability.
  const deletedTarget = firstReport.results.find((item) => item.caseId);
  expect(deletedTarget).toBeTruthy();
  const deletedName = deletedTarget?.caseName ?? '';
  const deleteCaseResponse = await request.delete(
    `${API}/projects/${projectId}/test-cases/${deletedTarget?.caseId}`,
    { headers },
  );
  expect(deleteCaseResponse.ok()).toBeTruthy();
  const secondReport = (await (
    await request.get(`${API}/projects/${projectId}/runs/${createdRun.id}/report`, { headers })
  ).json()) as ReportRecord;
  expect(secondReport.results.some((item) => item.caseName === deletedName)).toBe(true);

  // Deleting plans cleans associations without leaving dangling references.
  const deletePlanA = await request.delete(`${API}/projects/${projectId}/test-plans/${planA.id}`, {
    headers,
  });
  expect(deletePlanA.ok()).toBeTruthy();
  const afterDeleteDetail = (await (
    await request.get(`${API}/projects/${projectId}/test-cases/${manualCase.id}`, { headers })
  ).json()) as CaseRecord;
  expect(afterDeleteDetail.planIds).toEqual([planB.id]);

  const deletePlanB = await request.delete(`${API}/projects/${projectId}/test-plans/${planB.id}`, {
    headers,
  });
  expect(deletePlanB.ok()).toBeTruthy();
  const finalDetail = (await (
    await request.get(`${API}/projects/${projectId}/test-cases/${manualCase.id}`, { headers })
  ).json()) as CaseRecord;
  expect(finalDetail.planIds).toEqual([]);
  expect(finalDetail.planId).toBeNull();
});

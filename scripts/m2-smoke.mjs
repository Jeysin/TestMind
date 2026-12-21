#!/usr/bin/env node
/**
 * M2 API smoke test: system model ingestion (OpenAPI + Git), AI generation tasks,
 * validation, review workflow.
 */
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.TESTMIND_SERVER_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function request(path, { method = 'GET', token, body, expectedStatus } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE_URL}/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (expectedStatus !== undefined) {
    assert(
      response.status === expectedStatus,
      `${method} ${path} expected ${expectedStatus}, got ${response.status}: ${text.slice(0, 300)}`,
    );
  } else if (!response.ok) {
    throw new Error(`${method} ${path} failed with ${response.status}: ${text.slice(0, 300)}`);
  }
  return { status: response.status, data };
}

async function waitTask(token, projectId, taskId, timeoutMs = 30000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/generation-tasks/${taskId}`, { token });
    if (['succeeded', 'failed', 'cancelled'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) throw new Error(`task ${taskId} timed out`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
  }
}

async function main() {
  console.log(`[m2-smoke] target: ${BASE_URL}`);

  const status = await request('/auth/setup-status');
  let auth;
  if (status.data.setupRequired) {
    auth = (
      await request('/auth/setup', {
        method: 'POST',
        body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
        expectedStatus: 201,
      })
    ).data;
  } else {
    auth = (
      await request('/auth/login', {
        method: 'POST',
        body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        expectedStatus: 201,
      })
    ).data;
  }
  const token = auth.accessToken;

  const project = (
    await request('/projects', {
      method: 'POST',
      token,
      body: { name: `M2 Smoke ${Date.now()}`, description: 'M2 smoke test' },
      expectedStatus: 201,
    })
  ).data;
  const projectId = project.id;

  // 1. Git repository ingestion using a temporary remote served by `git daemon`.
  // TestMind only accepts remote Git URLs, so local paths are intentionally rejected.
  const tempWork = mkdtempSync(join(tmpdir(), 'testmind-m2-repo-'));
  const tempRepo = join(tempWork, 'src');
  const bareRepo = join(tempWork, 'repo.git');
  let gitDaemon;
  try {
    cpSync(resolve(ROOT, 'examples/sample-repo'), tempRepo, { recursive: true });
    execFileSync('git', ['init'], { cwd: tempRepo, stdio: 'ignore' });
    execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: tempRepo });
    execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: tempRepo });
    execFileSync('git', ['config', 'user.name', 'Smoke'], { cwd: tempRepo });
    execFileSync('git', ['add', '.'], { cwd: tempRepo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tempRepo, stdio: 'ignore' });
    execFileSync('git', ['clone', '--bare', tempRepo, bareRepo], { stdio: 'ignore' });

    const port = await new Promise((resolvePort) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        const picked = typeof address === 'object' && address ? address.port : 0;
        probe.close(() => resolvePort(picked));
      });
    });
    gitDaemon = spawn(
      'git',
      [
        'daemon',
        '--reuseaddr',
        '--export-all',
        `--base-path=${tempWork}`,
        '--listen=127.0.0.1',
        `--port=${port}`,
        tempWork,
      ],
      { stdio: 'ignore' },
    );
    await new Promise((resolveReady) => setTimeout(resolveReady, 500));

    const remoteUrl = `git://127.0.0.1:${port}/repo.git`;
    await request(`/projects/${projectId}`, {
      method: 'PATCH',
      token,
      body: { repoUrl: remoteUrl, repoBranch: 'main' },
      expectedStatus: 200,
    });
    // Local paths are rejected by design.
    const localPathRejected = await request(`/projects/${projectId}`, {
      method: 'PATCH',
      token,
      body: { repoUrl: tempRepo },
      expectedStatus: 400,
    });
    assert(localPathRejected.data?.error, 'local repo path rejected');

    const gitModel = (
      await request(`/projects/${projectId}/system-model/connect-git`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(gitModel.version === 1, 'git model version 1');
    assert(gitModel.endpoints.length >= 6, `git parsed endpoints: ${gitModel.endpoints.length}`);
    assert(gitModel.sourceType === 'git', 'git source type');
    assert(
      gitModel.sourceRef.includes('repo.git#main@'),
      'git source ref uses project repo config',
    );
    console.log(`[m2-smoke] Git ingestion ok (${gitModel.endpoints.length} endpoints)`);
    await request(`/projects/${projectId}`, {
      method: 'PATCH',
      token,
      body: { repoUrl: '' },
      expectedStatus: 200,
    });
  } finally {
    if (gitDaemon) gitDaemon.kill();
    rmSync(tempWork, { recursive: true, force: true });
  }

  // 2. OpenAPI ingestion (paste content from sample spec)
  const specContent = readFileSync(resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'), 'utf8');
  const model = (
    await request(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      token,
      body: { sourceType: 'file', filename: 'todo-api.yaml', content: specContent },
      expectedStatus: 201,
    })
  ).data;
  assert(model.version === 2, 'openapi model version 2');
  assert(model.endpoints.length >= 8, `openapi endpoints: ${model.endpoints.length}`);
  assert(model.flows.length >= 2, 'flows generated');
  assert(model.riskProfile.high >= 1, 'risk profile computed');
  const latest = (await request(`/projects/${projectId}/system-model`, { token })).data.model;
  assert(latest.id === model.id, 'latest model returned');
  console.log(
    `[m2-smoke] OpenAPI ingestion ok (${model.endpoints.length} endpoints, ${model.flows.length} flows)`,
  );

  // 3. Generate test plan
  const planTask = (
    await request(`/projects/${projectId}/generation-tasks`, {
      method: 'POST',
      token,
      body: { type: 'test_plan' },
      expectedStatus: 201,
    })
  ).data;
  const finishedPlanTask = await waitTask(token, projectId, planTask.id);
  assert(finishedPlanTask.status === 'succeeded', `plan task: ${finishedPlanTask.error ?? ''}`);
  const planId = finishedPlanTask.result.planId;
  assert(Boolean(planId), 'plan id in task result');
  const plans = (await request(`/projects/${projectId}/test-plans`, { token })).data.items;
  assert(
    plans.some((plan) => plan.id === planId),
    'plan listed',
  );
  await request(`/projects/${projectId}/test-plans/${planId}/approve`, { method: 'POST', token });
  console.log('[m2-smoke] test plan generation + approval ok');

  // 4. Generate API cases
  const casesTask = (
    await request(`/projects/${projectId}/generation-tasks`, {
      method: 'POST',
      token,
      body: { type: 'api_cases', planId },
      expectedStatus: 201,
    })
  ).data;
  const finishedCasesTask = await waitTask(token, projectId, casesTask.id, 60000);
  assert(finishedCasesTask.status === 'succeeded', `cases task: ${finishedCasesTask.error ?? ''}`);
  const result = finishedCasesTask.result;
  console.log(
    `[m2-smoke] cases generated=${result.generatedCount} saved=${result.savedCount} rejected=${result.rejectedCount} duplicates=${result.duplicateCount} coverage=${Math.round((result.coverage?.ratio ?? 0) * 100)}%`,
  );
  assert(result.savedCount >= 30, `expected >= 30 saved cases, got ${result.savedCount}`);
  assert(result.coverage.ratio === 1, 'coverage 100%');

  const cases = (await request(`/projects/${projectId}/test-cases?page=1&pageSize=200`, { token }))
    .data;
  assert(cases.items.length >= 30, 'cases listed');
  assert(
    cases.items.every((item) => item.status === 'draft'),
    'generated cases are drafts',
  );
  assert(
    cases.items.every((item) => item.assertions.length > 0),
    'all cases have assertions',
  );

  // 5. Review workflow: edit, approve one, bulk approve, reject one
  const first = cases.items[0];
  const updated = (
    await request(`/projects/${projectId}/test-cases/${first.id}`, {
      method: 'PATCH',
      token,
      body: { description: 'Reviewed by M2 smoke test' },
    })
  ).data;
  assert(updated.description === 'Reviewed by M2 smoke test', 'case updated');
  await request(`/projects/${projectId}/test-cases/${first.id}/approve`, { method: 'POST', token });
  const second = cases.items[1];
  await request(`/projects/${projectId}/test-cases/${second.id}/reject`, { method: 'POST', token });
  const bulk = (
    await request(`/projects/${projectId}/test-cases/bulk-approve`, {
      method: 'POST',
      token,
      body: {},
    })
  ).data;
  assert(bulk.approved >= 30, `bulk approved ${bulk.approved}`);
  const approved = (
    await request(`/projects/${projectId}/test-cases?status=approved&page=1&pageSize=200`, {
      token,
    })
  ).data;
  assert(approved.items.length >= 30, 'approved cases listed');
  console.log(`[m2-smoke] review workflow ok (approved=${approved.items.length})`);

  console.log('[m2-smoke] ALL CHECKS PASSED');
}

main().catch((error) => {
  console.error('[m2-smoke] FAILED:', error.message);
  process.exitCode = 1;
});

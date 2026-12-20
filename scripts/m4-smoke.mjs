#!/usr/bin/env node
/**
 * M4 API smoke test: defect management closed loop.
 * Covers: one-click defect from failed result (with evidence & links), manual defect CRUD,
 * comments/activities, links, status machine & permissions, case version traceability,
 * regression fail -> reopen / pass -> verified -> closed, defect summary in run reports.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.TESTMIND_SERVER_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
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

async function waitTask(token, projectId, taskId, timeoutMs = 60000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/generation-tasks/${taskId}`, { token });
    if (['succeeded', 'failed', 'cancelled'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) throw new Error(`task ${taskId} timed out`);
    await sleep(300);
  }
}

async function waitRun(token, projectId, runId, timeoutMs = 30000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/runs/${runId}`, { token });
    if (['succeeded', 'failed', 'cancelled'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`run ${runId} timed out (status=${data.status})`);
    }
    await sleep(200);
  }
}

function createMockTodoServer() {
  const state = { fixed: false };
  const seed = () => ({ id: '1', title: 'Sample todo', status: 'open', priority: 3 });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    for await (const _chunk of req) {
      // drain request body
    }
    const send = (status, payload) => {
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
    if (method === 'GET' && url.pathname === '/todos') {
      return send(200, [seed()]);
    }
    if (method === 'GET' && url.pathname.startsWith('/todos/')) {
      if (state.fixed) {
        const id = url.pathname.split('/')[2];
        return send(200, { id, title: 'Fixed todo', status: 'open' });
      }
      return url.pathname === '/todos/1' ? send(200, seed()) : send(404, { error: 'not found' });
    }
    return send(404, { error: 'route not found' });
  });
  return { server, state };
}

async function main() {
  console.log(`[m4-smoke] target: ${BASE_URL}`);
  const { server: mockServer, state: mockState } = createMockTodoServer();
  await new Promise((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}`;
  console.log(`[m4-smoke] mock todo API: ${mockBaseUrl}`);

  try {
    // 0. Auth
    const setupStatus = await request('/auth/setup-status');
    let auth;
    if (setupStatus.data.setupRequired) {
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
    const adminUserId = auth.user.id;

    // 1. Project setup + OpenAPI + generated cases
    const project = (
      await request('/projects', {
        method: 'POST',
        token,
        body: { name: `M4 Smoke ${Date.now()}`, description: 'M4 defect smoke' },
        expectedStatus: 201,
      })
    ).data;
    const projectId = project.id;
    const env = (
      await request(`/projects/${projectId}/environments`, {
        method: 'POST',
        token,
        body: { name: 'local', baseUrl: mockBaseUrl },
        expectedStatus: 201,
      })
    ).data;
    await request(`/projects/${projectId}/secrets`, {
      method: 'POST',
      token,
      body: { key: 'AUTH_TOKEN', value: 'mock-token', environmentId: env.id },
      expectedStatus: 201,
    });
    const specContent = readFileSync(
      resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'),
      'utf8',
    );
    await request(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      token,
      body: { sourceType: 'file', filename: 'todo-api.yaml', content: specContent },
      expectedStatus: 201,
    });
    const planTask = (
      await request(`/projects/${projectId}/generation-tasks`, {
        method: 'POST',
        token,
        body: { type: 'test_plan' },
        expectedStatus: 201,
      })
    ).data;
    await waitTask(token, projectId, planTask.id);
    const casesTask = (
      await request(`/projects/${projectId}/generation-tasks`, {
        method: 'POST',
        token,
        body: { type: 'api_cases' },
        expectedStatus: 201,
      })
    ).data;
    const finishedCases = await waitTask(token, projectId, casesTask.id);
    assert(finishedCases.status === 'succeeded', `cases task failed: ${finishedCases.error ?? ''}`);
    const caseList = (
      await request(`/projects/${projectId}/test-cases?page=1&pageSize=100`, { token })
    ).data;
    const brokenCase = caseList.items.find(
      (item) =>
        item.method === 'GET' && item.path === '/todos/{id}' && item.scenario === 'positive',
    );
    assert(brokenCase, 'GET /todos/{id} positive case exists');

    // Make the case fail against the mock (id 999 returns 404, assertion expects 200)
    const brokenCaseV2 = (
      await request(`/projects/${projectId}/test-cases/${brokenCase.id}`, {
        method: 'PATCH',
        token,
        body: {
          request: { ...brokenCase.request, pathParams: { id: '999' } },
          description: 'M4 smoke: intentionally broken case',
          changeSummary: '改为不存在的 id 以触发失败',
        },
        expectedStatus: 200,
      })
    ).data;
    assert(brokenCaseV2.version === 2, `broken case version: ${brokenCaseV2.version}`);

    // 2. Failing run
    const failRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: { caseIds: [brokenCase.id], environmentId: env.id, name: 'M4 failure run' },
        expectedStatus: 201,
      })
    ).data;
    const failFinished = await waitRun(token, projectId, failRun.id);
    assert(failFinished.status === 'failed', `fail run status: ${failFinished.status}`);
    const failReport = (
      await request(`/projects/${projectId}/runs/${failRun.id}/report`, { token })
    ).data;
    const failedResult = failReport.results[0];
    assert(failedResult.status === 'failed', 'failed result present');
    assert(
      failedResult.failedAssertions.some((item) => item.expected === 200 && item.actual === 404),
      'failure diagnosis expected vs actual',
    );
    console.log('[m4-smoke] failing run + report ok');

    // 3. One-click defect from failed result (auto evidence + links)
    const defect = (
      await request(`/projects/${projectId}/defects/from-result`, {
        method: 'POST',
        token,
        body: {
          resultId: failedResult.id,
          severity: 'major',
          priority: 'high',
          assigneeId: adminUserId,
          foundVersion: '1.0.0',
        },
        expectedStatus: 201,
      })
    ).data;
    assert(defect.code === 'BUG-1', `defect code: ${defect.code}`);
    assert(defect.status === 'new', 'defect initial status new');
    assert(defect.caseId === brokenCase.id, 'defect linked primary case');
    assert(defect.caseVersion === 2, `defect caseVersion: ${defect.caseVersion}`);
    assert(defect.runId === failRun.id, 'defect linked origin run');
    assert(defect.resultId === failedResult.id, 'defect linked origin result');
    assert(defect.evidence.caseVersion === 2, 'evidence captures case version');
    assert(defect.evidence.runId === failRun.id, 'evidence captures run id');
    assert(
      defect.evidence.failedAssertions.some((item) => item.expected === 200 && item.actual === 404),
      'evidence captures assertion diff',
    );
    assert(
      String(defect.evidence.request.url).includes('/todos/999'),
      'evidence captures request snapshot',
    );
    assert(defect.evidence.response.status === 404, 'evidence captures response snapshot');

    // Duplicate prevention for the same result while open
    await request(`/projects/${projectId}/defects/from-result`, {
      method: 'POST',
      token,
      body: { resultId: failedResult.id },
      expectedStatus: 409,
    });

    const detail = (await request(`/projects/${projectId}/defects/${defect.id}`, { token })).data;
    const linkTypes = detail.links.map((item) => item.targetType);
    assert(linkTypes.includes('case'), 'link case created');
    assert(linkTypes.includes('run'), 'link run created');
    assert(linkTypes.includes('result'), 'link result created');
    assert(linkTypes.includes('artifact'), 'link artifact created');
    assert(
      detail.activities.some((item) => item.type === 'created'),
      'created activity',
    );
    assert(detail.relatedCases.length === 1, 'related cases length 1');
    assert(detail.relatedCases[0].latestResult.status === 'failed', 'latest result attached');
    assert(detail.relatedCases[0].versionChanged === false, 'version not changed yet');
    assert(detail.allowedTransitions.includes('in_progress'), 'allowed transitions computed');
    assert(detail.regressionHint === null, 'no regression hint initially');
    console.log('[m4-smoke] one-click defect from result (evidence + links) ok');

    // 4. List / filters / stats / report summary
    const filtered = (
      await request(
        `/projects/${projectId}/defects?status=new&severity=major&assigneeId=${adminUserId}&page=1&pageSize=20`,
        { token },
      )
    ).data;
    assert(filtered.total === 1, `filtered total: ${filtered.total}`);
    const searched = (
      await request(`/projects/${projectId}/defects?q=BUG-1&page=1&pageSize=20`, { token })
    ).data;
    assert(
      searched.items.some((item) => item.id === defect.id),
      'search by code works',
    );
    const stats = (await request(`/projects/${projectId}/defects/stats`, { token })).data;
    assert(stats.total === 1 && stats.open === 1, 'stats total/open');
    assert(stats.bySeverity.major === 1, 'stats by severity major');
    assert(stats.unassigned === 0, 'stats unassigned 0');

    const reportWithDefect = (
      await request(`/projects/${projectId}/runs/${failRun.id}/report`, { token })
    ).data;
    assert(reportWithDefect.defects.total === 1, 'report defects total 1');
    assert(reportWithDefect.defects.items[0].code === 'BUG-1', 'report defects includes BUG-1');
    assert(reportWithDefect.summary.defects.open === 1, 'report summary defects open 1');
    console.log('[m4-smoke] defect list/filters/stats + report defect summary ok');

    // 5. Edit + assign + comment + permission check
    const memberEmail = `m4-member-${Date.now()}@example.com`;
    const member = (
      await request('/users', {
        method: 'POST',
        token,
        body: { email: memberEmail, password: 'Member12345!', name: 'M4 Member', role: 'user' },
        expectedStatus: 201,
      })
    ).data;
    await request(`/projects/${projectId}/members`, {
      method: 'POST',
      token,
      body: { email: memberEmail, role: 'member' },
      expectedStatus: 201,
    });
    const viewerEmail = `m4-viewer-${Date.now()}@example.com`;
    await request('/users', {
      method: 'POST',
      token,
      body: { email: viewerEmail, password: 'Viewer12345!', name: 'M4 Viewer', role: 'user' },
      expectedStatus: 201,
    });
    await request(`/projects/${projectId}/members`, {
      method: 'POST',
      token,
      body: { email: viewerEmail, role: 'viewer' },
      expectedStatus: 201,
    });
    const viewerAuth = (
      await request('/auth/login', {
        method: 'POST',
        body: { email: viewerEmail, password: 'Viewer12345!' },
        expectedStatus: 201,
      })
    ).data;
    await request(`/projects/${projectId}/defects`, {
      method: 'GET',
      token: viewerAuth.accessToken,
      expectedStatus: 200,
    });
    await request(`/projects/${projectId}/defects`, {
      method: 'POST',
      token: viewerAuth.accessToken,
      body: { title: 'viewer should not create' },
      expectedStatus: 403,
    });
    await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
      method: 'POST',
      token: viewerAuth.accessToken,
      body: { status: 'in_progress' },
      expectedStatus: 403,
    });

    const updated = (
      await request(`/projects/${projectId}/defects/${defect.id}`, {
        method: 'PATCH',
        token,
        body: {
          severity: 'critical',
          priority: 'urgent',
          assigneeId: member.id,
          fixedVersion: '1.1.0',
          description: 'Investigated by M4 smoke',
        },
        expectedStatus: 200,
      })
    ).data;
    assert(updated.severity === 'critical', 'severity updated');
    assert(updated.assigneeId === member.id, 'assignee updated');
    const afterEdit = (await request(`/projects/${projectId}/defects/${defect.id}`, { token }))
      .data;
    assert(afterEdit.assigneeName === 'M4 Member', 'assignee enriched');
    assert(
      afterEdit.activities.some((item) => item.type === 'assigned'),
      'assigned activity recorded',
    );
    assert(
      afterEdit.activities.some((item) => item.type === 'edited'),
      'edited activity recorded',
    );
    const comment = (
      await request(`/projects/${projectId}/defects/${defect.id}/comments`, {
        method: 'POST',
        token,
        body: { content: 'Root cause confirmed in backend validation' },
        expectedStatus: 201,
      })
    ).data;
    assert(comment.type === 'comment', 'comment activity type');
    const statsAfterEdit = (await request(`/projects/${projectId}/defects/stats`, { token })).data;
    assert(statsAfterEdit.bySeverity.critical === 1, 'stats by severity updated');
    console.log('[m4-smoke] edit/assign/comment + permissions ok');

    // 6. Status machine: new -> in_progress -> fixed, invalid transitions rejected
    await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
      method: 'POST',
      token,
      body: { status: 'in_progress', comment: '开始排查' },
      expectedStatus: 201,
    });
    await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
      method: 'POST',
      token,
      body: { status: 'closed' },
      expectedStatus: 409,
    });
    const fixed = (
      await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
        method: 'POST',
        token,
        body: { status: 'fixed', comment: '已修复校验逻辑', fixedVersion: '1.1.0' },
        expectedStatus: 201,
      })
    ).data;
    assert(fixed.status === 'fixed', `status after fix: ${fixed.status}`);
    assert(fixed.fixedVersion === '1.1.0', 'fixedVersion recorded');
    console.log('[m4-smoke] status machine (valid + invalid transitions) ok');

    // 7. Case version change keeps historical defect evidence traceable
    const brokenCaseV3 = (
      await request(`/projects/${projectId}/test-cases/${brokenCase.id}`, {
        method: 'PATCH',
        token,
        body: {
          description: 'M4 smoke: case updated after defect creation',
          tags: ['positive', 'm4-updated'],
          changeSummary: '缺陷创建后修改用例',
        },
        expectedStatus: 200,
      })
    ).data;
    assert(brokenCaseV3.version === 3, `case version after update: ${brokenCaseV3.version}`);
    const afterCaseChange = (
      await request(`/projects/${projectId}/defects/${defect.id}`, { token })
    ).data;
    assert(afterCaseChange.evidence.caseVersion === 2, 'historical evidence keeps case version 2');
    assert(afterCaseChange.caseVersion === 2, 'defect caseVersion stays 2');
    assert(afterCaseChange.relatedCases[0].currentVersion === 3, 'related case current version 3');
    assert(
      afterCaseChange.relatedCases[0].defectCaseVersion === 2,
      'related case defect version 2',
    );
    assert(afterCaseChange.relatedCases[0].versionChanged === true, 'version change detected');
    assert(
      afterCaseChange.relatedCases[0].latestResult.caseVersion === 2,
      'historical result still shows version 2',
    );
    console.log('[m4-smoke] case version traceability ok');

    // 8. Regression fails -> defect reopened with recurrence hint
    const failedRegression = (
      await request(`/projects/${projectId}/defects/${defect.id}/regression`, {
        method: 'POST',
        token,
        body: { environmentId: env.id, timeoutMs: 15000 },
        expectedStatus: 201,
      })
    ).data;
    assert(failedRegression.run.status === 'failed', 'regression run failed');
    assert(failedRegression.run.trigger === 'defect_regression', 'regression trigger recorded');
    assert(failedRegression.outcome === 'failed', 'regression outcome failed');
    assert(
      failedRegression.defect.status === 'reopened',
      'defect reopened after failed regression',
    );
    assert(failedRegression.defect.reopenCount === 1, 'reopenCount 1');
    assert(
      failedRegression.defect.lastRegressionStatus === 'failed',
      'lastRegressionStatus failed',
    );
    assert(failedRegression.hint.includes('复发'), 'recurrence hint returned');
    assert(
      failedRegression.defect.activities.some((item) => item.type === 'regression_failed'),
      'regression_failed activity recorded',
    );
    const regressionReport = (
      await request(`/projects/${projectId}/runs/${failedRegression.run.id}/report`, { token })
    ).data;
    assert(
      regressionReport.defects.items.some((item) => item.code === 'BUG-1'),
      'regression run report includes defect',
    );
    console.log('[m4-smoke] failed regression -> reopened + recurrence hint ok');

    // 9. Fix the service -> regression passes -> verified -> close
    mockState.fixed = true;
    const passedRegression = (
      await request(`/projects/${projectId}/defects/${defect.id}/regression`, {
        method: 'POST',
        token,
        body: { environmentId: env.id, timeoutMs: 15000 },
        expectedStatus: 201,
      })
    ).data;
    assert(passedRegression.run.status === 'succeeded', 'regression run succeeded');
    assert(passedRegression.outcome === 'passed', 'regression outcome passed');
    assert(
      passedRegression.defect.status === 'verified',
      'defect verified after passed regression',
    );
    assert(
      passedRegression.defect.lastRegressionStatus === 'passed',
      'lastRegressionStatus passed',
    );
    assert(passedRegression.hint.includes('可关闭'), 'close-ready hint returned');
    assert(passedRegression.defect.canClose === true, 'canClose true');
    assert(
      passedRegression.defect.activities.some((item) => item.type === 'regression_passed'),
      'regression_passed activity recorded',
    );

    const closed = (
      await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
        method: 'POST',
        token,
        body: { status: 'closed', comment: '回归通过，关闭缺陷' },
        expectedStatus: 201,
      })
    ).data;
    assert(closed.status === 'closed', 'defect closed');
    assert(Boolean(closed.closedAt), 'closedAt set');
    const statsClosed = (await request(`/projects/${projectId}/defects/stats`, { token })).data;
    assert(statsClosed.open === 0 && statsClosed.closed === 1, 'stats after close');
    await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
      method: 'POST',
      token,
      body: { status: 'fixed' },
      expectedStatus: 409,
    });

    // Closed defect fails regression again -> reopened (recurrence)
    mockState.fixed = false;
    const recurrence = (
      await request(`/projects/${projectId}/defects/${defect.id}/regression`, {
        method: 'POST',
        token,
        body: { environmentId: env.id, timeoutMs: 15000 },
        expectedStatus: 201,
      })
    ).data;
    assert(recurrence.defect.status === 'reopened', 'closed defect reopened on regression failure');
    assert(recurrence.defect.reopenCount === 2, 'reopenCount 2');
    assert(recurrence.hint.includes('复发'), 'recurrence hint after close');

    // Fix again -> verified -> closed
    mockState.fixed = true;
    const recovered = (
      await request(`/projects/${projectId}/defects/${defect.id}/regression`, {
        method: 'POST',
        token,
        body: { environmentId: env.id, timeoutMs: 15000 },
        expectedStatus: 201,
      })
    ).data;
    assert(recovered.defect.status === 'verified', 'defect verified again');
    await request(`/projects/${projectId}/defects/${defect.id}/transition`, {
      method: 'POST',
      token,
      body: { status: 'closed' },
      expectedStatus: 201,
    });
    console.log('[m4-smoke] passed regression -> verified -> closed + recurrence reopen ok');

    // 10. Manual defect CRUD + comment + link/unlink + delete
    const manual = (
      await request(`/projects/${projectId}/defects`, {
        method: 'POST',
        token,
        body: {
          title: 'Manual defect: docs mismatch',
          description: 'Created manually in smoke test',
          severity: 'minor',
          priority: 'low',
          caseId: brokenCase.id,
          environmentId: env.id,
          foundVersion: '1.0.0',
          tags: ['docs'],
        },
        expectedStatus: 201,
      })
    ).data;
    assert(manual.code === 'BUG-2', `manual defect code: ${manual.code}`);
    const manualDetail = (await request(`/projects/${projectId}/defects/${manual.id}`, { token }))
      .data;
    assert(
      manualDetail.links.some((item) => item.targetType === 'case'),
      'manual case link',
    );
    assert(
      manualDetail.evidence && Object.keys(manualDetail.evidence).length === 0,
      'manual has empty evidence',
    );

    const linked = (
      await request(`/projects/${projectId}/defects/${manual.id}/links`, {
        method: 'POST',
        token,
        body: { targetType: 'run', targetId: failRun.id },
        expectedStatus: 201,
      })
    ).data;
    assert(linked.targetType === 'run', 'manual run link added');
    const detailWithLink = (await request(`/projects/${projectId}/defects/${manual.id}`, { token }))
      .data;
    assert(
      detailWithLink.links.some((item) => item.targetType === 'run'),
      'run link listed in detail',
    );
    await request(`/projects/${projectId}/defects/${manual.id}/links/${linked.id}`, {
      method: 'DELETE',
      token,
      expectedStatus: 200,
    });
    const detailAfterUnlink = (
      await request(`/projects/${projectId}/defects/${manual.id}`, { token })
    ).data;
    assert(!detailAfterUnlink.links.some((item) => item.targetType === 'run'), 'run link removed');
    const editedManual = (
      await request(`/projects/${projectId}/defects/${manual.id}`, {
        method: 'PATCH',
        token,
        body: { title: 'Manual defect: docs mismatch (edited)', severity: 'trivial' },
        expectedStatus: 200,
      })
    ).data;
    assert(editedManual.severity === 'trivial', 'manual defect edited');
    const activities = (
      await request(`/projects/${projectId}/defects/${manual.id}/activities`, { token })
    ).data;
    assert(
      activities.items.some((item) => item.type === 'linked'),
      'linked activity',
    );
    assert(
      activities.items.some((item) => item.type === 'unlinked'),
      'unlinked activity',
    );
    await request(`/projects/${projectId}/defects/${manual.id}`, {
      method: 'DELETE',
      token,
      expectedStatus: 200,
    });
    await request(`/projects/${projectId}/defects/${manual.id}`, {
      method: 'GET',
      token,
      expectedStatus: 404,
    });
    console.log('[m4-smoke] manual defect CRUD + link/unlink + activities ok');

    // 11. Public shared report includes defect summary
    const share = (
      await request(`/projects/${projectId}/runs/${failRun.id}/share`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    const shared = await request(`/public/runs/${share.shareToken}`, { expectedStatus: 200 });
    assert(shared.data.defects.total === 1, 'shared report includes defects');
    assert(shared.data.defects.items[0].code === 'BUG-1', 'shared report defect item');
    console.log('[m4-smoke] shared report defect summary ok');

    // 12. Project overview defect counts
    const overview = (await request(`/projects/${projectId}/overview`, { token })).data;
    assert(overview.counts.defects === 1, `overview defects: ${overview.counts.defects}`);
    assert(
      overview.counts.openDefects === 0,
      `overview openDefects: ${overview.counts.openDefects}`,
    );

    console.log('[m4-smoke] ALL CHECKS PASSED');
  } finally {
    await new Promise((resolveClose) => mockServer.close(() => resolveClose()));
  }
}

main().catch((error) => {
  console.error('[m4-smoke] FAILED:', error.message);
  process.exitCode = 1;
});

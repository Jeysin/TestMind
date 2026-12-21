#!/usr/bin/env node
/**
 * M5 API smoke test: change awareness & test case sync.
 * Covers: OpenAPI change detection (diff + impact + AI/fixture proposals), proposal accept/reject
 * with new case version, new case creation, apply new system model version, affected suite rerun,
 * Git webhook signature verification (GitHub/GitLab/Gitee), delivery dedupe, code route diff,
 * degraded file-level fallback with confidence, CLI sync commands.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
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

async function postRaw(path, rawBody, headers) {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody,
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  return { status: response.status, data, text };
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

async function waitEvent(token, projectId, eventId, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/change-events/${eventId}`, { token });
    if (['analyzed', 'failed', 'applied'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`change event ${eventId} timed out (status=${data.status})`);
    }
    await sleep(200);
  }
}

function createMockTodoServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    for await (const _chunk of req) {
      // drain
    }
    const send = (status, payload) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (method === 'GET' && url.pathname === '/health') return send(200, { status: 'ok' });
    if (method === 'POST' && url.pathname === '/auth/login')
      return send(200, { token: 'mock-token' });
    if (!(req.headers.authorization ?? '').startsWith('Bearer ')) {
      return send(401, { error: 'unauthorized' });
    }
    const seed = { id: '1', title: 'Sample todo', status: 'open', priority: '1' };
    if (method === 'GET' && url.pathname === '/todos') return send(200, [seed]);
    if (method === 'GET' && url.pathname === '/todos/stats')
      return send(200, { total: 1, open: 1 });
    if (method === 'GET' && url.pathname === '/todos/1') return send(200, seed);
    if (method === 'POST' && url.pathname === '/todos') {
      return send(201, { id: '2', title: 'sample', status: 'open', priority: '1' });
    }
    return send(404, { error: 'not found' });
  });
}

function runCli(args, env = {}) {
  const entry = resolve(ROOT, 'apps/cli/dist/index.js');
  if (!existsSync(entry)) {
    return Promise.reject(new Error('CLI dist not found. Run: pnpm --filter @testmind/cli build'));
  }
  return new Promise((resolveCli, rejectCli) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', rejectCli);
    child.on('close', (code) => resolveCli({ status: code ?? 1, stdout, stderr }));
  });
}

async function main() {
  console.log(`[m5-smoke] target: ${BASE_URL}`);
  const mockServer = createMockTodoServer();
  await new Promise((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}`;

  const tempRoot = mkdtempSync(join(tmpdir(), 'testmind-m5-'));
  let gitDaemon = null;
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

    // 1. Project + env + secret + v1 OpenAPI + generated cases
    const project = (
      await request('/projects', {
        method: 'POST',
        token,
        body: { name: `M5 Smoke ${Date.now()}`, description: 'M5 change awareness smoke' },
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
    const v1Content = readFileSync(resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'), 'utf8');
    const modelV1 = (
      await request(`/projects/${projectId}/system-model/import-openapi`, {
        method: 'POST',
        token,
        body: { sourceType: 'file', filename: 'todo-api.yaml', content: v1Content },
        expectedStatus: 201,
      })
    ).data;
    assert(modelV1.version === 1, 'baseline model version 1');
    assert(Boolean(modelV1.rawSpec), 'baseline raw OpenAPI stored for future diff');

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
    assert(finishedCases.status === 'succeeded', `cases task: ${finishedCases.error ?? ''}`);
    const caseList = (
      await request(`/projects/${projectId}/test-cases?page=1&pageSize=100`, { token })
    ).data;
    const findCase = (method, path, scenario) => {
      const found = caseList.items.find(
        (item) => item.method === method && item.path === path && item.scenario === scenario,
      );
      assert(found, `case not found: ${method} ${path} ${scenario}`);
      return found;
    };
    const postTodoPositive = findCase('POST', '/todos', 'positive');
    const getTodoPositive = findCase('GET', '/todos/{id}', 'positive');
    const deleteTodoPositive = findCase('DELETE', '/todos/{id}', 'positive');

    // Patch GET /todos/{id} positive with a status value assertion (removed in v2) -> v2
    const patchedCase = (
      await request(`/projects/${projectId}/test-cases/${getTodoPositive.id}`, {
        method: 'PATCH',
        token,
        body: {
          assertions: [
            ...getTodoPositive.assertions,
            { type: 'jsonField', path: '$.status', expected: 'done' },
          ],
          changeSummary: 'M5 smoke: 增加 status 值断言',
        },
        expectedStatus: 200,
      })
    ).data;
    assert(patchedCase.version === 2, `patched case version: ${patchedCase.version}`);

    // Suite for affected rerun
    const suite = (
      await request(`/projects/${projectId}/suites`, {
        method: 'POST',
        token,
        body: { name: 'm5-affected-suite', type: 'regression', caseIds: [postTodoPositive.id] },
        expectedStatus: 201,
      })
    ).data;
    console.log('[m5-smoke] baseline project + v1 model + 35 cases ok');

    // 2. OpenAPI v2 change detection -> diff + impact + proposals
    const v2Content = readFileSync(
      resolve(ROOT, 'examples/sample-openapi/todo-api-v2.yaml'),
      'utf8',
    );
    const event = (
      await request(`/projects/${projectId}/change-events/openapi`, {
        method: 'POST',
        token,
        body: { content: v2Content, filename: 'todo-api-v2.yaml' },
        expectedStatus: 201,
      })
    ).data;
    assert(event.status === 'analyzed', `event status: ${event.status} ${event.error ?? ''}`);
    assert(event.source === 'openapi', 'event source openapi');
    const diff = event.diff;
    assert(diff.summary.breaking >= 4, `breaking changes: ${diff.summary.breaking}`);
    const kinds = diff.changes.map(
      (item) => `${item.kind}:${item.method ?? ''} ${item.path ?? ''}:${item.field ?? ''}`,
    );
    assert(
      kinds.includes('endpoint_removed:DELETE /todos/{id}:'),
      'detect removed DELETE endpoint',
    );
    assert(kinds.includes('endpoint_added:GET /todos/stats:'), 'detect added GET /todos/stats');
    assert(
      kinds.includes('request_field_type_changed:POST /todos:priority'),
      'detect request priority type change',
    );
    assert(
      kinds.includes('request_field_required_added:POST /todos:category'),
      'detect new required request field',
    );
    assert(
      kinds.includes('response_field_enum_changed:GET /todos/{id}:status'),
      'detect response status enum change',
    );
    assert(
      kinds.includes('response_field_type_changed:GET /todos/{id}:priority'),
      'detect response priority type change',
    );
    assert(diff.endpoints.removed.includes('DELETE /todos/{id}'), 'removed endpoint summary');
    assert(diff.endpoints.added.includes('GET /todos/stats'), 'added endpoint summary');
    assert(diff.degraded === false && diff.confidence === 1, 'structured OpenAPI diff confidence');
    assert(
      diff.engine === 'oasdiff' || Boolean(diff.fallbackReason),
      'oasdiff adapter or fallback reason recorded',
    );

    const impact = event.impact;
    assert(impact.summary.affectedCases > 0, `affected cases: ${impact.summary.affectedCases}`);
    assert(impact.summary.willFail > 0, `willFail: ${impact.summary.willFail}`);
    assert(
      impact.summary.assertionUpdate > 0,
      `assertionUpdate: ${impact.summary.assertionUpdate}`,
    );
    assert(impact.summary.needsReview > 0, `needsReview: ${impact.summary.needsReview}`);
    assert(impact.summary.coverageGap >= 1, `coverageGap: ${impact.summary.coverageGap}`);
    const postImpact = impact.items.find((item) => item.caseId === postTodoPositive.id);
    assert(
      postImpact && postImpact.category === 'will_fail',
      'POST /todos positive marked will_fail',
    );
    assert(postImpact.flows.includes('todos'), 'business flow traceability attached');
    const getTodoImpact = impact.items.find((item) => item.caseId === getTodoPositive.id);
    assert(
      getTodoImpact && getTodoImpact.category === 'assertion_update',
      'GET /todos/{id} positive marked assertion_update',
    );
    const deleteImpact = impact.items.find((item) => item.caseId === deleteTodoPositive.id);
    assert(deleteImpact && deleteImpact.category === 'will_fail', 'DELETE endpoint case will_fail');
    const gapItem = impact.items.find((item) => item.category === 'coverage_gap');
    assert(gapItem && gapItem.path === '/todos/stats', 'coverage gap for new endpoint');

    const proposals = event.proposals;
    assert(proposals.length > 0, 'proposals generated');
    const postProposal = proposals.find(
      (item) => item.caseId === postTodoPositive.id && item.type === 'update_case',
    );
    const getTodoProposal = proposals.find(
      (item) => item.caseId === getTodoPositive.id && item.type === 'update_case',
    );
    const newCaseProposal = proposals.find(
      (item) => item.type === 'new_case' && item.title.includes('/todos/stats'),
    );
    assert(postProposal, 'update proposal for POST /todos positive');
    assert(getTodoProposal, 'update proposal for GET /todos/{id} positive');
    assert(newCaseProposal, 'new case proposal for GET /todos/stats');
    console.log(
      `[m5-smoke] OpenAPI diff ok (${diff.summary.total} changes, ${diff.summary.breaking} breaking, engine=${diff.engine}); impact affected=${impact.summary.affectedCases}; proposals=${proposals.length}`,
    );

    // 3. Proposal detail / diff / accept -> new immutable case version
    const postProposalDetail = (
      await request(`/projects/${projectId}/update-proposals/${postProposal.id}`, { token })
    ).data;
    const proposedBody = postProposalDetail.proposedCase.request.body;
    assert(
      proposedBody.priority === '1',
      `proposed priority: ${JSON.stringify(proposedBody.priority)}`,
    );
    assert(
      postProposalDetail.diff.some(
        (entry) =>
          entry.path === 'request.body.priority' && entry.before === 1 && entry.after === '1',
      ),
      'proposal diff preview shows request.body.priority change',
    );
    assert(postProposalDetail.rationale.includes('变更'), 'proposal rationale present');

    const acceptedPost = (
      await request(`/projects/${projectId}/update-proposals/${postProposal.id}/accept`, {
        method: 'POST',
        token,
        body: { comment: 'adapt to string priority' },
        expectedStatus: 201,
      })
    ).data;
    assert(acceptedPost.proposal.status === 'accepted', 'proposal accepted');
    assert(acceptedPost.case.version === 2, `accepted case version: ${acceptedPost.case.version}`);
    assert(acceptedPost.case.request.body.priority === '1', 'case body updated to string priority');
    const postVersions = (
      await request(`/projects/${projectId}/test-cases/${postTodoPositive.id}/versions`, { token })
    ).data;
    const newVersion = postVersions.items.find((item) => item.version === 2);
    const oldVersion = postVersions.items.find((item) => item.version === 1);
    assert(newVersion?.changeSummary.includes('变更同步'), 'new version changeSummary recorded');
    assert(
      oldVersion.snapshot.request.body.priority === 1,
      'old version snapshot remains immutable',
    );

    const getTodoProposalDetail = (
      await request(`/projects/${projectId}/update-proposals/${getTodoProposal.id}`, { token })
    ).data;
    const statusAssertion = getTodoProposalDetail.proposedCase.assertions.find(
      (item) => item.type === 'jsonField' && item.path === '$.status',
    );
    assert(
      statusAssertion && statusAssertion.expected === 'open',
      'enum assertion updated to new enum value',
    );
    const acceptedGetTodo = (
      await request(`/projects/${projectId}/update-proposals/${getTodoProposal.id}/accept`, {
        method: 'POST',
        token,
        body: {},
        expectedStatus: 201,
      })
    ).data;
    assert(acceptedGetTodo.case.version === 3, 'GET todo case version 3 after accept');

    const acceptedNewCase = (
      await request(`/projects/${projectId}/update-proposals/${newCaseProposal.id}/accept`, {
        method: 'POST',
        token,
        body: {},
        expectedStatus: 201,
      })
    ).data;
    assert(acceptedNewCase.case.version === 1, 'new case starts at version 1');
    assert(
      acceptedNewCase.case.method === 'GET' && acceptedNewCase.case.path === '/todos/stats',
      'new case endpoint',
    );
    assert(acceptedNewCase.case.assertions.length >= 2, 'new case has status + schema assertions');

    // Reject another pending proposal; reviewing again returns conflict
    const remaining = (
      await request(`/projects/${projectId}/update-proposals?status=pending&page=1&pageSize=100`, {
        token,
      })
    ).data;
    const toReject = remaining.items.find((item) => item.id !== postProposal.id);
    assert(toReject, 'pending proposal available to reject');
    const rejected = (
      await request(`/projects/${projectId}/update-proposals/${toReject.id}/reject`, {
        method: 'POST',
        token,
        body: { note: 'not needed' },
        expectedStatus: 201,
      })
    ).data;
    assert(rejected.status === 'rejected', 'proposal rejected');
    await request(`/projects/${projectId}/update-proposals/${toReject.id}/accept`, {
      method: 'POST',
      token,
      body: {},
      expectedStatus: 409,
    });
    console.log('[m5-smoke] proposal diff/accept/reject + new case version + immutability ok');

    // 4. Apply event as new system model version
    const applied = (
      await request(`/projects/${projectId}/change-events/${event.id}/apply`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(applied.alreadyApplied === false, 'first apply not repeated');
    assert(applied.model.version === 2, `new model version: ${applied.model.version}`);
    assert(
      applied.model.endpoints.some((ep) => ep.method === 'GET' && ep.path === '/todos/stats'),
      'new model has stats endpoint',
    );
    assert(
      !applied.model.endpoints.some((ep) => ep.method === 'DELETE' && ep.path === '/todos/{id}'),
      'new model removed DELETE endpoint',
    );
    assert(applied.event.status === 'applied', 'event status applied');
    assert(applied.event.appliedModelId === applied.model.id, 'appliedModelId recorded');
    const appliedAgain = (
      await request(`/projects/${projectId}/change-events/${event.id}/apply`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(appliedAgain.alreadyApplied === true, 'apply is idempotent');
    console.log('[m5-smoke] apply change event -> new system model version ok');

    // 5. Rerun affected suites (one-click) -> report
    const rerun = (
      await request(`/projects/${projectId}/change-events/${event.id}/run-affected`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    assert(
      rerun.affectedCaseIds.includes(postTodoPositive.id),
      'affected case ids include updated case',
    );
    assert(
      rerun.suites.some((item) => item.id === suite.id),
      'affected suite matched',
    );
    const createdRun = rerun.runs.find((item) => item.run)?.run;
    assert(createdRun, `affected run created: ${JSON.stringify(rerun.runs)}`);
    const finishedRun = await waitRun(token, projectId, createdRun.id);
    assert(
      finishedRun.status === 'succeeded',
      `affected suite run: ${finishedRun.status} ${finishedRun.error ?? ''}`,
    );
    const report = (await request(`/projects/${projectId}/runs/${createdRun.id}/report`, { token }))
      .data;
    assert(
      report.summary.passed === 1 && report.summary.passRate === 1,
      'affected suite report passed',
    );
    console.log('[m5-smoke] run affected suites -> report ok');

    // 6. Degraded OpenAPI parse failure -> confidence + needs_review
    const degraded = (
      await request(`/projects/${projectId}/change-events/openapi`, {
        method: 'POST',
        token,
        body: { content: 'not: [valid', filename: 'broken.yaml' },
        expectedStatus: 201,
      })
    ).data;
    assert(degraded.status === 'analyzed', `degraded event status: ${degraded.status}`);
    assert(degraded.diff.degraded === true, 'degraded diff flag');
    assert(degraded.diff.confidence <= 0.3, `degraded confidence: ${degraded.diff.confidence}`);
    assert(degraded.impact.degraded === true, 'degraded impact flag');
    assert(
      degraded.impact.items.some((item) => item.category === 'needs_review'),
      'degraded impact has needs_review item',
    );
    assert(degraded.summary.includes('降级'), 'degraded summary mentions fallback');
    console.log('[m5-smoke] degraded parse fallback + confidence ok');

    // 7. Git webhook: signature verification, dedupe, code route diff
    const webhookSecret = (
      await request(`/projects/${projectId}/change-events/webhook-secret`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(webhookSecret.secret.length >= 32, 'webhook secret generated');
    assert(webhookSecret.webhookPath.includes(projectId), 'webhook path includes project');

    const repoDir = join(tempRoot, 'sample-change-repo');
    mkdirSync(join(repoDir, 'src/routes'), { recursive: true });
    const routeFile = join(repoDir, 'src/routes/todos.ts');
    const git = (args) =>
      execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    git(['config', 'user.email', 'smoke@example.com']);
    git(['config', 'user.name', 'Smoke']);
    writeFileSync(
      routeFile,
      `export const todoRoutes = [\n  { method: 'GET', path: '/todos', handler: () => [] },\n  { method: 'GET', path: '/todos/:id', handler: () => ({ status: 200 }) },\n];\n`,
      'utf8',
    );
    git(['add', '.']);
    git(['commit', '-m', 'base routes']);
    const baseSha = git(['rev-parse', 'HEAD']);
    writeFileSync(
      routeFile,
      `export const todoRoutes = [\n  { method: 'GET', path: '/todos', handler: () => [] },\n  { method: 'GET', path: '/todos/stats', handler: () => ({ total: 0 }) },\n];\n`,
      'utf8',
    );
    git(['add', '.']);
    git(['commit', '-m', 'remove todo detail, add stats']);
    const headSha = git(['rev-parse', 'HEAD']);

    // Webhook payloads must point to a remote Git URL; serve the temp repo via git daemon.
    const remoteRoot = join(tempRoot, 'git-remote');
    mkdirSync(remoteRoot, { recursive: true });
    execFileSync('git', ['clone', '--bare', repoDir, join(remoteRoot, 'repo.git')], {
      stdio: 'ignore',
    });
    const gitPort = await new Promise((resolvePort) => {
      const probe = createPortProbe();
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
        `--base-path=${remoteRoot}`,
        '--listen=127.0.0.1',
        `--port=${gitPort}`,
        remoteRoot,
      ],
      { stdio: 'ignore' },
    );
    await sleep(500);
    const remoteGitUrl = `git://127.0.0.1:${gitPort}/repo.git`;

    const pushPayload = JSON.stringify({
      ref: 'refs/heads/main',
      before: baseSha,
      after: headSha,
      repository: { clone_url: remoteGitUrl, full_name: 'acme/todo-repo' },
      commits: [
        {
          id: headSha,
          message: 'remove todo detail, add stats',
          author: { name: 'Dev' },
          modified: ['src/routes/todos.ts'],
        },
      ],
      sender: { login: 'dev' },
    });
    const githubSignature = `sha256=${createHmac('sha256', webhookSecret.secret).update(pushPayload).digest('hex')}`;
    const hookResponse = await postRaw(`/webhooks/git/${projectId}`, pushPayload, {
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-m5-1',
      'x-hub-signature-256': githubSignature,
    });
    assert(
      hookResponse.status === 201,
      `github webhook status: ${hookResponse.status} ${hookResponse.text.slice(0, 200)}`,
    );
    assert(hookResponse.data.duplicate === false, 'github webhook accepted');
    assert(hookResponse.data.provider === 'github', 'github provider detected');
    const gitEvent = await waitEvent(token, projectId, hookResponse.data.eventId);
    assert(
      gitEvent.status === 'analyzed',
      `git event status: ${gitEvent.status} ${gitEvent.error ?? ''}`,
    );
    assert(gitEvent.provider === 'github' && gitEvent.eventType === 'push', 'git event metadata');
    assert(gitEvent.diff.engine === 'git-routes', `git diff engine: ${gitEvent.diff.engine}`);
    assert(gitEvent.diff.degraded === false, 'git route diff not degraded');
    const gitKinds = gitEvent.diff.changes.map(
      (item) => `${item.kind}:${item.method} ${item.path}`,
    );
    assert(gitKinds.includes('endpoint_removed:GET /todos/{id}'), 'code route removed detected');
    assert(gitKinds.includes('endpoint_added:GET /todos/stats'), 'code route added detected');
    assert(
      gitEvent.impact.items.some(
        (item) => item.category === 'will_fail' && item.path === '/todos/{id}',
      ),
      'code change impact marks todo detail cases will_fail',
    );
    assert(gitEvent.proposals.length > 0, 'git change generated proposals');

    // Duplicate delivery is ignored
    const duplicateHook = await postRaw(`/webhooks/git/${projectId}`, pushPayload, {
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-m5-1',
      'x-hub-signature-256': githubSignature,
    });
    assert(duplicateHook.data.duplicate === true, 'duplicate delivery detected');
    assert(
      duplicateHook.data.eventId === hookResponse.data.eventId,
      'duplicate returns same event',
    );
    const gitEventsList = (
      await request(`/projects/${projectId}/change-events?source=git&page=1&pageSize=50`, { token })
    ).data;
    assert(gitEventsList.total === 1, `git events total after duplicate: ${gitEventsList.total}`);

    // Wrong signature rejected
    const badHook = await postRaw(`/webhooks/git/${projectId}`, pushPayload, {
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-m5-bad',
      'x-hub-signature-256': 'sha256=deadbeef',
    });
    assert(badHook.status === 401, `bad signature status: ${badHook.status}`);

    // GitLab token push
    const gitlabPayload = JSON.stringify({
      ref: 'refs/heads/main',
      before: baseSha,
      after: headSha,
      project: { git_http_url: remoteGitUrl, path_with_namespace: 'acme/todo-repo' },
      commits: [{ id: headSha, message: 'routes update', modified: ['src/routes/todos.ts'] }],
    });
    const gitlabHook = await postRaw(`/webhooks/git/${projectId}`, gitlabPayload, {
      'x-gitlab-event': 'Push Hook',
      'x-gitlab-event-uuid': 'gl-m5-1',
      'x-gitlab-token': webhookSecret.secret,
    });
    assert(
      gitlabHook.status === 201 && gitlabHook.data.provider === 'gitlab',
      'gitlab webhook accepted',
    );
    const gitlabEvent = await waitEvent(token, projectId, gitlabHook.data.eventId);
    assert(gitlabEvent.status === 'analyzed', `gitlab event status: ${gitlabEvent.status}`);
    assert(gitlabEvent.diff.engine === 'git-routes', 'gitlab route diff');

    // Gitee token push
    const giteePayload = JSON.stringify({
      ref: 'refs/heads/main',
      before: baseSha,
      after: headSha,
      repository: { html_url: remoteGitUrl, full_name: 'acme/todo-repo' },
      commits: [{ id: headSha, message: 'routes update', modified: ['src/routes/todos.ts'] }],
    });
    const giteeHook = await postRaw(`/webhooks/git/${projectId}`, giteePayload, {
      'x-gitee-event': 'Push Hook',
      'x-gitee-event-id': 'ge-m5-1',
      'x-gitee-token': webhookSecret.secret,
    });
    assert(
      giteeHook.status === 201 && giteeHook.data.provider === 'gitee',
      'gitee webhook accepted',
    );
    const giteeEvent = await waitEvent(token, projectId, giteeHook.data.eventId);
    assert(giteeEvent.status === 'analyzed', `gitee event status: ${giteeEvent.status}`);
    assert(giteeEvent.diff.engine === 'git-routes', 'gitee route diff');
    console.log(
      '[m5-smoke] git webhook (GitHub HMAC / GitLab token / Gitee token) + dedupe + code route diff ok',
    );

    // 8. Degraded git change (unreachable repo) -> file-level fallback with low confidence
    const brokenGit = (
      await request(`/projects/${projectId}/change-events/git`, {
        method: 'POST',
        token,
        body: {
          repoUrl: 'http://127.0.0.1:9/missing-repo.git',
          baseCommit: '0000000',
          headCommit: '1111111',
        },
        expectedStatus: 201,
      })
    ).data;
    assert(brokenGit.status === 'analyzed', `broken git status: ${brokenGit.status}`);
    assert(brokenGit.diff.degraded === true, 'broken git degraded');
    assert(brokenGit.diff.confidence <= 0.4, `broken git confidence: ${brokenGit.diff.confidence}`);
    assert(brokenGit.diff.aiAnalysis, 'degraded git ai/heuristic analysis present');
    assert(
      brokenGit.impact.items.some((item) => item.category === 'needs_review'),
      'broken git impact needs_review',
    );
    console.log('[m5-smoke] degraded git change fallback + confidence ok');

    // 9. CLI sync commands
    const cliDir = join(tempRoot, 'cli-config');
    const cliEnv = { TESTMIND_CONFIG_DIR: cliDir };
    let cli = await runCli(['config', 'set', 'serverUrl', BASE_URL], cliEnv);
    assert(cli.status === 0, `cli config set failed: ${cli.stderr}`);
    cli = await runCli(['login', '--email', ADMIN_EMAIL, '--password', ADMIN_PASSWORD], cliEnv);
    assert(cli.status === 0, `cli login failed: ${cli.stderr}`);
    cli = await runCli(['sync', 'events', '--project', projectId], cliEnv);
    assert(cli.status === 0, `cli sync events failed: ${cli.stderr}`);
    assert(cli.stdout.includes('analyzed'), 'cli sync events lists analyzed events');
    cli = await runCli(['sync', 'show', event.id, '--project', projectId, '--json'], cliEnv);
    assert(cli.status === 0, `cli sync show failed: ${cli.stderr}`);
    const cliShow = JSON.parse(cli.stdout);
    assert(cliShow.id === event.id, 'cli sync show returns event');

    cli = await runCli(
      ['sync', 'proposals', '--project', projectId, '--status', 'pending', '--json'],
      cliEnv,
    );
    assert(cli.status === 0, `cli sync proposals failed: ${cli.stderr}`);
    const pendingProposals = JSON.parse(cli.stdout);
    assert(
      pendingProposals.items.length >= 2,
      `cli pending proposals: ${pendingProposals.items.length}`,
    );
    const cliAcceptId = pendingProposals.items[0].id;
    cli = await runCli(['sync', 'accept', cliAcceptId, '--project', projectId, '--json'], cliEnv);
    assert(cli.status === 0, `cli sync accept failed: ${cli.stderr}`);
    const cliAcceptResult = JSON.parse(cli.stdout);
    assert(cliAcceptResult.proposal.status === 'accepted', 'cli accept status');
    const cliRejectId = pendingProposals.items[1].id;
    cli = await runCli(
      ['sync', 'reject', cliRejectId, '--project', projectId, '--note', 'cli rejected', '--json'],
      cliEnv,
    );
    assert(cli.status === 0, `cli sync reject failed: ${cli.stderr}`);
    assert(JSON.parse(cli.stdout).status === 'rejected', 'cli reject status');

    cli = await runCli(
      [
        'sync',
        'run-affected',
        '--project',
        projectId,
        '--event',
        event.id,
        '--env',
        env.id,
        '--json',
      ],
      cliEnv,
    );
    assert(cli.status === 0, `cli sync run-affected failed: ${cli.stderr}`);
    const cliRuns = JSON.parse(cli.stdout);
    assert(
      Array.isArray(cliRuns.runs) && cliRuns.runs.length >= 1,
      'cli run-affected created runs',
    );
    console.log('[m5-smoke] CLI sync (events/show/proposals/accept/reject/run-affected) ok');

    console.log('[m5-smoke] ALL CHECKS PASSED');
  } finally {
    if (gitDaemon) gitDaemon.kill();
    await new Promise((resolveClose) => mockServer.close(() => resolveClose()));
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('[m5-smoke] FAILED:', error.message);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * M3 API smoke test: API runner, suites, data sets, runs/reports, sharing,
 * case versioning/diff/rollback, asset export and CLI run/export.
 *
 * Starts a local mock Todo API (mirroring examples/sample-openapi/todo-api.yaml)
 * and executes generated cases against it. Requires the server to run with
 * SSRF_ALLOW_PRIVATE_NETWORK=true (see deploy/.env) for localhost targets.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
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
  return { status: response.status, data, headers: response.headers };
}

async function requestRaw(path, { token } = {}) {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const text = await response.text();
  return { status: response.status, text, headers: response.headers };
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

async function waitRun(token, projectId, runId, timeoutMs = 60000) {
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
  const seed = () => ({ id: '1', title: 'Sample todo', status: 'open', priority: 3 });
  const asRecord = (value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const validateTodoInput = (body) => {
    const errors = [];
    const record = asRecord(body);
    if (!('title' in record)) errors.push('missing title');
    if ('title' in record && typeof record.title !== 'string')
      errors.push('invalid type for title');
    if ('title' in record && typeof record.title === 'string' && record.title.length < 1) {
      errors.push('too short for title');
    }
    if ('priority' in record && !Number.isInteger(record.priority)) {
      errors.push('invalid type for priority');
    }
    if ('priority' in record && typeof record.priority === 'number' && record.priority < 1) {
      errors.push('below minimum for priority');
    }
    return errors;
  };
  const validateTodoUpdate = (body) => {
    const errors = [];
    const record = asRecord(body);
    if ('title' in record && typeof record.title !== 'string')
      errors.push('invalid type for title');
    if ('title' in record && typeof record.title === 'string' && record.title.length < 1) {
      errors.push('too short for title');
    }
    if ('status' in record && !['open', 'done'].includes(record.status)) {
      errors.push('invalid enum value for status');
    }
    return errors;
  };
  const validateLogin = (body) => {
    const errors = [];
    const record = asRecord(body);
    for (const field of ['email', 'password']) {
      if (!(field in record)) errors.push(`missing ${field}`);
    }
    if ('email' in record && typeof record.email !== 'string') {
      errors.push('invalid type for email');
    }
    if ('password' in record && typeof record.password !== 'string') {
      errors.push('invalid type for password');
    }
    if ('password' in record && typeof record.password === 'string' && record.password.length < 8) {
      errors.push('too short for password');
    }
    return errors;
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      body = undefined;
    }
    const delay = Number(req.headers['x-delay-ms'] ?? 0);
    if (Number.isFinite(delay) && delay > 0) {
      await sleep(Math.min(delay, 5000));
    }
    const send = (status, payload) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    const path = url.pathname;
    const segments = path.split('/').filter(Boolean);

    if (method === 'GET' && path === '/health') {
      return send(200, { status: 'ok' });
    }
    if (method === 'POST' && path === '/auth/login') {
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateLogin(body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(200, { token: 'mock-token' });
    }

    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ')) return send(401, { error: 'unauthorized' });

    const resource = segments[0];
    const itemId = segments[1];
    if (resource !== 'todos') return send(404, { error: 'route not found' });

    if (method === 'GET' && !itemId) {
      const statusQuery = url.searchParams.get('status');
      if (statusQuery) return send(200, [{ ...seed(), status: statusQuery }]);
      return send(200, [seed()]);
    }
    if (method === 'GET' && itemId) {
      return itemId === '1' ? send(200, seed()) : send(404, { error: 'not found' });
    }
    if (method === 'POST' && itemId && segments[2] === 'complete') {
      return itemId === '1'
        ? send(200, { ...seed(), status: 'done' })
        : send(404, { error: 'not found' });
    }
    if (method === 'POST' && !itemId) {
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateTodoInput(body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(201, { ...seed(), id: '2', ...asRecord(body) });
    }
    if ((method === 'PATCH' || method === 'PUT') && itemId) {
      if (itemId !== '1') return send(404, { error: 'not found' });
      if (rawBody && !body) return send(400, { error: 'invalid json' });
      const errors = validateTodoUpdate(body);
      if (errors.length > 0) return send(400, { error: errors.join(', ') });
      return send(200, { ...seed(), ...asRecord(body) });
    }
    if (method === 'DELETE' && itemId) {
      return itemId === '1' ? send(204) : send(404, { error: 'not found' });
    }
    return send(405, { error: 'method not allowed' });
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
    child.on('close', (code) => {
      resolveCli({ status: code ?? 1, stdout, stderr });
    });
  });
}

async function main() {
  console.log(`[m3-smoke] target: ${BASE_URL}`);

  const server = createMockTodoServer();
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const mockPort = server.address().port;
  const mockBaseUrl = `http://127.0.0.1:${mockPort}`;
  console.log(`[m3-smoke] mock todo API: ${mockBaseUrl}`);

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

    // 1. Project + environments + secret + OpenAPI ingestion
    const project = (
      await request('/projects', {
        method: 'POST',
        token,
        body: { name: `M3 Smoke ${Date.now()}`, description: 'M3 smoke test' },
        expectedStatus: 201,
      })
    ).data;
    const projectId = project.id;

    const localEnv = (
      await request(`/projects/${projectId}/environments`, {
        method: 'POST',
        token,
        body: { name: 'local', baseUrl: mockBaseUrl },
        expectedStatus: 201,
      })
    ).data;
    const localExtractEnv = (
      await request(`/projects/${projectId}/environments`, {
        method: 'POST',
        token,
        body: { name: 'local-extract', baseUrl: mockBaseUrl },
        expectedStatus: 201,
      })
    ).data;
    const secret = (
      await request(`/projects/${projectId}/secrets`, {
        method: 'POST',
        token,
        body: {
          key: 'AUTH_TOKEN',
          value: 'mock-token',
          description: 'M3 smoke secret',
          environmentId: localEnv.id,
        },
        expectedStatus: 201,
      })
    ).data;
    assert(!JSON.stringify(secret).includes('mock-token'), 'secret value must be masked in API');
    assert(secret.valueMasked === '********', 'secret value masked');

    const specContent = readFileSync(
      resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'),
      'utf8',
    );
    const model = (
      await request(`/projects/${projectId}/system-model/import-openapi`, {
        method: 'POST',
        token,
        body: { sourceType: 'file', filename: 'todo-api.yaml', content: specContent },
        expectedStatus: 201,
      })
    ).data;
    assert(model.endpoints.length >= 8, `openapi endpoints: ${model.endpoints.length}`);
    console.log(`[m3-smoke] setup ok (project=${projectId}, endpoints=${model.endpoints.length})`);

    // 2. Generate plan + API cases (fixture mode for deterministic smoke)
    const planTask = (
      await request(`/projects/${projectId}/generation-tasks`, {
        method: 'POST',
        token,
        body: { type: 'test_plan' },
        expectedStatus: 201,
      })
    ).data;
    const finishedPlan = await waitTask(token, projectId, planTask.id);
    assert(finishedPlan.status === 'succeeded', `plan task failed: ${finishedPlan.error ?? ''}`);
    const planId = finishedPlan.result.planId;

    const casesTask = (
      await request(`/projects/${projectId}/generation-tasks`, {
        method: 'POST',
        token,
        body: { type: 'api_cases', planId },
        expectedStatus: 201,
      })
    ).data;
    const finishedCases = await waitTask(token, projectId, casesTask.id, 120000);
    assert(finishedCases.status === 'succeeded', `cases task failed: ${finishedCases.error ?? ''}`);
    assert(
      finishedCases.result.savedCount >= 30,
      `saved cases: ${finishedCases.result.savedCount}`,
    );
    assert(finishedCases.result.coverage.ratio === 1, 'coverage 100%');
    const caseList = (
      await request(`/projects/${projectId}/test-cases?page=1&pageSize=200`, { token })
    ).data;
    assert(
      caseList.items.length === finishedCases.result.savedCount,
      'case list matches saved count',
    );
    const cases = caseList.items;
    const findCase = (method, path, scenario) => {
      const found = cases.find(
        (item) => item.method === method && item.path === path && item.scenario === scenario,
      );
      assert(found, `case not found: ${method} ${path} ${scenario}`);
      return found;
    };
    console.log(`[m3-smoke] generated ${cases.length} API cases`);

    // 3. Asset library: tags/search filters
    const positiveOnly = (
      await request(`/projects/${projectId}/test-cases?tag=positive&page=1&pageSize=200`, { token })
    ).data;
    assert(positiveOnly.items.length > 0, 'tag filter returns cases');
    assert(
      positiveOnly.items.every(
        (item) => Array.isArray(item.tags) && item.tags.includes('positive'),
      ),
      'tag filter correctness',
    );
    const healthSearch = (
      await request(`/projects/${projectId}/test-cases?q=health&page=1&pageSize=200`, { token })
    ).data;
    assert(
      healthSearch.items.some((item) => item.path === '/health'),
      'search filter finds /health',
    );

    // 4. Versioning: edit -> v2, diff, rollback -> v3, re-apply -> v4, immutability
    const health = findCase('GET', '/health', 'positive');
    const enhancedBody = {
      description: 'M3 smoke: health check with scripts and business rule',
      tags: ['positive', 'smoke', 'health'],
      scripts: {
        pre: "setVariable('healthProbe', 'ok');",
        post: "setVariable('healthState', response.body.status);",
      },
      extractions: [{ name: 'healthState', path: '$.status' }],
      request: { ...health.request, query: { probe: '{{healthProbe}}' } },
      assertions: [
        ...health.assertions,
        { type: 'businessRule', expression: "status === 200 && body.status === 'ok'" },
        { type: 'responseTime', expected: 5000 },
      ],
      changeSummary: 'M3 smoke: 增加脚本、提取与业务规则断言',
    };
    const healthV2 = (
      await request(`/projects/${projectId}/test-cases/${health.id}`, {
        method: 'PATCH',
        token,
        body: enhancedBody,
        expectedStatus: 200,
      })
    ).data;
    assert(healthV2.version === 2, `health version: ${healthV2.version}`);
    assert(healthV2.tags.includes('smoke'), 'tags updated');
    assert(healthV2.scripts.pre.includes('healthProbe'), 'pre-script saved');
    assert(healthV2.extractions.length === 1, 'extraction saved');

    const healthDetail = (
      await request(`/projects/${projectId}/test-cases/${health.id}`, { token })
    ).data;
    assert(healthDetail.versions.length === 2, `versions: ${healthDetail.versions.length}`);
    assert(healthDetail.versions[0].version === 2, 'latest version first');
    assert(healthDetail.versions[0].changeSummary.includes('脚本'), 'change summary recorded');
    assert(Array.isArray(healthDetail.recentResults), 'recentResults included');

    const versionOne = (
      await request(`/projects/${projectId}/test-cases/${health.id}/versions/1`, { token })
    ).data;
    assert(versionOne.snapshot.tags.length === 1, 'v1 snapshot has original tags');
    assert(
      versionOne.snapshot.description === health.description,
      'v1 snapshot keeps original description',
    );

    const diff = (
      await request(`/projects/${projectId}/test-cases/${health.id}/diff?from=1&to=2`, { token })
    ).data;
    assert(
      diff.changes.some((change) => change.path === 'scripts.pre' && change.kind === 'added'),
      'diff detects scripts added',
    );
    assert(
      diff.changes.some((change) => change.path === 'tags[1]' && change.after === 'smoke'),
      'diff detects tag added',
    );
    assert(
      diff.changes.some((change) => change.path === 'assertions[2]'),
      'diff detects assertion added',
    );

    const rolledBack = (
      await request(`/projects/${projectId}/test-cases/${health.id}/rollback`, {
        method: 'POST',
        token,
        body: { version: 1 },
        expectedStatus: 201,
      })
    ).data;
    assert(rolledBack.version === 3, `rollback version: ${rolledBack.version}`);
    assert(
      rolledBack.tags.length === 1 && rolledBack.tags[0] === 'positive',
      'rollback restores tags',
    );
    assert(Object.keys(rolledBack.scripts ?? {}).length === 0, 'rollback restores scripts');
    assert(rolledBack.description === health.description, 'rollback restores description');
    const versionTwoAfterRollback = (
      await request(`/projects/${projectId}/test-cases/${health.id}/versions/2`, { token })
    ).data;
    assert(
      versionTwoAfterRollback.snapshot.tags.includes('smoke'),
      'historical version snapshot remains immutable after rollback',
    );
    const healthV4 = (
      await request(`/projects/${projectId}/test-cases/${health.id}`, {
        method: 'PATCH',
        token,
        body: { ...enhancedBody, changeSummary: 'M3 smoke: 重新应用增强' },
        expectedStatus: 200,
      })
    ).data;
    assert(healthV4.version === 4, `re-applied version: ${healthV4.version}`);

    const archiveTarget = findCase('POST', '/todos', 'boundary');
    await request(`/projects/${projectId}/test-cases/${archiveTarget.id}/archive`, {
      method: 'POST',
      token,
      expectedStatus: 201,
    });
    const archivedList = (
      await request(`/projects/${projectId}/test-cases?status=archived&page=1&pageSize=200`, {
        token,
      })
    ).data;
    assert(
      archivedList.items.some((item) => item.id === archiveTarget.id),
      'archived case listed',
    );
    await request(`/projects/${projectId}/test-cases/${archiveTarget.id}/restore`, {
      method: 'POST',
      token,
      expectedStatus: 201,
    });
    console.log('[m3-smoke] asset versioning (edit/diff/rollback/immutability) + archive ok');

    // 5. Prepare suite cases: extraction chain, assertions, scripts
    const loginCase = findCase('POST', '/auth/login', 'positive');
    await request(`/projects/${projectId}/test-cases/${loginCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        extractions: [{ name: 'authToken', path: '$.token' }],
        changeSummary: '提取登录 token 供后续步骤使用',
      },
      expectedStatus: 200,
    });
    const getTodosCase = findCase('GET', '/todos', 'positive');
    await request(`/projects/${projectId}/test-cases/${getTodosCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        assertions: [
          ...getTodosCase.assertions,
          { type: 'header', path: 'content-type', expected: 'application/json' },
          {
            type: 'schema',
            schema: {
              type: 'array',
              items: { type: 'object', required: ['id', 'title', 'status'] },
            },
          },
        ],
        changeSummary: '增加响应头与 JSON Schema 断言',
      },
      expectedStatus: 200,
    });
    const createTodoCase = findCase('POST', '/todos', 'positive');
    await request(`/projects/${projectId}/test-cases/${createTodoCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        scripts: { post: "setVariable('createdId', response.body.id);" },
        extractions: [{ name: 'createdId', path: '$.id' }],
        changeSummary: '后置脚本记录创建结果',
      },
      expectedStatus: 200,
    });
    const updateTodoCase = findCase('PATCH', '/todos/{id}', 'positive');
    const deleteTodoCase = findCase('DELETE', '/todos/{id}', 'positive');
    const completeTodoCase = findCase('POST', '/todos/{id}/complete', 'positive');

    // 6. Suites CRUD
    const suite = (
      await request(`/projects/${projectId}/suites`, {
        method: 'POST',
        token,
        body: {
          name: 'smoke-pass',
          description: 'M3 smoke passing suite',
          type: 'smoke',
          caseIds: [
            loginCase.id,
            health.id,
            getTodosCase.id,
            createTodoCase.id,
            updateTodoCase.id,
            deleteTodoCase.id,
            completeTodoCase.id,
          ],
        },
        expectedStatus: 201,
      })
    ).data;
    assert(suite.caseIds.length === 7, 'suite has 7 cases');
    const updatedSuite = (
      await request(`/projects/${projectId}/suites/${suite.id}`, {
        method: 'PATCH',
        token,
        body: { description: 'M3 smoke passing suite (updated)' },
        expectedStatus: 200,
      })
    ).data;
    assert(updatedSuite.description.includes('updated'), 'suite updated');
    const suites = (await request(`/projects/${projectId}/suites`, { token })).data.items;
    assert(
      suites.some((item) => item.id === suite.id),
      'suite listed',
    );

    const failureSuite = (
      await request(`/projects/${projectId}/suites`, {
        method: 'POST',
        token,
        body: { name: 'failure-suite', type: 'regression', caseIds: [] },
        expectedStatus: 201,
      })
    ).data;

    // 7. Step variable extraction across cases (environment without secrets)
    const extractRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: {
          caseIds: [loginCase.id, getTodosCase.id],
          environmentId: localExtractEnv.id,
          name: 'extraction chain run',
        },
        expectedStatus: 201,
      })
    ).data;
    const extractFinished = await waitRun(token, projectId, extractRun.id);
    assert(
      extractFinished.status === 'succeeded',
      `extraction run: ${extractFinished.status} ${extractFinished.error ?? ''}`,
    );
    assert(extractFinished.stats.passed === 2, 'extraction chain passed 2 cases');
    console.log('[m3-smoke] step variable extraction across cases ok');

    // 8. Suite run with environment secret + assertions/scripts
    const suiteRun = (
      await request(`/projects/${projectId}/suites/${suite.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: localEnv.id },
        expectedStatus: 201,
      })
    ).data;
    const suiteFinished = await waitRun(token, projectId, suiteRun.id);
    assert(
      suiteFinished.status === 'succeeded',
      `suite run failed: ${suiteFinished.status} ${suiteFinished.error ?? ''}`,
    );
    const suiteStats = suiteFinished.stats;
    assert(suiteStats.total === 7, `suite total: ${suiteStats.total}`);
    assert(suiteStats.passed === 7, `suite passed: ${suiteStats.passed}`);
    assert(suiteStats.passRate === 1, `suite passRate: ${suiteStats.passRate}`);
    assert(suiteStats.endpointCoverage.total === 8, 'endpoint coverage total 8');
    assert(
      suiteStats.endpointCoverage.covered === 7,
      `endpoint coverage covered: ${suiteStats.endpointCoverage.covered}`,
    );
    assert(suiteStats.endpointCoverage.ratio === 0.875, 'endpoint coverage ratio 0.875');

    const report = (await request(`/projects/${projectId}/runs/${suiteRun.id}/report`, { token }))
      .data;
    assert(report.summary.passed === 7, 'report summary passed 7');
    assert(report.results.length === 7, 'report results length 7');
    assert(
      report.results.every((item) => item.status === 'passed'),
      'all results passed',
    );
    assert(
      report.results.every((item) => item.failedAssertions.length === 0),
      'no failed assertions',
    );

    const getTodosResult = report.results.find((item) => item.caseId === getTodosCase.id);
    assert(getTodosResult, 'getTodos result in report');
    assert(getTodosResult.artifacts.snapshotKey, 'artifact snapshot key stored');
    const artifact = (
      await request(
        `/projects/${projectId}/runs/${suiteRun.id}/results/${getTodosResult.id}/artifact`,
        { token },
      )
    ).data;
    assert(artifact.key === getTodosResult.artifacts.snapshotKey, 'artifact key matches');
    assert(
      artifact.content.request.headers.authorization === '***',
      'request authorization redacted in artifact',
    );
    assert(artifact.content.response.status === 200, 'artifact contains response snapshot');
    const loginResult = report.results.find((item) => item.caseId === loginCase.id);
    const loginArtifact = (
      await request(
        `/projects/${projectId}/runs/${suiteRun.id}/results/${loginResult.id}/artifact`,
        { token },
      )
    ).data;
    assert(
      loginArtifact.content.response.body.token === '***',
      'secret value redacted in response',
    );

    const caseAfterRun = (
      await request(`/projects/${projectId}/test-cases/${getTodosCase.id}`, { token })
    ).data;
    assert(caseAfterRun.runCount >= 2, `runCount: ${caseAfterRun.runCount}`);
    assert(caseAfterRun.passCount === caseAfterRun.runCount, 'passCount matches runCount');
    assert(caseAfterRun.stabilityScore === 1, `stabilityScore: ${caseAfterRun.stabilityScore}`);
    assert(caseAfterRun.lastRunStatus === 'passed', 'lastRunStatus passed');
    assert(Boolean(caseAfterRun.lastVerifiedAt), 'lastVerifiedAt set');
    assert(caseAfterRun.recentResults.length >= 2, 'execution history attached to asset');
    console.log('[m3-smoke] suite run + report + artifacts + redaction + case stats ok');

    // 9. Data set iterations + variable placeholders
    const dataSetCase = findCase('GET', '/todos', 'boundary');
    await request(`/projects/${projectId}/test-cases/${dataSetCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        request: { ...dataSetCase.request, query: { status: '{{statusFilter}}' } },
        assertions: [
          { type: 'status', expected: 200 },
          { type: 'jsonType', path: '$', expected: 'array' },
          {
            type: 'businessRule',
            expression:
              "status === 200 && Array.isArray(body) && body.length === 1 && ['open','done'].includes(body[0].status)",
          },
        ],
        changeSummary: '参数化 status 查询以支持数据集',
      },
      expectedStatus: 200,
    });
    const dataSet = (
      await request(`/projects/${projectId}/data-sets`, {
        method: 'POST',
        token,
        body: {
          name: 'status-rows',
          description: 'status query rows',
          rows: [{ statusFilter: 'open' }, { statusFilter: 'done' }],
        },
        expectedStatus: 201,
      })
    ).data;
    assert(dataSet.rows.length === 2, 'data set rows 2');
    const dataSets = (await request(`/projects/${projectId}/data-sets`, { token })).data.items;
    assert(
      dataSets.some((item) => item.id === dataSet.id),
      'data set listed',
    );
    const dataSetRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: {
          caseIds: [dataSetCase.id],
          environmentId: localEnv.id,
          dataSetId: dataSet.id,
          name: 'dataset run',
        },
        expectedStatus: 201,
      })
    ).data;
    const dataSetFinished = await waitRun(token, projectId, dataSetRun.id);
    assert(
      dataSetFinished.status === 'succeeded',
      `dataset run: ${dataSetFinished.status} ${dataSetFinished.error ?? ''}`,
    );
    assert(dataSetFinished.stats.total === 2, 'dataset total 2');
    assert(dataSetFinished.stats.iterations === 2, 'dataset iterations 2');
    assert(dataSetFinished.stats.passed === 2, 'dataset passed 2');
    const dataSetReport = (
      await request(`/projects/${projectId}/runs/${dataSetRun.id}/report`, { token })
    ).data;
    assert(dataSetReport.results.length === 2, 'dataset report results 2');
    const urls = dataSetReport.results.map((item) => String(item.request.url));
    assert(
      urls.some((url) => url.includes('status=open')),
      'dataset row 1 rendered',
    );
    assert(
      urls.some((url) => url.includes('status=done')),
      'dataset row 2 rendered',
    );
    console.log('[m3-smoke] data set iterations + placeholders ok');

    // 10. Failure diagnosis + retry
    const brokenCase = findCase('GET', '/todos/{id}', 'positive');
    await request(`/projects/${projectId}/test-cases/${brokenCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        request: { ...brokenCase.request, pathParams: { id: '999' } },
        description: 'M3 smoke: deliberately broken for failure diagnosis',
        changeSummary: '改为不存在的 id 以验证失败诊断',
      },
      expectedStatus: 200,
    });
    await request(`/projects/${projectId}/suites/${failureSuite.id}`, {
      method: 'PATCH',
      token,
      body: { caseIds: [brokenCase.id] },
      expectedStatus: 200,
    });
    const failRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: {
          caseIds: [brokenCase.id],
          environmentId: localEnv.id,
          name: 'failure diagnosis run',
        },
        expectedStatus: 201,
      })
    ).data;
    const failFinished = await waitRun(token, projectId, failRun.id);
    assert(failFinished.status === 'failed', `fail run status: ${failFinished.status}`);
    assert(failFinished.stats.failed === 1, 'fail run failed=1');
    const failReport = (
      await request(`/projects/${projectId}/runs/${failRun.id}/report`, { token })
    ).data;
    assert(failReport.summary.passRate === 0, 'fail report passRate 0');
    const failedResult = failReport.results[0];
    assert(failedResult.status === 'failed', 'failed result status');
    const statusDiff = failedResult.failedAssertions.find((item) => item.type === 'status');
    assert(statusDiff, 'status assertion diff present');
    assert(statusDiff.expected === 200 && statusDiff.actual === 404, 'expected vs actual captured');
    assert(statusDiff.message.includes('expected status 200, got 404'), 'failure message captured');
    assert(
      failReport.summary.failureReasons.some((item) =>
        item.reason.includes('expected status 200, got 404'),
      ),
      'failureReasons aggregated',
    );
    const brokenAfterFail = (
      await request(`/projects/${projectId}/test-cases/${brokenCase.id}`, { token })
    ).data;
    assert(brokenAfterFail.lastRunStatus === 'failed', 'case lastRunStatus failed');
    assert(brokenAfterFail.stabilityScore === 0, 'case stability 0 after first failure');

    const retried = (
      await request(`/projects/${projectId}/runs/${failRun.id}/retry`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(retried.id !== failRun.id, 'retry creates a new run');
    const retriedFinished = await waitRun(token, projectId, retried.id);
    assert(retriedFinished.status === 'failed', 'retried run failed again');
    assert(retriedFinished.trigger === 'retry', 'retry trigger recorded');
    assert(retriedFinished.name.includes('重试'), 'retry name recorded');
    console.log('[m3-smoke] failure diagnosis + retry ok');

    // 11. Share link (read-only public report)
    const share = (
      await request(`/projects/${projectId}/runs/${suiteRun.id}/share`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(share.shareToken, 'share token created');
    const shared = await request(`/public/runs/${share.shareToken}`, { expectedStatus: 200 });
    assert(shared.data.summary.passed === 7, 'shared report summary');
    assert(shared.data.results.length === 7, 'shared report results');
    await request(`/projects/${projectId}/runs/${suiteRun.id}/share`, {
      method: 'DELETE',
      token,
      expectedStatus: 200,
    });
    await request(`/public/runs/${share.shareToken}`, { expectedStatus: 404 });
    console.log('[m3-smoke] report share + revoke ok');

    // 12. Cancel a running run
    const slowCase = findCase('POST', '/todos', 'idempotency');
    await request(`/projects/${projectId}/test-cases/${slowCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        request: {
          ...slowCase.request,
          headers: { ...(slowCase.request.headers ?? {}), 'x-delay-ms': '1500' },
        },
        changeSummary: 'M3 smoke: slow case for cancel test',
      },
      expectedStatus: 200,
    });
    const cancelRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: { caseIds: [slowCase.id], environmentId: localEnv.id, name: 'cancel run' },
        expectedStatus: 201,
      })
    ).data;
    let running = false;
    for (let index = 0; index < 50; index += 1) {
      const { data } = await request(`/projects/${projectId}/runs/${cancelRun.id}`, { token });
      if (data.status === 'running') {
        running = true;
        break;
      }
      if (['succeeded', 'failed', 'cancelled'].includes(data.status)) break;
      await sleep(50);
    }
    assert(running, 'slow run reached running state');
    const cancelled = (
      await request(`/projects/${projectId}/runs/${cancelRun.id}/cancel`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(cancelled.status === 'cancelled', 'cancel marks run cancelled');
    let cancelFinal;
    for (let index = 0; index < 60; index += 1) {
      const { data } = await request(`/projects/${projectId}/runs/${cancelRun.id}`, { token });
      if (data.finishedAt) {
        cancelFinal = data;
        break;
      }
      await sleep(100);
    }
    assert(cancelFinal, 'cancelled run finalized');
    assert(cancelFinal.status === 'cancelled', 'cancelled run stays cancelled');
    assert(cancelFinal.error === 'Cancelled by user', 'cancelled run error recorded');
    console.log('[m3-smoke] run cancellation ok');

    // 13. SSRF protection: metadata endpoint always blocked
    const ssrfCase = findCase('POST', '/todos', 'boundary');
    await request(`/projects/${projectId}/test-cases/${ssrfCase.id}`, {
      method: 'PATCH',
      token,
      body: {
        path: 'http://169.254.169.254/latest/meta-data',
        description: 'M3 smoke: SSRF metadata probe',
        changeSummary: 'M3 smoke: SSRF probe',
      },
      expectedStatus: 200,
    });
    const ssrfRun = (
      await request(`/projects/${projectId}/runs`, {
        method: 'POST',
        token,
        body: { caseIds: [ssrfCase.id], environmentId: localEnv.id, name: 'ssrf run' },
        expectedStatus: 201,
      })
    ).data;
    const ssrfFinished = await waitRun(token, projectId, ssrfRun.id);
    assert(ssrfFinished.status === 'failed', `ssrf run status: ${ssrfFinished.status}`);
    const ssrfReport = (
      await request(`/projects/${projectId}/runs/${ssrfRun.id}/report`, { token })
    ).data;
    assert(ssrfReport.results[0].status === 'error', 'ssrf result error');
    assert(ssrfReport.results[0].error.includes('SSRF blocked'), 'ssrf blocked message');
    console.log('[m3-smoke] SSRF metadata blocking ok');

    // 14. Asset export (JSON + YAML, with versions)
    const exportJsonRaw = await requestRaw(
      `/projects/${projectId}/assets/export?format=json&includeVersions=true`,
      { token },
    );
    assert(exportJsonRaw.status === 200, 'json export status');
    assert(
      (exportJsonRaw.headers.get('content-type') ?? '').includes('application/json'),
      'json export content-type',
    );
    const exported = JSON.parse(exportJsonRaw.text);
    assert(exported.format === 'testmind-assets', 'export format marker');
    assert(exported.formatVersion === 1, 'export format version');
    assert(exported.project.id === projectId, 'export project');
    assert(exported.testCases.length >= 30, 'export cases');
    assert(
      exported.testSuites.some((item) => item.id === suite.id),
      'export suites',
    );
    assert(
      exported.testDataSets.some((item) => item.id === dataSet.id),
      'export data sets',
    );
    const exportedHealth = exported.testCases.find((item) => item.id === health.id);
    assert(exportedHealth.versions.length >= 4, 'export includes version history');

    const exportYamlRaw = await requestRaw(
      `/projects/${projectId}/assets/export?format=yaml&status=archived`,
      { token },
    );
    assert(exportYamlRaw.status === 200, 'yaml export status');
    assert((exportYamlRaw.headers.get('content-type') ?? '').includes('yaml'), 'yaml content-type');
    assert(exportYamlRaw.text.includes('format: testmind-assets'), 'yaml export content');
    console.log('[m3-smoke] asset export (json/yaml + versions) ok');

    // 15. CLI: run suite (pass/fail exit codes, --json) + export
    const cliDir = mkdtempSync(join(tmpdir(), 'testmind-m3-cli-'));
    try {
      const cliEnv = { TESTMIND_CONFIG_DIR: cliDir };
      let cli = await runCli(['config', 'set', 'serverUrl', BASE_URL], cliEnv);
      assert(cli.status === 0, `cli config set failed: ${cli.stderr}`);
      cli = await runCli(['login', '--email', ADMIN_EMAIL, '--password', ADMIN_PASSWORD], cliEnv);
      assert(cli.status === 0, `cli login failed: ${cli.stderr}`);
      cli = await runCli(
        ['run', 'suite', 'smoke-pass', '--project', projectId, '--env', localEnv.id],
        cliEnv,
      );
      assert(cli.status === 0, `cli run suite failed (${cli.status}): ${cli.stdout} ${cli.stderr}`);
      assert(cli.stdout.includes('succeeded'), 'cli run output shows succeeded');
      assert(cli.stdout.includes('passed 7/7'), 'cli run output shows passed 7/7');

      cli = await runCli(
        ['run', 'suite', 'smoke-pass', '--project', projectId, '--env', localEnv.id, '--json'],
        cliEnv,
      );
      assert(cli.status === 0, `cli run suite --json failed: ${cli.stderr}`);
      const cliJson = JSON.parse(cli.stdout);
      assert(cliJson.run.status === 'succeeded', 'cli json run status');
      assert(cliJson.report.summary.passed === 7, 'cli json report summary');

      cli = await runCli(
        ['run', 'suite', 'failure-suite', '--project', projectId, '--env', localEnv.id],
        cliEnv,
      );
      assert(cli.status !== 0, 'cli run suite returns non-zero on failure');
      assert(cli.stdout.includes('FAIL'), 'cli failure output includes FAIL');

      const exportFile = join(cliDir, 'assets.json');
      cli = await runCli(
        ['export', '--project', projectId, '--format', 'json', '--output', exportFile],
        cliEnv,
      );
      assert(cli.status === 0, `cli export failed: ${cli.stderr}`);
      const exportedFile = JSON.parse(readFileSync(exportFile, 'utf8'));
      assert(exportedFile.format === 'testmind-assets', 'cli export file content');
      assert(exportedFile.testCases.length >= 30, 'cli export cases');

      cli = await runCli(['export', '--project', projectId, '--format', 'yaml'], cliEnv);
      assert(cli.status === 0, `cli yaml export failed: ${cli.stderr}`);
      assert(cli.stdout.includes('format: testmind-assets'), 'cli yaml export stdout');
    } finally {
      rmSync(cliDir, { recursive: true, force: true });
    }
    console.log('[m3-smoke] CLI run suite / export ok');

    console.log('[m3-smoke] ALL CHECKS PASSED');
  } finally {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
  }
}

main().catch((error) => {
  console.error('[m3-smoke] FAILED:', error.message);
  process.exitCode = 1;
});

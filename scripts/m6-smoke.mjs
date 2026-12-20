#!/usr/bin/env node
/**
 * M6 API smoke test: performance testing with real k6.
 * Covers: template listing, AI/fixture scenario generation, approval gating, k6 execution,
 * metrics/time-series/threshold parsing, artifacts, AI interpretation, baseline create/confirm/compare,
 * degradation detection, threshold failure, scenario versioning, limits, cancel.
 * Requires k6 v2.x (K6_BIN or k6 in PATH).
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

async function waitRun(token, projectId, runId, timeoutMs = 45000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/perf/runs/${runId}`, { token });
    if (['succeeded', 'failed', 'cancelled', 'error'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`perf run ${runId} timed out (status=${data.status})`);
    }
    await sleep(400);
  }
}

function createMockServer() {
  const state = { delayMs: 60 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = (req.method ?? 'GET').toUpperCase();
    for await (const _chunk of req) {
      // drain
    }
    const send = (status, payload) => {
      res.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' });
      res.end(payload === undefined ? undefined : JSON.stringify(payload));
    };
    if (url.pathname === '/health' || url.pathname === '/todos' || url.pathname === '/todos/1') {
      if (state.delayMs > 0) await sleep(state.delayMs);
    }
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
      return send(201, { ...seed, id: '2' });
    }
    return send(404, { error: 'not found' });
  });
  return { server, state };
}

async function main() {
  console.log(`[m6-smoke] target: ${BASE_URL}`);
  const { server: mockServer, state: mockState } = createMockServer();
  await new Promise((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
  const mockBaseUrl = `http://127.0.0.1:${mockServer.address().port}`;

  try {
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

    const project = (
      await request('/projects', {
        method: 'POST',
        token,
        body: { name: `M6 Smoke ${Date.now()}`, description: 'M6 perf smoke' },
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
    const spec = readFileSync(resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'), 'utf8');
    await request(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      token,
      body: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
      expectedStatus: 201,
    });

    // 1. Templates + scenario generation
    const templates = (await request(`/projects/${projectId}/perf/templates`, { token })).data
      .items;
    assert(templates.length === 4, `templates: ${templates.length}`);
    assert(
      templates.some((item) => item.key === 'smoke'),
      'smoke template present',
    );
    const scenario = (
      await request(`/projects/${projectId}/perf/scenarios/generate`, {
        method: 'POST',
        token,
        body: {
          name: 'M6 Smoke 性能场景',
          template: 'smoke',
          targetEndpoints: ['GET /health'],
        },
        expectedStatus: 201,
      })
    ).data;
    assert(scenario.status === 'draft', 'generated scenario is draft');
    assert(scenario.version === 1, 'scenario version 1');
    assert(scenario.source === 'fixture' || scenario.source === 'ai', 'scenario source recorded');
    assert(scenario.script.includes('/health'), 'script targets /health');
    assert(scenario.loadProfile.maxVus === 2, 'smoke template max VUs 2');
    assert(scenario.thresholds.p95Ms === 500, 'default p95 threshold 500');

    // Unapproved scenario cannot run
    await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
      method: 'POST',
      token,
      body: { environmentId: env.id },
      expectedStatus: 409,
    });
    const approved = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/approve`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(approved.status === 'approved', 'scenario approved');

    // 2. Execute with real k6 (baseline-free)
    const run1 = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    const run1Done = await waitRun(token, projectId, run1.id);
    assert(
      run1Done.status === 'succeeded',
      `run1 status: ${run1Done.status} ${run1Done.error ?? ''}`,
    );
    assert(run1Done.passedThresholds === true, 'run1 passed thresholds');
    const m1 = run1Done.metrics;
    assert(m1.p95Ms >= 50 && m1.p95Ms < 500, `run1 p95: ${m1.p95Ms}`);
    assert(m1.rps > 0 && m1.totalRequests > 0, 'run1 rps/requests recorded');
    assert(m1.errorRate === 0, `run1 errorRate: ${m1.errorRate}`);
    assert(m1.maxVus >= 2, `run1 maxVus: ${m1.maxVus}`);
    assert(run1Done.timeSeries.length > 0, 'run1 time series collected');
    assert(run1Done.thresholdResults.length >= 2, 'run1 threshold results');
    assert(
      run1Done.thresholdResults.every((item) => item.passed === true),
      'run1 all thresholds passed',
    );
    assert(run1Done.baselineComparison.status === 'no_baseline', 'run1 no baseline');
    assert(run1Done.aiInterpretation && run1Done.aiInterpretation.summary, 'run1 interpretation');
    assert(
      run1Done.aiInterpretation.evidence.metrics.p95Ms === m1.p95Ms,
      'interpretation evidence metrics',
    );
    assert(run1Done.aiInterpretation.confidence > 0, 'interpretation confidence');
    for (const item of [
      ...(run1Done.aiInterpretation.bottlenecks ?? []),
      ...(run1Done.aiInterpretation.suggestions ?? []),
    ]) {
      assert(item.evidence && item.evidence.length > 0, 'interpretation item has evidence');
    }
    assert(run1Done.artifacts.summaryKey, 'summary artifact uploaded');
    assert(run1Done.artifacts.metricsKey, 'metrics artifact uploaded');
    assert(run1Done.artifacts.scriptKey, 'script artifact uploaded');

    const summaryArtifact = (
      await request(`/projects/${projectId}/perf/runs/${run1.id}/artifacts/summary`, { token })
    ).data;
    assert(summaryArtifact.content.metrics?.http_req_duration, 'summary artifact content');
    const metricsArtifact = (
      await request(`/projects/${projectId}/perf/runs/${run1.id}/artifacts/metrics`, { token })
    ).data;
    assert(typeof metricsArtifact.content === 'string', 'metrics artifact raw jsonl');
    assert(metricsArtifact.content.includes('"metric"'), 'metrics artifact contains points');
    const scriptArtifact = (
      await request(`/projects/${projectId}/perf/runs/${run1.id}/artifacts/script`, { token })
    ).data;
    assert(scriptArtifact.content.includes('/health'), 'script artifact content');
    const report = (await request(`/projects/${projectId}/perf/runs/${run1.id}/report`, { token }))
      .data;
    assert(report.metrics.p95Ms === m1.p95Ms, 'report metrics match');
    console.log(
      `[m6-smoke] k6 run ok: p95=${m1.p95Ms}ms p99=${m1.p99Ms}ms rps=${m1.rps} errorRate=${m1.errorRate} requests=${m1.totalRequests} points=${run1Done.timeSeries.length}`,
    );

    // 3. Baseline create (pending) + confirmation activation
    const baseline1 = (
      await request(`/projects/${projectId}/perf/runs/${run1.id}/baseline`, {
        method: 'POST',
        token,
        body: { name: 'M6 基线 v1' },
        expectedStatus: 201,
      })
    ).data;
    assert(baseline1.status === 'pending', `baseline status: ${baseline1.status}`);
    const baselinesBefore = (await request(`/projects/${projectId}/perf/baselines`, { token })).data
      .items;
    assert(
      baselinesBefore.length === 1 && baselinesBefore[0].status === 'pending',
      'baseline pending before confirm',
    );
    const activated1 = (
      await request(`/projects/${projectId}/perf/baselines/${baseline1.id}/activate`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(activated1.status === 'active', 'baseline activated');
    assert(Boolean(activated1.activatedAt), 'baseline activatedAt set');

    // 4. Rerun with same latency -> stable vs baseline
    const run2 = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    const run2Done = await waitRun(token, projectId, run2.id);
    assert(
      run2Done.status === 'succeeded',
      `run2 status: ${run2Done.status} ${run2Done.error ?? ''}`,
    );
    assert(run2Done.baselineComparison.available === true, 'run2 baseline available');
    assert(
      run2Done.baselineComparison.status === 'stable',
      `run2 baseline status: ${run2Done.baselineComparison.status}`,
    );
    assert(run2Done.baselineComparison.baselineId === baseline1.id, 'run2 compares to baseline1');
    assert(run2Done.baselineComparison.versionMatch === true, 'run2 version matches baseline');

    // 5. Degradation: increase latency 3x -> degraded + AI/heuristic interpretation with evidence
    mockState.delayMs = 180;
    const run3 = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    const run3Done = await waitRun(token, projectId, run3.id);
    assert(
      run3Done.status === 'succeeded',
      `run3 status: ${run3Done.status} ${run3Done.error ?? ''}`,
    );
    assert(
      run3Done.baselineComparison.status === 'degraded',
      `run3 baseline status: ${run3Done.baselineComparison.status}`,
    );
    assert(run3Done.baselineComparison.degradedMetrics.includes('p95Ms'), 'run3 p95 degraded');
    assert(
      run3Done.aiInterpretation.verdict === 'degraded',
      `run3 verdict: ${run3Done.aiInterpretation.verdict}`,
    );
    assert(run3Done.aiInterpretation.degradation.detected === true, 'run3 degradation detected');
    assert(
      run3Done.aiInterpretation.evidence.baselineComparison.status === 'degraded',
      'run3 interpretation evidence includes baseline comparison',
    );
    const reinterp = (
      await request(`/projects/${projectId}/perf/runs/${run3.id}/interpret`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(reinterp.aiInterpretation.summary, 're-interpretation generated');
    console.log(
      `[m6-smoke] baseline stable/degraded ok: run3 p95=${run3Done.metrics.p95Ms}ms baseline=${run1Done.metrics.p95Ms}ms verdict=${run3Done.aiInterpretation.verdict}`,
    );

    // 6. Threshold failure marks run failed
    const scenarioV2 = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}`, {
        method: 'PATCH',
        token,
        body: { thresholds: { p95Ms: 1 }, regenerateScript: true },
        expectedStatus: 200,
      })
    ).data;
    assert(scenarioV2.version === 2, `scenario version: ${scenarioV2.version}`);
    assert(scenarioV2.status === 'draft', 'edited scenario requires re-approval');
    await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
      method: 'POST',
      token,
      body: { environmentId: env.id },
      expectedStatus: 409,
    });
    await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/approve`, {
      method: 'POST',
      token,
      expectedStatus: 201,
    });
    const run4 = (
      await request(`/projects/${projectId}/perf/scenarios/${scenario.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    const run4Done = await waitRun(token, projectId, run4.id);
    assert(run4Done.status === 'failed', `run4 status: ${run4Done.status}`);
    assert(run4Done.passedThresholds === false, 'run4 thresholds failed');
    assert(
      run4Done.thresholdResults.some((item) => item.passed === false),
      'run4 has failed threshold result',
    );
    assert(
      run4Done.aiInterpretation.verdict === 'threshold_failed',
      `run4 verdict: ${run4Done.aiInterpretation.verdict}`,
    );
    await request(`/projects/${projectId}/perf/runs/${run4.id}/baseline`, {
      method: 'POST',
      token,
      body: {},
      expectedStatus: 400,
    });
    console.log('[m6-smoke] threshold failure -> failed run + rejected baseline ok');

    // 7. Baseline update requires confirmation; activating new baseline archives old one
    const baseline2 = (
      await request(`/projects/${projectId}/perf/runs/${run3.id}/baseline`, {
        method: 'POST',
        token,
        body: { name: 'M6 基线 v2' },
        expectedStatus: 201,
      })
    ).data;
    assert(baseline2.status === 'pending', 'second baseline pending');
    const activated2 = (
      await request(`/projects/${projectId}/perf/baselines/${baseline2.id}/activate`, {
        method: 'POST',
        token,
        expectedStatus: 201,
      })
    ).data;
    assert(activated2.status === 'active', 'second baseline active');
    const baselinesAfter = (await request(`/projects/${projectId}/perf/baselines`, { token })).data
      .items;
    const activeList = baselinesAfter.filter((item) => item.status === 'active');
    const archivedList = baselinesAfter.filter((item) => item.status === 'archived');
    assert(activeList.length === 1 && activeList[0].id === baseline2.id, 'single active baseline');
    assert(
      archivedList.some((item) => item.id === baseline1.id),
      'old baseline archived',
    );
    console.log('[m6-smoke] baseline update confirmation + archive old ok');

    // 8. Limits validation
    await request(`/projects/${projectId}/perf/scenarios/${scenario.id}`, {
      method: 'PATCH',
      token,
      body: { stages: [{ duration: '3s', target: 999 }], regenerateScript: true },
      expectedStatus: 400,
    });
    await request(`/projects/${projectId}/perf/scenarios/${scenario.id}`, {
      method: 'PATCH',
      token,
      body: { stages: [{ duration: '700s', target: 1 }], regenerateScript: true },
      expectedStatus: 400,
    });
    console.log('[m6-smoke] VU / duration limits validation ok');

    // 9. Cancel a running perf run
    mockState.delayMs = 60;
    const longScenario = (
      await request(`/projects/${projectId}/perf/scenarios/generate`, {
        method: 'POST',
        token,
        body: { name: 'M6 Cancel 场景', template: 'ramp', targetEndpoints: ['GET /health'] },
        expectedStatus: 201,
      })
    ).data;
    await request(`/projects/${projectId}/perf/scenarios/${longScenario.id}/approve`, {
      method: 'POST',
      token,
      expectedStatus: 201,
    });
    const cancelRun = (
      await request(`/projects/${projectId}/perf/scenarios/${longScenario.id}/run`, {
        method: 'POST',
        token,
        body: { environmentId: env.id },
        expectedStatus: 201,
      })
    ).data;
    let running = false;
    for (let index = 0; index < 40; index += 1) {
      const { data } = await request(`/projects/${projectId}/perf/runs/${cancelRun.id}`, { token });
      if (data.status === 'running') {
        running = true;
        break;
      }
      if (['succeeded', 'failed', 'cancelled', 'error'].includes(data.status)) break;
      await sleep(250);
    }
    assert(running, 'long perf run reached running');
    await sleep(1000);
    await request(`/projects/${projectId}/perf/runs/${cancelRun.id}/cancel`, {
      method: 'POST',
      token,
      expectedStatus: 201,
    });
    let cancelled;
    for (let index = 0; index < 40; index += 1) {
      const { data } = await request(`/projects/${projectId}/perf/runs/${cancelRun.id}`, { token });
      if (data.status === 'cancelled' && data.finishedAt) {
        cancelled = data;
        break;
      }
      await sleep(300);
    }
    assert(cancelled, 'cancelled perf run finalized');
    console.log('[m6-smoke] perf run cancellation ok');

    console.log('[m6-smoke] ALL CHECKS PASSED');
  } finally {
    await new Promise((resolveClose) => mockServer.close(() => resolveClose()));
  }
}

main().catch((error) => {
  console.error('[m6-smoke] FAILED:', error.message);
  process.exitCode = 1;
});

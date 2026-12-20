#!/usr/bin/env node
/**
 * M7 API smoke test: Web UI automation with Playwright + layered self-healing.
 * Covers: fixture UI case generation, real browser execution (login / CRUD / critical path),
 * screenshots/trace/video upload, layer-1 fallback, layer-2 aria-tree healing, locator proposals
 * (accept / reject), consecutive-heal flaky & needs_maintenance marking, assertion guardrail
 * (no silent assertion change, human confirmation), heal metrics.
 * Requires Playwright Chromium installed (pnpm exec playwright install chromium).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSampleWebApp } from '../examples/sample-web-app/server.mjs';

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

async function request(
  path,
  { method = 'GET', token, body, expectedStatus, allowedStatuses } = {},
) {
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
  } else if (allowedStatuses) {
    assert(
      allowedStatuses.includes(response.status),
      `${method} ${path} expected one of ${allowedStatuses.join(',')}, got ${response.status}: ${text.slice(0, 300)}`,
    );
  } else if (!response.ok) {
    throw new Error(`${method} ${path} failed with ${response.status}: ${text.slice(0, 300)}`);
  }
  return { status: response.status, data };
}

async function fetchBinary(path, token) {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    buffer,
  };
}

async function waitRun(token, projectId, runId, timeoutMs = 120000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/runs/${runId}`, { token });
    if (['succeeded', 'failed', 'cancelled'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`UI run ${runId} timed out (status=${data.status})`);
    }
    await sleep(500);
  }
}

async function runCases(token, projectId, caseIds, environmentId) {
  const { data: run } = await request(`/projects/${projectId}/runs`, {
    method: 'POST',
    token,
    body: { caseIds, environmentId },
    expectedStatus: 201,
  });
  const finished = await waitRun(token, projectId, run.id);
  const { data: report } = await request(`/projects/${projectId}/runs/${run.id}/report`, { token });
  return { run: finished, report };
}

async function setVariant(appUrl, variant) {
  const response = await fetch(`${appUrl}/__variant`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ variant }),
  });
  assert(response.ok, `failed to set sample web app variant=${variant}`);
}

async function main() {
  console.log(`[m7-smoke] target: ${BASE_URL}`);
  const sampleApp = await startSampleWebApp({ port: 0, variant: 'normal' });
  console.log(`[m7-smoke] sample web app: ${sampleApp.url}`);

  try {
    const setup = await request('/auth/setup', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
      allowedStatuses: [201, 409],
    });
    assert([201, 409].includes(setup.status), 'setup should return 201 or 409');
    const { data: auth } = await request('/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    const token = auth.accessToken;

    const { data: project } = await request('/projects', {
      method: 'POST',
      token,
      body: { name: `M7 Smoke ${Date.now()}`, description: 'M7 UI smoke' },
      expectedStatus: 201,
    });
    const projectId = project.id;
    const { data: environment } = await request(`/projects/${projectId}/environments`, {
      method: 'POST',
      token,
      body: { name: 'local-web', baseUrl: sampleApp.url },
      expectedStatus: 201,
    });
    const spec = readFileSync(resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'), 'utf8');
    await request(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      token,
      body: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
      expectedStatus: 201,
    });

    // ---------- 1. Fixture UI case generation ----------
    const { data: generated } = await request(`/projects/${projectId}/ui/cases/generate`, {
      method: 'POST',
      token,
      body: {},
      expectedStatus: 201,
    });
    assert(generated.source === 'fixture', `expected fixture source, got ${generated.source}`);
    assert(
      generated.items.length >= 3,
      `expected >=3 generated cases, got ${generated.items.length}`,
    );
    const scenarios = generated.items.map((item) => item.scenario);
    assert(
      scenarios.includes('login') &&
        scenarios.includes('crud') &&
        scenarios.includes('critical_path'),
      `unexpected generated scenarios: ${scenarios.join(',')}`,
    );
    for (const item of generated.items) {
      assert(item.type === 'ui_web' && item.platform === 'web', 'generated case type/platform');
      assert(Array.isArray(item.steps) && item.steps.length > 0, 'generated case steps');
      for (const step of item.steps) {
        if (step.target) {
          assert(step.target.strategy !== 'css', 'generated cases must not use css locators');
        }
      }
    }
    console.log(
      `[m7-smoke] generated ${generated.items.length} UI cases (${scenarios.join(', ')})`,
    );
    const loginCase = generated.items.find((item) => item.scenario === 'login');
    const crudCase = generated.items.find((item) => item.scenario === 'crud');
    const criticalCase = generated.items.find((item) => item.scenario === 'critical_path');

    // ---------- 2. Normal login flow: browser execution + artifacts ----------
    const loginRun = await runCases(token, projectId, [loginCase.id], environment.id);
    assert(loginRun.run.status === 'succeeded', `login run status=${loginRun.run.status}`);
    assert(loginRun.run.type === 'ui', `expected run type ui, got ${loginRun.run.type}`);
    assert(loginRun.report.results.length === 1, 'login run should have 1 result');
    const loginResult = loginRun.report.results[0];
    assert(loginResult.type === 'ui_web', 'result type should be ui_web');
    assert(loginResult.status === 'passed', `login result status=${loginResult.status}`);
    assert(loginResult.healed === false, 'normal login run should not be healed');
    assert(
      loginResult.steps.every((step) => step.status === 'passed'),
      'all login steps passed',
    );
    const loginFiles = loginResult.artifacts?.files ?? {};
    assert(Boolean(loginFiles['trace.zip']), 'trace.zip should be uploaded');
    assert(Boolean(loginFiles['final.png']), 'final.png should be uploaded');
    assert(Boolean(loginFiles['video.webm']), 'video.webm should be uploaded');
    const finalPng = await fetchBinary(
      `/projects/${projectId}/ui/results/${loginResult.id}/artifacts/final.png`,
      token,
    );
    assert(finalPng.status === 200, `final.png artifact status=${finalPng.status}`);
    assert(finalPng.contentType.includes('image/png'), 'final.png content-type');
    assert(finalPng.buffer.length > 500, 'final.png should not be empty');
    const traceZip = await fetchBinary(
      `/projects/${projectId}/ui/results/${loginResult.id}/artifacts/trace.zip`,
      token,
    );
    assert(traceZip.status === 200 && traceZip.buffer.length > 500, 'trace.zip artifact');
    console.log(
      `[m7-smoke] login case ok: steps=${loginResult.steps.length} artifacts=${Object.keys(loginFiles).join(',')}`,
    );

    // ---------- 3. CRUD flow + critical path redirect ----------
    const crudRun = await runCases(token, projectId, [crudCase.id], environment.id);
    assert(crudRun.run.status === 'succeeded', `crud run status=${crudRun.run.status}`);
    const crudResult = crudRun.report.results[0];
    assert(crudResult.status === 'passed' && crudResult.steps.length >= 10, 'crud case passed');
    const criticalRun = await runCases(token, projectId, [criticalCase.id], environment.id);
    assert(
      criticalRun.run.status === 'succeeded',
      `critical path run status=${criticalRun.run.status}`,
    );
    console.log('[m7-smoke] CRUD + critical path flows ok');

    // ---------- 4. Layer-1 explicit fallback locator + proposal accept ----------
    const { data: layer1Case } = await request(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      token,
      body: {
        name: 'M7 Layer1 候选回退',
        path: '/login',
        scenario: 'smoke',
        steps: [
          { action: 'goto', path: '/login' },
          {
            action: 'click',
            description: '主定位器失效时回退到语义候选',
            target: { strategy: 'testid', value: 'missing-login-btn' },
            fallbacks: [{ strategy: 'role', role: 'button', name: '登录' }],
          },
          { action: 'assertUrl', expected: '/todos', match: 'contains' },
        ],
      },
      expectedStatus: 201,
    });
    const layer1Run = await runCases(token, projectId, [layer1Case.id], environment.id);
    assert(layer1Run.run.status === 'succeeded', `layer1 run status=${layer1Run.run.status}`);
    const layer1Result = layer1Run.report.results[0];
    assert(layer1Result.healed === true, 'layer1 result should be marked healed');
    const layer1Heal = layer1Result.healRecords.find((record) => record.status === 'healed');
    assert(layer1Heal?.layer === 1, `expected layer 1 heal, got ${layer1Heal?.layer}`);
    assert(
      layer1Heal?.newLocator?.role === 'button' && layer1Heal?.newLocator?.name === '登录',
      'layer1 new locator',
    );
    assert(
      layer1Heal?.verification?.actionSucceeded === true,
      'layer1 verification actionSucceeded',
    );
    assert(Boolean(layer1Heal?.snapshotKey), 'layer1 heal snapshotKey should be uploaded');
    const { data: layer1Proposals } = await request(
      `/projects/${projectId}/ui/proposals?caseId=${layer1Case.id}&status=pending`,
      { token },
    );
    assert(
      layer1Proposals.items.length === 1,
      `expected 1 pending layer1 proposal, got ${layer1Proposals.items.length}`,
    );
    const acceptLayer1 = await request(
      `/projects/${projectId}/ui/proposals/${layer1Proposals.items[0].id}/accept`,
      { method: 'POST', token, body: {} },
    );
    assert(acceptLayer1.data.proposal.status === 'applied', 'layer1 proposal applied');
    assert(acceptLayer1.data.case.version === 2, 'layer1 case version bumped');
    assert(
      acceptLayer1.data.case.steps[1].target.role === 'button' &&
        acceptLayer1.data.case.steps[1].target.name === '登录',
      'layer1 case step locator updated',
    );
    console.log('[m7-smoke] layer-1 fallback heal + proposal accept ok');

    // ---------- 5. Layer-2 aria-tree heal, consecutive-heal marking, proposals ----------
    await setVariant(sampleApp.url, 'renamed');
    const renamed1 = await runCases(token, projectId, [loginCase.id], environment.id);
    assert(renamed1.run.status === 'succeeded', `renamed run1 status=${renamed1.run.status}`);
    const renamedResult1 = renamed1.report.results[0];
    assert(renamedResult1.healed === true, 'renamed run should be healed');
    const layer2Heals = renamedResult1.healRecords.filter(
      (record) => record.status === 'healed' && record.layer === 2,
    );
    assert(layer2Heals.length >= 3, `expected >=3 layer2 heals, got ${layer2Heals.length}`);
    assert(
      layer2Heals.some((record) => record.newLocator?.name === '电子邮箱'),
      'layer2 should heal label 邮箱 -> 电子邮箱',
    );
    assert(
      layer2Heals.some((record) => record.newLocator?.name === '登录系统'),
      'layer2 should heal button 登录 -> 登录系统',
    );
    assert(
      layer2Heals.every((record) => record.verification?.actionSucceeded === true),
      'layer2 heals should be verified on the real page',
    );
    console.log(`[m7-smoke] layer-2 aria-tree heal ok: ${layer2Heals.length} healed steps`);

    const { data: afterRun1 } = await request(`/projects/${projectId}/ui/cases/${loginCase.id}`, {
      token,
    });
    assert(afterRun1.healCount === 1, `healCount expected 1, got ${afterRun1.healCount}`);
    assert(afterRun1.consecutiveHealCount === 1, 'consecutiveHealCount expected 1');
    assert(
      afterRun1.uiHealthStatus === 'healthy',
      `health expected healthy, got ${afterRun1.uiHealthStatus}`,
    );

    const renamed2 = await runCases(token, projectId, [loginCase.id], environment.id);
    assert(
      renamed2.run.status === 'succeeded' && renamed2.report.results[0].healed === true,
      'renamed run2 healed',
    );
    const { data: afterRun2 } = await request(`/projects/${projectId}/ui/cases/${loginCase.id}`, {
      token,
    });
    assert(
      afterRun2.consecutiveHealCount === 2,
      `consecutiveHealCount expected 2, got ${afterRun2.consecutiveHealCount}`,
    );
    assert(
      afterRun2.uiHealthStatus === 'flaky',
      `health expected flaky, got ${afterRun2.uiHealthStatus}`,
    );

    const renamed3 = await runCases(token, projectId, [loginCase.id], environment.id);
    assert(
      renamed3.run.status === 'succeeded' && renamed3.report.results[0].healed === true,
      'renamed run3 healed',
    );
    const { data: afterRun3 } = await request(`/projects/${projectId}/ui/cases/${loginCase.id}`, {
      token,
    });
    assert(
      afterRun3.consecutiveHealCount === 3,
      `consecutiveHealCount expected 3, got ${afterRun3.consecutiveHealCount}`,
    );
    assert(
      afterRun3.uiHealthStatus === 'needs_maintenance',
      `health expected needs_maintenance, got ${afterRun3.uiHealthStatus}`,
    );
    console.log('[m7-smoke] consecutive healing -> flaky / needs_maintenance ok');

    // Accept all pending locator proposals for the login case, then verify it passes without healing.
    const { data: loginProposals } = await request(
      `/projects/${projectId}/ui/proposals?caseId=${loginCase.id}&status=pending&kind=locator`,
      { token },
    );
    assert(
      loginProposals.items.length >= 3,
      `expected >=3 pending login proposals, got ${loginProposals.items.length}`,
    );
    for (const proposal of loginProposals.items) {
      await request(`/projects/${projectId}/ui/proposals/${proposal.id}/accept`, {
        method: 'POST',
        token,
        body: {},
      });
    }
    const { data: fixedCase } = await request(`/projects/${projectId}/ui/cases/${loginCase.id}`, {
      token,
    });
    assert(fixedCase.version >= 4, `fixed case version expected >=4, got ${fixedCase.version}`);
    const renamed4 = await runCases(token, projectId, [loginCase.id], environment.id);
    assert(renamed4.run.status === 'succeeded', `fixed run status=${renamed4.run.status}`);
    assert(renamed4.report.results[0].healed === false, 'fixed case should pass without healing');
    const { data: afterFix } = await request(`/projects/${projectId}/ui/cases/${loginCase.id}`, {
      token,
    });
    assert(
      afterFix.consecutiveHealCount === 0,
      'consecutiveHealCount should reset after normal pass',
    );
    assert(afterFix.uiHealthStatus === 'healthy', 'health should reset to healthy');
    console.log('[m7-smoke] locator proposals applied -> case healthy again');

    // ---------- 6. Guardrail: assertion mismatch never silently changes assertions ----------
    await setVariant(sampleApp.url, 'assert_changed');
    const { data: guardCase } = await request(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      token,
      body: {
        name: 'M7 断言护栏',
        path: '/login',
        scenario: 'smoke',
        steps: [
          { action: 'goto', path: '/login' },
          { action: 'fill', target: { strategy: 'label', value: '邮箱' }, value: '{{email}}' },
          { action: 'fill', target: { strategy: 'label', value: '密码' }, value: '{{password}}' },
          { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
          {
            action: 'assertText',
            description: '待办页标题应为待办事项',
            target: { strategy: 'role', role: 'heading', name: '待办事项' },
            expected: '待办事项',
          },
        ],
        variables: { email: 'demo@example.com', password: 'demo-password' },
      },
      expectedStatus: 201,
    });
    const guardRun = await runCases(token, projectId, [guardCase.id], environment.id);
    assert(
      guardRun.run.status === 'failed',
      `guardrail run expected failed, got ${guardRun.run.status}`,
    );
    const guardResult = guardRun.report.results[0];
    assert(guardResult.status === 'failed', 'guardrail result should be failed');
    const blocked = guardResult.healRecords.find((record) => record.status === 'blocked');
    assert(blocked?.kind === 'assertion', 'blocked record should be assertion kind');
    assert(blocked?.guardrail === 'assertion_change_requires_review', 'guardrail id should be set');
    assert(
      guardResult.healRecords.some((record) => record.status === 'healed' && record.layer === 2),
      'locator healing may succeed but assertion change is blocked',
    );
    assert(
      guardResult.reviewSuggestions.some(
        (item) => item.kind === 'assertion' && item.suggestedValue === '待办事项列表',
      ),
      'review suggestion should propose the actual value for human review',
    );
    assert(
      Boolean(guardResult.artifacts?.files?.['failure-step-5.png']),
      'failure screenshot should exist',
    );
    const { data: guardCaseAfter } = await request(
      `/projects/${projectId}/ui/cases/${guardCase.id}`,
      { token },
    );
    assert(
      guardCaseAfter.version === 1,
      'case version must stay unchanged without human confirmation',
    );
    assert(
      guardCaseAfter.steps[4].expected === '待办事项',
      'assertion expected must not be silently changed',
    );
    const { data: guardProposals } = await request(
      `/projects/${projectId}/ui/proposals?caseId=${guardCase.id}&status=pending`,
      { token },
    );
    const assertionProposal = guardProposals.items.find((item) => item.kind === 'assertion');
    assert(Boolean(assertionProposal), 'assertion proposal should be pending human review');
    assert(
      assertionProposal.proposedChange?.expected === '待办事项列表',
      'assertion proposal expected value',
    );
    const acceptedAssertion = await request(
      `/projects/${projectId}/ui/proposals/${assertionProposal.id}/accept`,
      { method: 'POST', token, body: { note: '页面标题确实已调整' } },
    );
    assert(
      acceptedAssertion.data.proposal.status === 'applied',
      'assertion proposal applied after review',
    );
    assert(
      acceptedAssertion.data.case.steps[4].expected === '待办事项列表',
      'assertion expected updated only after human confirmation',
    );
    for (const locatorProposal of guardProposals.items.filter((item) => item.kind === 'locator')) {
      await request(`/projects/${projectId}/ui/proposals/${locatorProposal.id}/accept`, {
        method: 'POST',
        token,
        body: {},
      });
    }
    const guardRun2 = await runCases(token, projectId, [guardCase.id], environment.id);
    assert(guardRun2.run.status === 'succeeded', `guardrail rerun status=${guardRun2.run.status}`);
    assert(guardRun2.report.results[0].healed === false, 'rerun should pass without healing');
    console.log('[m7-smoke] assertion guardrail + human confirmation ok');

    // ---------- 7. Proposal reject + metrics ----------
    await setVariant(sampleApp.url, 'normal');
    const { data: rejectCase } = await request(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      token,
      body: {
        name: 'M7 自愈建议拒绝',
        path: '/login',
        scenario: 'smoke',
        steps: [
          { action: 'goto', path: '/login' },
          {
            action: 'click',
            target: { strategy: 'testid', value: 'missing-login-btn' },
            fallbacks: [{ strategy: 'role', role: 'button', name: '登录' }],
          },
          { action: 'assertUrl', expected: '/todos', match: 'contains' },
        ],
      },
      expectedStatus: 201,
    });
    const rejectRun = await runCases(token, projectId, [rejectCase.id], environment.id);
    assert(
      rejectRun.run.status === 'succeeded' && rejectRun.report.results[0].healed === true,
      'reject case healed',
    );
    const { data: rejectProposals } = await request(
      `/projects/${projectId}/ui/proposals?caseId=${rejectCase.id}&status=pending`,
      { token },
    );
    assert(rejectProposals.items.length === 1, 'expected 1 pending proposal to reject');
    const rejected = await request(
      `/projects/${projectId}/ui/proposals/${rejectProposals.items[0].id}/reject`,
      { method: 'POST', token, body: { note: '改为手工重写定位器' } },
    );
    assert(rejected.data.status === 'rejected', 'proposal should be rejected');

    const { data: metrics } = await request(`/projects/${projectId}/ui/metrics`, { token });
    assert(metrics.healAttempts >= 5, `healAttempts expected >=5, got ${metrics.healAttempts}`);
    assert(metrics.healedEvents >= 5, `healedEvents expected >=5, got ${metrics.healedEvents}`);
    assert(metrics.byLayer.layer2 >= 3, `layer2 count expected >=3, got ${metrics.byLayer.layer2}`);
    assert(
      metrics.healSuccessRate > 0.5,
      `healSuccessRate expected >0.5, got ${metrics.healSuccessRate}`,
    );
    assert(
      metrics.failedAfterHeal >= 1,
      `failedAfterHeal expected >=1, got ${metrics.failedAfterHeal}`,
    );
    assert(metrics.misRepairRate > 0, `misRepairRate expected >0, got ${metrics.misRepairRate}`);
    assert(metrics.rejectedLocatorProposals >= 1, 'rejectedLocatorProposals expected >=1');
    assert(
      metrics.guardrailBlocked >= 1,
      `guardrailBlocked expected >=1, got ${metrics.guardrailBlocked}`,
    );
    assert(
      metrics.autoApplyPolicy === 'manual',
      `autoApplyPolicy expected manual, got ${metrics.autoApplyPolicy}`,
    );
    const { data: healEvents } = await request(
      `/projects/${projectId}/ui/heal-events?status=healed&limit=20`,
      { token },
    );
    assert(healEvents.items.length >= 5, 'heal-events endpoint should list healed events');
    console.log(
      `[m7-smoke] metrics ok: attempts=${metrics.healAttempts} healed=${metrics.healedEvents} successRate=${metrics.healSuccessRate} misRepairRate=${metrics.misRepairRate} blocked=${metrics.guardrailBlocked}`,
    );

    console.log('[m7-smoke] ALL CHECKS PASSED');
  } finally {
    await sampleApp.close();
  }
}

main().catch((error) => {
  console.error('[m7-smoke] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

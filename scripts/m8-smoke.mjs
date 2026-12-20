#!/usr/bin/env node
/**
 * M8 API smoke test: desktop UI automation with self-healing.
 * Covers: Electron runner (Playwright _electron, multi-window, trace/video/screenshot,
 * layer-2 rename/hierarchy healing, proposals, guardrail), Windows native runner through the
 * protocol-compatible Windows Agent simulator (UIA control tree snapshot + masking, layer-2
 * rename/hierarchy healing, multi-window, guardrail), and heal metrics.
 * Requires: built workspace packages (packages/runner-ui-desktop/dist), Electron installed in
 * examples/sample-electron-app for the Electron section (skip with M8_SKIP_ELECTRON=1).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDesktopAgentSimulator } from '../packages/runner-ui-desktop/dist/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.TESTMIND_SERVER_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';
const ELECTRON_APP = resolve(ROOT, 'examples/sample-electron-app/main.cjs');
const ELECTRON_BINARIES = [
  resolve(ROOT, 'examples/sample-electron-app/node_modules/electron/dist/electron.exe'),
  resolve(ROOT, 'examples/sample-electron-app/node_modules/electron/dist/electron'),
];
const RUN_ELECTRON =
  process.env.M8_SKIP_ELECTRON !== '1' &&
  existsSync(ELECTRON_APP) &&
  ELECTRON_BINARIES.some((candidate) => existsSync(candidate));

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

async function fetchText(path, token) {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, text: await response.text() };
}

async function waitRun(token, projectId, runId, timeoutMs = 180000) {
  const started = Date.now();
  for (;;) {
    const { data } = await request(`/projects/${projectId}/runs/${runId}`, { token });
    if (['succeeded', 'failed', 'cancelled'].includes(data.status)) return data;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`desktop UI run ${runId} timed out (status=${data.status})`);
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
  const { data: report } = await request(`/projects/${projectId}/runs/${run.id}/report`, {
    token,
  });
  return { run: finished, report };
}

async function updateEnvironment(token, projectId, environmentId, variables) {
  await request(`/projects/${projectId}/environments/${environmentId}`, {
    method: 'PATCH',
    token,
    body: { variables },
  });
}

async function acceptPendingProposals(token, projectId, caseId) {
  const { data } = await request(
    `/projects/${projectId}/ui/proposals?caseId=${caseId}&status=pending`,
    { token },
  );
  for (const proposal of data.items) {
    await request(`/projects/${projectId}/ui/proposals/${proposal.id}/accept`, {
      method: 'POST',
      token,
      body: { note: 'M8 冒烟自动确认' },
    });
  }
  return data.items;
}

async function main() {
  console.log(`[m8-smoke] target: ${BASE_URL}`);
  const simulator = await startDesktopAgentSimulator({ port: 0, variant: 'normal' });
  console.log(`[m8-smoke] windows agent simulator: ${simulator.url}`);
  console.log(
    `[m8-smoke] electron section: ${RUN_ELECTRON ? 'enabled' : 'skipped (electron not available or M8_SKIP_ELECTRON=1)'}`,
  );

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
      body: { name: `M8 Smoke ${Date.now()}`, description: 'M8 desktop UI smoke' },
      expectedStatus: 201,
    });
    const projectId = project.id;
    const spec = readFileSync(resolve(ROOT, 'examples/sample-openapi/todo-api.yaml'), 'utf8');
    await request(`/projects/${projectId}/system-model/import-openapi`, {
      method: 'POST',
      token,
      body: { sourceType: 'file', filename: 'todo-api.yaml', content: spec },
      expectedStatus: 201,
    });

    const { data: electronEnv } = await request(`/projects/${projectId}/environments`, {
      method: 'POST',
      token,
      body: {
        name: 'electron-local',
        baseUrl: '',
        variables: { APP_PATH: ELECTRON_APP, APP_VARIANT: 'normal' },
      },
      expectedStatus: 201,
    });
    const { data: windowsEnv } = await request(`/projects/${projectId}/environments`, {
      method: 'POST',
      token,
      body: {
        name: 'windows-local',
        baseUrl: '',
        variables: {
          APP_PATH: 'SampleWindowsApp.exe',
          AGENT_URL: simulator.url,
        },
      },
      expectedStatus: 201,
    });

    // ================= Electron =================
    if (RUN_ELECTRON) {
      // ---------- 1. Fixture generation (Electron) ----------
      const { data: electronGenerated } = await request(
        `/projects/${projectId}/ui/cases/generate`,
        { method: 'POST', token, body: { platform: 'electron' }, expectedStatus: 201 },
      );
      assert(
        electronGenerated.source === 'fixture',
        `electron generate expected fixture, got ${electronGenerated.source}`,
      );
      assert(
        electronGenerated.items.length >= 3,
        `expected >=3 electron cases, got ${electronGenerated.items.length}`,
      );
      for (const item of electronGenerated.items) {
        assert(item.type === 'ui_desktop' && item.platform === 'electron', 'electron case type');
        for (const step of item.steps) {
          assert(step.action !== 'goto' && step.action !== 'assertUrl', 'no web-only actions');
          if (step.target) assert(step.target.strategy !== 'css', 'no css locators');
        }
      }
      const electronLoginCase = electronGenerated.items.find((item) => item.scenario === 'login');
      const electronMultiCase = electronGenerated.items.find((item) => item.scenario === 'smoke');
      assert(
        electronMultiCase.steps.some((step) => step.action === 'switchWindow') &&
          electronMultiCase.steps.some((step) => step.action === 'assertWindow'),
        'electron multi-window fixture should include switchWindow/assertWindow',
      );
      console.log(
        `[m8-smoke] electron fixtures: ${electronGenerated.items.map((item) => item.name).join(' / ')}`,
      );

      // ---------- 2. Normal Electron execution + artifacts ----------
      const electronNormal = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronNormal.run.status === 'succeeded',
        `electron login run status=${electronNormal.run.status}`,
      );
      assert(electronNormal.run.type === 'ui', `electron run type=${electronNormal.run.type}`);
      const electronResult = electronNormal.report.results[0];
      assert(electronResult.type === 'ui_desktop', 'electron result type should be ui_desktop');
      assert(electronResult.status === 'passed', `electron result status=${electronResult.status}`);
      assert(electronResult.response?.platform === 'electron', 'electron response platform');
      assert(
        electronResult.response?.windowTitle === 'TestMind 示例应用',
        `electron windowTitle=${electronResult.response?.windowTitle}`,
      );
      assert(electronResult.healed === false, 'normal electron run should not heal');
      const electronFiles = electronResult.artifacts?.files ?? {};
      assert(Boolean(electronFiles['final.png']), 'electron final.png uploaded');
      assert(Boolean(electronFiles['trace.zip']), 'electron trace.zip uploaded');
      assert(Boolean(electronFiles['video.webm']), 'electron video.webm uploaded');
      const electronPng = await fetchBinary(
        `/projects/${projectId}/ui/results/${electronResult.id}/artifacts/final.png`,
        token,
      );
      assert(
        electronPng.status === 200 &&
          electronPng.contentType.includes('image/png') &&
          electronPng.buffer.length > 500,
        'electron final.png artifact',
      );
      const electronTrace = await fetchBinary(
        `/projects/${projectId}/ui/results/${electronResult.id}/artifacts/trace.zip`,
        token,
      );
      assert(
        electronTrace.status === 200 && electronTrace.buffer.length > 500,
        'electron trace.zip artifact',
      );
      console.log(
        `[m8-smoke] electron normal login ok: artifacts=${Object.keys(electronFiles).join(',')}`,
      );

      const electronMulti = await runCases(
        token,
        projectId,
        [electronMultiCase.id],
        electronEnv.id,
      );
      assert(
        electronMulti.run.status === 'succeeded',
        `electron multi-window run status=${electronMulti.run.status}`,
      );
      const electronMultiResult = electronMulti.report.results[0];
      assert(
        electronMultiResult.steps.filter((step) => step.action === 'switchWindow').length === 2,
        'electron multi-window switch steps',
      );
      assert(
        (electronMultiResult.response?.windows ?? []).includes('待办详情'),
        'electron windows should include detail window',
      );
      console.log('[m8-smoke] electron multi-window switching ok');

      // ---------- 3. Electron layer-2 heal (renamed controls) + proposals ----------
      await updateEnvironment(token, projectId, electronEnv.id, {
        APP_PATH: ELECTRON_APP,
        APP_VARIANT: 'renamed',
      });
      const electronRenamed1 = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronRenamed1.run.status === 'succeeded',
        `electron renamed run1 status=${electronRenamed1.run.status}`,
      );
      const electronHealed1 = electronRenamed1.report.results[0];
      assert(electronHealed1.healed === true, 'electron renamed run should heal');
      const electronHeals = electronHealed1.healRecords.filter(
        (record) => record.status === 'healed' && record.layer === 2,
      );
      assert(
        electronHeals.length >= 3,
        `expected >=3 electron layer2 heals, got ${electronHeals.length}`,
      );
      assert(
        electronHeals.some((record) => record.newLocator?.name === '电子邮箱') &&
          electronHeals.some((record) => record.newLocator?.name === '登录密码') &&
          electronHeals.some((record) => record.newLocator?.name === '登录系统'),
        'electron layer2 renamed locators',
      );
      assert(
        electronHeals.every(
          (record) =>
            record.verification?.actionSucceeded === true &&
            Boolean(record.screenshotKey) &&
            Boolean(record.ariaKey) &&
            Boolean(record.domKey),
        ),
        `electron heal evidence + verification: ${JSON.stringify(
          electronHeals.map((record) => ({
            ver: record.verification,
            keys: [record.snapshotKey, record.ariaKey, record.domKey, record.screenshotKey],
          })),
        )}`,
      );
      const electronRenamed2 = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronRenamed2.run.status === 'succeeded' && electronRenamed2.report.results[0].healed,
        'electron renamed run2 healed',
      );
      const { data: electronCaseAfter2 } = await request(
        `/projects/${projectId}/ui/cases/${electronLoginCase.id}`,
        { token },
      );
      assert(
        electronCaseAfter2.consecutiveHealCount === 2 &&
          electronCaseAfter2.uiHealthStatus === 'flaky',
        `electron case should be flaky, got ${electronCaseAfter2.uiHealthStatus}`,
      );
      const electronProposals = await acceptPendingProposals(
        token,
        projectId,
        electronLoginCase.id,
      );
      assert(electronProposals.length >= 3, 'electron locator proposals created');
      const electronFixed = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronFixed.run.status === 'succeeded' &&
          electronFixed.report.results[0].healed === false,
        'electron fixed case should pass without healing',
      );
      console.log('[m8-smoke] electron layer-2 rename heal + proposals ok');

      // ---------- 4. Electron guardrail (assertion change requires review) ----------
      await updateEnvironment(token, projectId, electronEnv.id, {
        APP_PATH: ELECTRON_APP,
        APP_VARIANT: 'assert_changed',
      });
      const electronGuard = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronGuard.run.status === 'failed',
        `electron guard run expected failed, got ${electronGuard.run.status}`,
      );
      const electronGuardResult = electronGuard.report.results[0];
      const electronBlocked = electronGuardResult.healRecords.find(
        (record) => record.status === 'blocked',
      );
      assert(
        electronBlocked?.kind === 'assertion' &&
          electronBlocked?.guardrail === 'assertion_change_requires_review',
        'electron guardrail blocked record',
      );
      assert(
        electronGuardResult.reviewSuggestions.some(
          (item) => item.kind === 'assertion' && item.suggestedValue === '待办事项列表',
        ),
        'electron guardrail suggestion',
      );
      const { data: electronGuardCase } = await request(
        `/projects/${projectId}/ui/cases/${electronLoginCase.id}`,
        { token },
      );
      assert(
        electronGuardCase.steps[3].expected === '待办事项',
        'electron assertion must not change silently',
      );
      await acceptPendingProposals(token, projectId, electronLoginCase.id);
      const electronGuardRerun = await runCases(
        token,
        projectId,
        [electronLoginCase.id],
        electronEnv.id,
      );
      assert(
        electronGuardRerun.run.status === 'succeeded' &&
          electronGuardRerun.report.results[0].healed === false,
        'electron guard rerun after human confirmation',
      );
      console.log('[m8-smoke] electron assertion guardrail + human confirmation ok');
    }

    // ================= Windows native (Agent protocol simulator) =================
    // ---------- 5. Fixture generation (Windows) + normal execution ----------
    const { data: windowsGenerated } = await request(`/projects/${projectId}/ui/cases/generate`, {
      method: 'POST',
      token,
      body: { platform: 'windows' },
      expectedStatus: 201,
    });
    assert(
      windowsGenerated.source === 'fixture',
      `windows generate expected fixture, got ${windowsGenerated.source}`,
    );
    assert(
      windowsGenerated.items.length >= 3,
      `expected >=3 windows cases, got ${windowsGenerated.items.length}`,
    );
    for (const item of windowsGenerated.items) {
      assert(item.type === 'ui_desktop' && item.platform === 'windows', 'windows case type');
      for (const step of item.steps) {
        assert(step.action !== 'goto' && step.action !== 'assertUrl', 'no web-only actions');
        if (step.target) {
          assert(
            ['role', 'name', 'automationId', 'text'].includes(step.target.strategy),
            `windows locator strategy ${step.target.strategy}`,
          );
        }
      }
    }
    const windowsLoginCase = windowsGenerated.items.find((item) => item.scenario === 'login');
    const windowsMultiCase = windowsGenerated.items.find((item) => item.scenario === 'smoke');
    assert(
      windowsMultiCase.steps.some((step) => step.action === 'switchWindow') &&
        windowsMultiCase.steps.some((step) => step.action === 'assertWindow'),
      'windows multi-window fixture should include switchWindow/assertWindow',
    );
    console.log(
      `[m8-smoke] windows fixtures: ${windowsGenerated.items.map((item) => item.name).join(' / ')}`,
    );

    const windowsNormal = await runCases(token, projectId, [windowsLoginCase.id], windowsEnv.id);
    assert(
      windowsNormal.run.status === 'succeeded',
      `windows login run status=${windowsNormal.run.status}`,
    );
    const windowsResult = windowsNormal.report.results[0];
    assert(windowsResult.type === 'ui_desktop', 'windows result type');
    assert(
      windowsResult.status === 'passed' &&
        windowsResult.response?.platform === 'windows' &&
        windowsResult.response?.windowTitle === 'TestMind 示例桌面应用',
      'windows login result',
    );
    assert(windowsResult.healed === false, 'normal windows run should not heal');
    assert(Boolean(windowsResult.artifacts?.files?.['final.png']), 'windows final.png uploaded');
    const windowsPng = await fetchBinary(
      `/projects/${projectId}/ui/results/${windowsResult.id}/artifacts/final.png`,
      token,
    );
    assert(
      windowsPng.status === 200 &&
        windowsPng.contentType.includes('image/png') &&
        windowsPng.buffer.length > 50,
      'windows final.png artifact',
    );
    console.log('[m8-smoke] windows normal login ok');

    const windowsMulti = await runCases(token, projectId, [windowsMultiCase.id], windowsEnv.id);
    assert(
      windowsMulti.run.status === 'succeeded',
      `windows multi-window run status=${windowsMulti.run.status}`,
    );
    const windowsMultiResult = windowsMulti.report.results[0];
    assert(
      windowsMultiResult.steps.filter((step) => step.action === 'switchWindow').length === 2,
      'windows multi-window switch steps',
    );
    assert(
      windowsMultiResult.response?.windowTitle === 'TestMind 示例桌面应用',
      'windows switched back to main window',
    );
    console.log('[m8-smoke] windows multi-window switching ok');

    // ---------- 6. Snapshot masking ----------
    const { data: maskCase } = await request(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      token,
      body: {
        name: 'Windows 快照脱敏',
        platform: 'windows',
        path: 'SampleWindowsApp.exe',
        scenario: 'smoke',
        steps: [
          {
            action: 'fill',
            target: { strategy: 'role', role: 'edit', name: '邮箱' },
            value: 'demo@example.com',
          },
          {
            action: 'fill',
            target: { strategy: 'role', role: 'edit', name: '密码' },
            value: 'demo-password',
          },
          { action: 'click', target: { strategy: 'role', role: 'button', name: '不存在的按钮' } },
        ],
      },
      expectedStatus: 201,
    });
    const maskRun = await runCases(token, projectId, [maskCase.id], windowsEnv.id);
    assert(maskRun.run.status === 'failed', 'masking case should fail');
    const maskResult = maskRun.report.results[0];
    const maskFiles = maskResult.artifacts?.files ?? {};
    const treeFile = Object.keys(maskFiles).find((name) => name.endsWith('.tree.txt'));
    assert(
      Boolean(treeFile),
      `tree snapshot artifact missing: ${Object.keys(maskFiles).join(',')}`,
    );
    const treeText = await fetchText(
      `/projects/${projectId}/ui/results/${maskResult.id}/artifacts/${encodeURIComponent(treeFile)}`,
      token,
    );
    assert(treeText.status === 200, 'tree snapshot fetch status');
    assert(
      treeText.text.includes('automationId="emailInput"') &&
        treeText.text.includes('[password]') &&
        treeText.text.includes('***@***'),
      'tree snapshot should be serialized with masked values',
    );
    assert(
      !treeText.text.includes('demo@example.com') && !treeText.text.includes('demo-password'),
      'tree snapshot must not leak sensitive values',
    );
    console.log('[m8-smoke] windows control tree snapshot serialization + masking ok');

    // ---------- 7. Windows layer-2 heal (renamed + hierarchy_changed) + proposals ----------
    simulator.setVariant('renamed');
    const windowsRenamed1 = await runCases(token, projectId, [windowsLoginCase.id], windowsEnv.id);
    assert(
      windowsRenamed1.run.status === 'succeeded',
      `windows renamed run1 status=${windowsRenamed1.run.status}`,
    );
    const windowsHealed1 = windowsRenamed1.report.results[0];
    assert(windowsHealed1.healed === true, 'windows renamed run should heal');
    const windowsHeals = windowsHealed1.healRecords.filter(
      (record) => record.status === 'healed' && record.layer === 2,
    );
    assert(
      windowsHeals.length >= 3,
      `expected >=3 windows layer2 heals, got ${windowsHeals.length}`,
    );
    assert(
      windowsHeals.some((record) => record.newLocator?.name === '电子邮箱') &&
        windowsHeals.some((record) => record.newLocator?.name === '登录密码') &&
        windowsHeals.some((record) => record.newLocator?.name === '登录系统'),
      'windows layer2 renamed locators',
    );
    assert(
      windowsHeals.every(
        (record) =>
          record.verification?.actionSucceeded === true &&
          Boolean(record.ariaKey) &&
          Boolean(record.domKey) &&
          Boolean(record.screenshotKey),
      ),
      'windows heal evidence + verification',
    );
    const treeKey = windowsHeals[0].ariaKey;
    const healTree = await fetchText(
      `/projects/${projectId}/ui/artifact?key=${encodeURIComponent(treeKey)}`,
      token,
    );
    assert(
      healTree.status === 200 &&
        healTree.text.includes('edit "电子邮箱" automationId="emailInput"') &&
        healTree.text.includes('button "登录系统" automationId="loginButton"') &&
        healTree.text.includes('[password]') &&
        !healTree.text.includes('demo-password'),
      'windows heal tree artifact content',
    );
    const windowsRenamed2 = await runCases(token, projectId, [windowsLoginCase.id], windowsEnv.id);
    assert(
      windowsRenamed2.run.status === 'succeeded' && windowsRenamed2.report.results[0].healed,
      'windows renamed run2 healed',
    );
    const { data: windowsCaseAfter2 } = await request(
      `/projects/${projectId}/ui/cases/${windowsLoginCase.id}`,
      { token },
    );
    assert(
      windowsCaseAfter2.consecutiveHealCount === 2 && windowsCaseAfter2.uiHealthStatus === 'flaky',
      `windows case should be flaky, got ${windowsCaseAfter2.uiHealthStatus}`,
    );
    const windowsProposals = await acceptPendingProposals(token, projectId, windowsLoginCase.id);
    assert(windowsProposals.length >= 3, 'windows locator proposals created');
    const windowsFixed = await runCases(token, projectId, [windowsLoginCase.id], windowsEnv.id);
    assert(
      windowsFixed.run.status === 'succeeded' && windowsFixed.report.results[0].healed === false,
      'windows fixed case should pass without healing',
    );

    simulator.setVariant('hierarchy_changed');
    const { data: hierarchyCase } = await request(`/projects/${projectId}/ui/cases`, {
      method: 'POST',
      token,
      body: {
        name: 'Windows 层级变化自愈',
        platform: 'windows',
        path: 'SampleWindowsApp.exe',
        scenario: 'smoke',
        steps: [
          {
            action: 'fill',
            target: { strategy: 'role', role: 'edit', name: '邮箱' },
            value: 'demo@example.com',
          },
          {
            action: 'fill',
            target: { strategy: 'role', role: 'edit', name: '密码' },
            value: 'demo-password',
          },
          { action: 'click', target: { strategy: 'role', role: 'button', name: '登录' } },
          {
            action: 'assertText',
            target: { strategy: 'role', role: 'text', name: '待办事项' },
            expected: '待办事项',
          },
        ],
      },
      expectedStatus: 201,
    });
    const hierarchyRun = await runCases(token, projectId, [hierarchyCase.id], windowsEnv.id);
    assert(
      hierarchyRun.run.status === 'succeeded',
      `windows hierarchy run status=${hierarchyRun.run.status}`,
    );
    const hierarchyResult = hierarchyRun.report.results[0];
    assert(
      hierarchyResult.healed === true &&
        hierarchyResult.healRecords.filter(
          (record) => record.status === 'healed' && record.layer === 2,
        ).length >= 3,
      'windows hierarchy + rename heal',
    );
    console.log('[m8-smoke] windows layer-2 rename/hierarchy heal + proposals ok');

    // ---------- 8. Windows guardrail ----------
    simulator.setVariant('assert_changed');
    const windowsGuard = await runCases(token, projectId, [windowsLoginCase.id], windowsEnv.id);
    assert(
      windowsGuard.run.status === 'failed',
      `windows guard run expected failed, got ${windowsGuard.run.status}`,
    );
    const windowsGuardResult = windowsGuard.report.results[0];
    const windowsBlocked = windowsGuardResult.healRecords.find(
      (record) => record.status === 'blocked',
    );
    assert(
      windowsBlocked?.kind === 'assertion' &&
        windowsBlocked?.guardrail === 'assertion_change_requires_review',
      'windows guardrail blocked record',
    );
    assert(
      windowsGuardResult.reviewSuggestions.some(
        (item) => item.kind === 'assertion' && item.suggestedValue === '待办事项列表',
      ),
      'windows guardrail suggestion',
    );
    const { data: windowsGuardCase } = await request(
      `/projects/${projectId}/ui/cases/${windowsLoginCase.id}`,
      { token },
    );
    assert(
      windowsGuardCase.steps[3].expected === '待办事项',
      'windows assertion must not change silently',
    );
    await acceptPendingProposals(token, projectId, windowsLoginCase.id);
    const windowsGuardRerun = await runCases(
      token,
      projectId,
      [windowsLoginCase.id],
      windowsEnv.id,
    );
    assert(
      windowsGuardRerun.run.status === 'succeeded' &&
        windowsGuardRerun.report.results[0].healed === false,
      'windows guard rerun after human confirmation',
    );
    console.log('[m8-smoke] windows assertion guardrail + human confirmation ok');

    // ---------- 9. Metrics & audit trail ----------
    const { data: metrics } = await request(`/projects/${projectId}/ui/metrics`, { token });
    assert(
      metrics.desktopCaseCount >= 5,
      `desktopCaseCount expected >=5, got ${metrics.desktopCaseCount}`,
    );
    assert(
      RUN_ELECTRON ? metrics.electronCaseCount >= 3 : metrics.electronCaseCount === 0,
      `electronCaseCount expected, got ${metrics.electronCaseCount}`,
    );
    assert(
      metrics.windowsCaseCount >= 5,
      `windowsCaseCount expected >=5, got ${metrics.windowsCaseCount}`,
    );
    assert(metrics.healAttempts >= 6, `healAttempts expected >=6, got ${metrics.healAttempts}`);
    assert(metrics.byLayer.layer2 >= 6, `layer2 expected >=6, got ${metrics.byLayer.layer2}`);
    assert(
      metrics.guardrailBlocked >= (RUN_ELECTRON ? 2 : 1),
      `guardrailBlocked expected >=${RUN_ELECTRON ? 2 : 1}, got ${metrics.guardrailBlocked}`,
    );
    assert(metrics.misRepairRate > 0, `misRepairRate expected >0, got ${metrics.misRepairRate}`);
    assert(
      metrics.healSuccessRate > 0.5,
      `healSuccessRate expected >0.5, got ${metrics.healSuccessRate}`,
    );
    const { data: healEvents } = await request(
      `/projects/${projectId}/ui/heal-events?status=healed&limit=50`,
      { token },
    );
    assert(
      healEvents.items.some((item) => item.strategyDetail === 'layer2:desktop-tree'),
      'heal events should include desktop-tree layer2 events',
    );
    if (RUN_ELECTRON) {
      assert(
        healEvents.items.some((item) => item.strategyDetail === 'layer2:aria-tree'),
        'heal events should include electron aria-tree layer2 events',
      );
    }
    console.log(
      `[m8-smoke] metrics ok: desktopCases=${metrics.desktopCaseCount} attempts=${metrics.healAttempts} layer2=${metrics.byLayer.layer2} blocked=${metrics.guardrailBlocked} successRate=${metrics.healSuccessRate} misRepairRate=${metrics.misRepairRate}`,
    );

    console.log('[m8-smoke] ALL CHECKS PASSED');
  } finally {
    await simulator.close();
  }
}

main().catch((error) => {
  console.error('[m8-smoke] FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  captureSnapshot,
  describeLocator,
  type RunContext,
  recordAssertionMismatch,
  renderUiTemplate,
  runStep,
  UI_ASSERTION_ACTIONS,
  type UiArtifactFile,
  type UiCaseDefinition,
  type UiCaseResult,
  type UiHealEventRecord,
  type UiReviewSuggestion,
  type UiRunOptions,
  type UiSnapshotInfo,
  type UiStepResult,
} from '@testmind/runner-ui-web';
import { type ElectronApplication, _electron as electron, type Page } from 'playwright';
import { maskSensitiveText } from './snapshot';
import type { DesktopRunOptions } from './types';

const DEFAULT_STEP_TIMEOUT_MS = 10_000;
const DEFAULT_CASE_TIMEOUT_MS = 60_000;

function compareText(actual: string, expected: string, match: 'exact' | 'contains'): boolean {
  const left = actual.trim().replace(/\s+/g, ' ').toLowerCase();
  const right = expected.trim().replace(/\s+/g, ' ').toLowerCase();
  return match === 'contains' ? left.includes(right) : left === right;
}

function resolveElectronExecutable(appPath: string, cwd?: string): string {
  const appDir = /\.(?:c|m)?js$/i.test(appPath) ? dirname(appPath) : appPath;
  const bases = [resolve(cwd ?? process.cwd(), appDir), process.cwd(), appDir];
  for (const base of bases) {
    try {
      const requireFromBase = createRequire(join(base, 'package.json'));
      const resolved = requireFromBase('electron') as unknown;
      if (typeof resolved === 'string' && resolved) return resolved;
    } catch {
      // try next base
    }
  }
  throw new Error(
    '未找到 Electron 可执行文件：请在示例应用目录安装 electron（npm install），或设置 ELECTRON_PATH 环境变量',
  );
}

function buildElectronEnv(
  options: DesktopRunOptions,
  variables: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }
  Object.assign(env, options.env ?? {});
  if (variables.APP_VARIANT) env.TESTMIND_VARIANT = variables.APP_VARIANT;
  if (variables.APP_ENV_JSON) {
    try {
      const parsed = JSON.parse(variables.APP_ENV_JSON) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== undefined && value !== null) env[key] = String(value);
      }
    } catch {
      // ignore malformed APP_ENV_JSON
    }
  }
  return env;
}

function buildElectronArgs(
  appPath: string,
  options: DesktopRunOptions,
  variables: Record<string, string>,
): string[] {
  if (options.appArgs && options.appArgs.length > 0) return [appPath, ...options.appArgs];
  if (variables.APP_ARGS) {
    const args = variables.APP_ARGS.split(/\s+/).filter(Boolean);
    return [appPath, ...args];
  }
  return [appPath];
}

async function findWindowByTitle(
  app: ElectronApplication,
  titleMatch: string,
  timeoutMs: number,
): Promise<{ page: Page; title: string } | { error: string }> {
  const deadline = Date.now() + Math.max(500, timeoutMs);
  let lastTitles: string[] = [];
  for (;;) {
    const windows = app.windows();
    for (const page of windows) {
      const title = await page.title().catch(() => '');
      if (title) lastTitles.push(title);
      if (!titleMatch || titleMatch === '*') {
        return { page, title };
      }
      if (
        title.toLowerCase().includes(titleMatch.toLowerCase()) ||
        title.toLowerCase() === titleMatch.toLowerCase()
      ) {
        return { page, title };
      }
    }
    lastTitles = [...new Set(lastTitles)];
    if (Date.now() >= deadline) {
      return {
        error: `未找到窗口：${titleMatch}（当前窗口：${lastTitles.join('、') || '无'}）`,
      };
    }
    await new Promise((done) => setTimeout(done, 200));
  }
}

async function collectWindowTitles(app: ElectronApplication): Promise<string[]> {
  const titles: string[] = [];
  for (const page of app.windows()) {
    const title = await page.title().catch(() => '');
    if (title) titles.push(title);
  }
  return [...new Set(titles)];
}

function findVideoFile(dir: string): string | undefined {
  try {
    const files = readdirSync(dir).filter((name) => name.endsWith('.webm'));
    if (files.length === 0) return undefined;
    return join(dir, files[0]);
  } catch {
    return undefined;
  }
}

/**
 * Executes a desktop UI case for an Electron app using Playwright's experimental `_electron` API.
 * Reuses the Web runner's semantic locators, snapshots, layered self-healing and guardrails,
 * adding multi-window switching, trace/video recording and app cleanup.
 */
export async function executeElectronCase(
  definition: UiCaseDefinition,
  options: DesktopRunOptions,
): Promise<UiCaseResult> {
  const startedAt = Date.now();
  const stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const caseTimeoutMs = options.caseTimeoutMs ?? DEFAULT_CASE_TIMEOUT_MS;
  mkdirSync(options.artifactsDir, { recursive: true });
  const artifacts: UiArtifactFile[] = [];
  const healRecords: UiHealEventRecord[] = [];
  const reviewSuggestions: UiReviewSuggestion[] = [];
  const steps: UiStepResult[] = [];
  const variables: Record<string, string> = {
    ...(definition.variables ?? {}),
    ...(options.variables ?? {}),
  };
  const rawAppPath = variables.APP_PATH || options.appPath || definition.path || '';
  const appTitle = rawAppPath ? basename(rawAppPath) : '';
  const baseCwd = options.cwd ?? process.cwd();
  const appPath = rawAppPath
    ? isAbsolute(rawAppPath)
      ? rawAppPath
      : resolve(baseCwd, rawAppPath)
    : '';
  const cwd =
    options.cwd ??
    (appPath ? (/\.(?:c|m)?js$/i.test(appPath) ? dirname(appPath) : appPath) : process.cwd());

  let status: UiCaseResult['status'] = 'passed';
  let error: string | undefined;
  let finalUrl = '';
  let windowTitle = '';
  let windows: string[] = [];
  let lastSnapshot: UiSnapshotInfo | undefined;

  if (!appPath) {
    return {
      status: 'error',
      durationMs: 0,
      finalUrl: '',
      pageTitle: '',
      steps: [],
      assertions: [],
      healed: false,
      healRecords: [],
      reviewSuggestions: [],
      error: '未配置 Electron 应用入口：请设置环境变量/用例变量 APP_PATH 或用例 path',
      artifacts: [],
      platform: 'electron',
      windowTitle: '',
      appTitle: '',
      windows: [],
    };
  }
  if (!existsSync(appPath)) {
    return {
      status: 'error',
      durationMs: 0,
      finalUrl: '',
      pageTitle: '',
      steps: [],
      assertions: [],
      healed: false,
      healRecords: [],
      reviewSuggestions: [],
      error: `Electron 应用入口不存在：${appPath}`,
      artifacts: [],
      platform: 'electron',
      windowTitle: '',
      appTitle,
      windows: [],
    };
  }

  let executablePath = options.executablePath || variables.ELECTRON_PATH || '';
  if (!executablePath) {
    try {
      executablePath = resolveElectronExecutable(appPath, options.cwd);
    } catch (caught) {
      return {
        status: 'error',
        durationMs: 0,
        finalUrl: '',
        pageTitle: '',
        steps: [],
        assertions: [],
        healed: false,
        healRecords: [],
        reviewSuggestions: [],
        error: caught instanceof Error ? caught.message : String(caught),
        artifacts: [],
        platform: 'electron',
        windowTitle: '',
        appTitle,
        windows: [],
      };
    }
  }

  const videoDir = join(options.artifactsDir, 'video');
  if (options.recordVideo) mkdirSync(videoDir, { recursive: true });
  let electronApp: ElectronApplication | null = null;
  let firstPage: Page | null = null;
  let tracePath: string | undefined;
  let videoRefs: Array<ReturnType<Page['video']>> = [];

  try {
    electronApp = await electron.launch({
      executablePath,
      args: buildElectronArgs(appPath, options, variables),
      cwd,
      env: buildElectronEnv(options, variables),
      timeout: Math.min(caseTimeoutMs, 60_000),
      ...(options.recordVideo
        ? { recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } } }
        : {}),
    });
    const browserContext = electronApp.context();
    if (options.trace !== false) {
      tracePath = join(options.artifactsDir, 'trace.zip');
      try {
        await browserContext.tracing.start({ screenshots: true, snapshots: true, sources: false });
      } catch {
        tracePath = undefined;
      }
    }
    firstPage = await electronApp.firstWindow({ timeout: Math.min(caseTimeoutMs, 60_000) });
    await firstPage.waitForLoadState('domcontentloaded').catch(() => undefined);
    firstPage.setDefaultTimeout(stepTimeoutMs);

    const runOptions: UiRunOptions = {
      baseUrl: options.baseUrl ?? 'http://127.0.0.1',
      artifactsDir: options.artifactsDir,
      variables,
      stepTimeoutMs,
      caseTimeoutMs,
      recordVideo: options.recordVideo,
      trace: options.trace,
      ...(options.aiHeal
        ? { aiHeal: options.aiHeal, aiHealMinConfidence: options.aiHealMinConfidence ?? 0.5 }
        : {}),
      ...(options.shouldCancel ? { shouldCancel: options.shouldCancel } : {}),
      platform: 'electron',
      maskSnapshotText: (text) => maskSensitiveText(text),
    };
    const ctx: RunContext = {
      page: firstPage,
      options: runOptions,
      artifactsDir: options.artifactsDir,
      variables,
      stepTimeoutMs,
      deadline: startedAt + caseTimeoutMs,
      healRecords,
      reviewSuggestions,
      artifacts,
    };

    for (let index = 0; index < definition.steps.length; index += 1) {
      if (options.shouldCancel && (await options.shouldCancel().catch(() => false))) {
        throw new Error('Cancelled by user');
      }
      const step = definition.steps[index];
      const stepStarted = Date.now();
      if (step.action === 'switchWindow') {
        const titleMatch = renderUiTemplate(step.value ?? step.path ?? '*', variables);
        const timeout = Math.max(
          500,
          Math.min(step.timeoutMs ?? stepTimeoutMs, Math.max(500, ctx.deadline - Date.now())),
        );
        const found = await findWindowByTitle(electronApp, titleMatch, timeout);
        if ('error' in found) {
          const failed: UiStepResult = {
            index,
            action: step.action,
            description: step.description,
            status: 'failed',
            durationMs: Date.now() - stepStarted,
            target: null,
            effectiveLocator: null,
            error: found.error,
          };
          steps.push(failed);
          status = 'failed';
          error = failed.error;
          break;
        }
        ctx.page = found.page;
        ctx.page.setDefaultTimeout(stepTimeoutMs);
        steps.push({
          index,
          action: step.action,
          description: step.description,
          status: 'passed',
          durationMs: Date.now() - stepStarted,
          target: null,
          effectiveLocator: null,
          actual: found.title,
        });
        continue;
      }
      if (step.action === 'assertWindow') {
        const expected = renderUiTemplate(step.expected ?? '', variables);
        const actual = await ctx.page.title().catch(() => '');
        const match = step.match ?? 'contains';
        if (!compareText(actual, expected, match)) {
          recordAssertionMismatch(step, index, ctx, actual, expected, null);
          const failed: UiStepResult = {
            index,
            action: step.action,
            description: step.description,
            status: 'failed',
            durationMs: Date.now() - stepStarted,
            target: null,
            effectiveLocator: null,
            expected,
            actual,
            error: `断言失败（assertWindow）：期望 ${match === 'contains' ? '包含' : '等于'} "${expected}"，实际 "${actual}"`,
          };
          steps.push(failed);
          status = 'failed';
          error = failed.error;
          break;
        }
        steps.push({
          index,
          action: step.action,
          description: step.description,
          status: 'passed',
          durationMs: Date.now() - stepStarted,
          target: null,
          effectiveLocator: null,
          expected,
          actual,
        });
        continue;
      }
      const stepResult = await runStep(step, index, ctx);
      steps.push(stepResult);
      if (stepResult.status === 'failed') {
        status = 'failed';
        error = stepResult.error ?? '步骤执行失败';
        break;
      }
    }

    const activePage = ctx.page;
    finalUrl = activePage.url();
    windowTitle = await activePage.title().catch(() => '');
    windows = await collectWindowTitles(electronApp);
    try {
      const finalShot = join(options.artifactsDir, 'final.png');
      await activePage.screenshot({ path: finalShot, fullPage: false, timeout: 5000 });
      if (existsSync(finalShot)) {
        artifacts.push({ name: 'final.png', path: finalShot, contentType: 'image/png' });
      }
    } catch {
      // best-effort final screenshot
    }
    if (status !== 'passed') {
      lastSnapshot = await captureSnapshot(activePage, ctx, 'failure');
      lastSnapshot = { ...lastSnapshot, windowTitle, platform: 'electron' };
    }
    videoRefs = electronApp.windows().map((page) => page.video());
  } catch (caught) {
    status = 'error';
    error = caught instanceof Error ? caught.message : String(caught);
    if (firstPage) {
      try {
        finalUrl = firstPage.url();
        windowTitle = await firstPage.title().catch(() => '');
        const fallbackCtx: RunContext = {
          page: firstPage,
          options: {
            baseUrl: 'http://127.0.0.1',
            artifactsDir: options.artifactsDir,
            variables,
            platform: 'electron',
            maskSnapshotText: (text) => maskSensitiveText(text),
          },
          artifactsDir: options.artifactsDir,
          variables,
          stepTimeoutMs,
          deadline: startedAt + caseTimeoutMs,
          healRecords,
          reviewSuggestions,
          artifacts,
        };
        lastSnapshot = await captureSnapshot(firstPage, fallbackCtx, 'failure');
        lastSnapshot = { ...lastSnapshot, windowTitle, platform: 'electron' };
      } catch {
        // ignore snapshot failure
      }
    }
  } finally {
    if (electronApp) {
      if (tracePath) {
        try {
          await electronApp.context().tracing.stop({ path: tracePath });
          if (existsSync(tracePath)) {
            artifacts.push({ name: 'trace.zip', path: tracePath, contentType: 'application/zip' });
          }
        } catch {
          // tracing stop is best-effort
        }
      }
      const capturedVideos = videoRefs;
      await electronApp.close().catch(() => undefined);
      if (options.recordVideo) {
        let videoPath: string | undefined;
        for (const video of capturedVideos) {
          if (!video) continue;
          try {
            const candidate = await video.path();
            if (candidate && existsSync(candidate)) {
              videoPath = candidate;
              break;
            }
          } catch {
            // try next video
          }
        }
        if (!videoPath) videoPath = findVideoFile(videoDir);
        if (videoPath && existsSync(videoPath)) {
          try {
            const target = join(options.artifactsDir, 'video.webm');
            if (videoPath !== target) writeFileSync(target, readFileSync(videoPath));
            artifacts.push({ name: 'video.webm', path: target, contentType: 'video/webm' });
          } catch {
            artifacts.push({ name: 'video.webm', path: videoPath, contentType: 'video/webm' });
          }
        }
      }
    }
  }

  const healed = healRecords.some((record) => record.status === 'healed');
  const assertions = steps
    .filter((step) => UI_ASSERTION_ACTIONS.includes(step.action))
    .map((step) => ({
      type: step.action,
      passed: step.status === 'passed',
      expected: step.expected ?? null,
      actual: step.actual ?? null,
      target:
        step.action === 'assertWindow'
          ? '(窗口)'
          : describeLocator(step.effectiveLocator ?? step.target ?? null),
      healed: step.healed === true,
      ...(step.healLayer ? { healLayer: step.healLayer } : {}),
      message: step.error ?? null,
    }));

  return {
    status,
    durationMs: Date.now() - startedAt,
    finalUrl,
    pageTitle: windowTitle,
    steps,
    assertions,
    healed,
    healRecords,
    reviewSuggestions,
    ...(error ? { error } : {}),
    artifacts,
    ...(lastSnapshot ? { snapshot: lastSnapshot } : {}),
    platform: 'electron',
    windowTitle,
    appTitle,
    windows,
  };
}

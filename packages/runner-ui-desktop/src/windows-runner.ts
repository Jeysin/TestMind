import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  DESKTOP_LOCATOR_STRATEGIES,
  describeLocator,
  locatorKey,
  normalizeUiLocator,
  renderUiTemplate,
  UI_ASSERTION_ACTIONS,
  type UiArtifactFile,
  type UiCaseDefinition,
  type UiCaseResult,
  type UiHealAttempt,
  type UiHealEventRecord,
  type UiHealVerification,
  type UiLocator,
  type UiReviewSuggestion,
  type UiSnapshotInfo,
  type UiStep,
  type UiStepResult,
} from '@testmind/runner-ui-web';
import { WindowsAgentClient } from './agent-client';
import {
  buildDesktopLayer1Candidates,
  findDesktopTreeCandidates,
  sanitizeDesktopNodes,
  serializeDesktopTree,
} from './snapshot';
import type { DesktopRunOptions, DesktopWindowInfo } from './types';

const DEFAULT_STEP_TIMEOUT_MS = 10_000;
const DEFAULT_CASE_TIMEOUT_MS = 60_000;
const DEFAULT_AI_MIN_CONFIDENCE = 0.5;

interface WindowsRunContext {
  client: WindowsAgentClient;
  sessionId: string;
  windowTitle: string;
  windows: DesktopWindowInfo[];
  options: DesktopRunOptions;
  artifactsDir: string;
  variables: Record<string, string>;
  stepTimeoutMs: number;
  deadline: number;
  healRecords: UiHealEventRecord[];
  reviewSuggestions: UiReviewSuggestion[];
  artifacts: UiArtifactFile[];
}

function remainingMs(ctx: WindowsRunContext): number {
  return ctx.deadline - Date.now();
}

function stepTimeoutFor(ctx: WindowsRunContext, step: UiStep): number {
  const configured = step.timeoutMs ?? ctx.stepTimeoutMs;
  return Math.max(500, Math.min(configured, Math.max(500, remainingMs(ctx))));
}

function compareText(actual: string, expected: string, match: 'exact' | 'contains'): boolean {
  const left = actual.trim().replace(/\s+/g, ' ').toLowerCase();
  const right = expected.trim().replace(/\s+/g, ' ').toLowerCase();
  return match === 'contains' ? left.includes(right) : left === right;
}

function buildEnv(
  base: Record<string, string> | undefined,
  variables: Record<string, string>,
): Record<string, string> | undefined {
  const env: Record<string, string> = { ...(base ?? {}) };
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
  return Object.keys(env).length > 0 ? env : undefined;
}

function buildArgs(
  options: DesktopRunOptions,
  variables: Record<string, string>,
): string[] | undefined {
  if (options.appArgs && options.appArgs.length > 0) return options.appArgs;
  if (!variables.APP_ARGS) return undefined;
  const args = variables.APP_ARGS.split(/\s+/).filter(Boolean);
  return args.length > 0 ? args : undefined;
}

async function captureWindowsSnapshot(
  ctx: WindowsRunContext,
  name: string,
): Promise<UiSnapshotInfo> {
  const snapshot = await ctx.client.snapshot(ctx.sessionId);
  ctx.windowTitle = snapshot.windowTitle || ctx.windowTitle;
  if (Array.isArray(snapshot.windows)) ctx.windows = snapshot.windows;
  const sanitized = sanitizeDesktopNodes(snapshot.nodes ?? []);
  const treeText = serializeDesktopTree(sanitized);
  const treePath = join(ctx.artifactsDir, `${name}.tree.txt`);
  const jsonPath = join(ctx.artifactsDir, `${name}.tree.json`);
  const screenshotPath = join(ctx.artifactsDir, `${name}.png`);
  writeFileSync(treePath, treeText, 'utf8');
  writeFileSync(jsonPath, JSON.stringify(sanitized, null, 2), 'utf8');
  try {
    const png = await ctx.client.screenshot(ctx.sessionId);
    writeFileSync(screenshotPath, png);
  } catch {
    // screenshot is best-effort
  }
  ctx.artifacts.push(
    { name: `${name}.tree.txt`, path: treePath, contentType: 'text/plain; charset=utf-8' },
    { name: `${name}.tree.json`, path: jsonPath, contentType: 'application/json; charset=utf-8' },
  );
  if (existsSync(screenshotPath)) {
    ctx.artifacts.push({ name: `${name}.png`, path: screenshotPath, contentType: 'image/png' });
  }
  return {
    url: `desktop://windows/${encodeURIComponent(snapshot.windowTitle ?? '')}`,
    title: snapshot.windowTitle ?? '',
    aria: treeText,
    dom: JSON.stringify(sanitized).slice(0, 20_000),
    screenshotPath,
    ariaPath: treePath,
    domPath: jsonPath,
    windowTitle: snapshot.windowTitle,
    platform: 'windows',
  };
}

async function safeCaptureWindowsSnapshot(
  ctx: WindowsRunContext,
  name: string,
): Promise<UiSnapshotInfo> {
  try {
    return await captureWindowsSnapshot(ctx, name);
  } catch {
    return {
      url: 'desktop://windows',
      title: ctx.windowTitle,
      aria: '',
      dom: '[]',
      windowTitle: ctx.windowTitle,
      platform: 'windows',
    };
  }
}

interface AttemptResult {
  ok: boolean;
  error?: string;
  actual?: string;
  verification: UiHealVerification;
}

async function attemptWindowsLocator(
  ctx: WindowsRunContext,
  locator: UiLocator,
  step: UiStep,
  mode: 'action' | 'assert',
): Promise<AttemptResult> {
  const timeout = stepTimeoutFor(ctx, step);
  if (mode === 'assert') {
    try {
      const resolved = await ctx.client.resolve(ctx.sessionId, locator, step.action, timeout);
      const verification: UiHealVerification = {
        unique: resolved.unique,
        visible: resolved.visible,
        actionable: resolved.actionable,
        actionSucceeded: resolved.unique && resolved.visible,
      };
      if (resolved.unique && resolved.visible) {
        return { ok: true, verification };
      }
      return {
        ok: false,
        error: resolved.error ?? `未找到元素：${describeLocator(locator)}`,
        verification,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        verification: {
          unique: false,
          visible: false,
          actionable: false,
          actionSucceeded: false,
        },
      };
    }
  }
  const renderedValue = step.value !== undefined ? renderUiTemplate(step.value, ctx.variables) : '';
  try {
    const response = await ctx.client.action(ctx.sessionId, {
      locator,
      action: step.action,
      ...(renderedValue ? { value: renderedValue } : {}),
      timeoutMs: timeout,
    });
    const verification: UiHealVerification = response.verification ?? {
      unique: false,
      visible: false,
      actionable: false,
      actionSucceeded: response.ok,
    };
    if (response.ok) {
      return { ok: true, verification, ...(response.actual ? { actual: response.actual } : {}) };
    }
    return {
      ok: false,
      error: response.error ?? `动作 ${step.action} 执行失败`,
      verification,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      verification: {
        unique: false,
        visible: false,
        actionable: false,
        actionSucceeded: false,
      },
    };
  }
}

interface ResolutionResult {
  ok: boolean;
  locator?: UiLocator;
  layer?: 0 | 1 | 2 | 3;
  healRecord?: UiHealEventRecord;
  snapshot?: UiSnapshotInfo;
  error?: string;
  verification?: UiHealVerification;
}

async function resolveWindowsWithHealing(
  step: UiStep,
  stepIndex: number,
  ctx: WindowsRunContext,
  mode: 'action' | 'assert',
): Promise<ResolutionResult> {
  const target = step.target;
  if (!target) return { ok: false, error: '步骤缺少 target 定位器' };
  const startedAt = Date.now();
  const attempts: UiHealAttempt[] = [];
  const primaryKey = locatorKey(target);
  const layer1Candidates = buildDesktopLayer1Candidates(step);
  let lastError = '';

  // -------- Layer 1: locator priority + multi-candidate fallback --------
  for (let index = 0; index < layer1Candidates.length; index += 1) {
    const candidate = layer1Candidates[index];
    const attempt = await attemptWindowsLocator(ctx, candidate, step, mode);
    if (attempt.ok) {
      if (locatorKey(candidate) === primaryKey) {
        return { ok: true, locator: candidate, verification: attempt.verification };
      }
      const durationMs = Date.now() - startedAt;
      const confidence = index <= (step.fallbacks?.length ?? 0) ? 0.95 : 0.9;
      const healSnapshot = await safeCaptureWindowsSnapshot(ctx, `heal-step-${stepIndex + 1}`);
      const healRecord: UiHealEventRecord = {
        stepIndex,
        stepAction: step.action,
        layer: 1,
        status: 'healed',
        kind: 'locator',
        oldLocator: target,
        newLocator: candidate,
        confidence,
        reason: '主定位器失效，回退到候选定位器成功',
        strategyDetail: 'layer1:candidate-fallback',
        verification: attempt.verification,
        durationMs,
        snapshotPath: healSnapshot.screenshotPath,
        ariaPath: healSnapshot.ariaPath,
        domPath: healSnapshot.domPath,
        attempts: [...attempts, { layer: 1, status: 'healed', locator: candidate, confidence }],
      };
      ctx.healRecords.push(healRecord);
      return {
        ok: true,
        locator: candidate,
        layer: 1,
        healRecord,
        verification: attempt.verification,
      };
    }
    lastError = attempt.error ?? lastError;
    attempts.push({ layer: 1, status: 'failed', locator: candidate, reason: attempt.error });
  }

  // -------- Capture failure snapshot for layer 2 / layer 3 evidence --------
  const snapshot = await safeCaptureWindowsSnapshot(ctx, `failure-step-${stepIndex + 1}`);

  // -------- Layer 2: UIA control tree structured re-extraction (no LLM) --------
  const layer2 = findDesktopTreeCandidates(step, snapshot.aria);
  for (const candidate of layer2) {
    const attempt = await attemptWindowsLocator(ctx, candidate.locator, step, mode);
    if (attempt.ok) {
      const durationMs = Date.now() - startedAt;
      attempts.push({
        layer: 2,
        status: 'healed',
        locator: candidate.locator,
        confidence: candidate.confidence,
        reason: `相似度 ${candidate.similarity}`,
      });
      const healRecord: UiHealEventRecord = {
        stepIndex,
        stepAction: step.action,
        layer: 2,
        status: 'healed',
        kind: 'locator',
        oldLocator: target,
        newLocator: candidate.locator,
        confidence: candidate.confidence,
        reason: `控件树结构化重提取成功（相似度 ${candidate.similarity}）`,
        strategyDetail: 'layer2:desktop-tree',
        verification: attempt.verification,
        durationMs,
        snapshotPath: snapshot.screenshotPath,
        ariaPath: snapshot.ariaPath,
        domPath: snapshot.domPath,
        attempts: [...attempts],
      };
      ctx.healRecords.push(healRecord);
      return {
        ok: true,
        locator: candidate.locator,
        layer: 2,
        healRecord,
        snapshot,
        verification: attempt.verification,
      };
    }
    attempts.push({
      layer: 2,
      status: 'failed',
      locator: candidate.locator,
      confidence: candidate.confidence,
      reason: attempt.error,
    });
    lastError = attempt.error ?? lastError;
  }

  // -------- Layer 3: AI semantic healing + real UI verification + guardrails --------
  let layer3Record: UiHealEventRecord | undefined;
  if (ctx.options.aiHeal) {
    try {
      const response = await ctx.options.aiHeal({
        step,
        pageUrl: snapshot.url,
        pageTitle: snapshot.title,
        ariaSnapshot: snapshot.aria,
        domSnippet: snapshot.dom,
        previousAttempts: [...attempts],
        action: step.action,
        description: step.description,
        platform: 'windows',
      });
      const providerMeta = {
        ...(response.provider ? { provider: response.provider } : {}),
        ...(response.model ? { model: response.model } : {}),
        ...(response.promptVersion ? { promptVersion: response.promptVersion } : {}),
      };
      const blockedByAssertion = mode === 'assert' && response.requiresAssertionChange === true;
      const blockedByStep = mode === 'action' && response.requiresStepChange === true;
      if (blockedByAssertion || blockedByStep) {
        const kind = blockedByAssertion ? 'assertion' : 'step';
        const reason =
          response.note ||
          (kind === 'assertion'
            ? 'AI 判断断言期望需要调整，已拦截自动修改，需人工确认'
            : 'AI 判断步骤需要调整，已拦截自动修改，需人工确认');
        attempts.push({ layer: 3, status: 'blocked', reason });
        layer3Record = {
          stepIndex,
          stepAction: step.action,
          layer: 3,
          status: 'blocked',
          kind,
          oldLocator: target,
          newLocator: null,
          confidence: 0,
          reason,
          guardrail: 'assertion_or_step_change_requires_review',
          strategyDetail: 'layer3:ai-blocked',
          verification: {
            unique: false,
            visible: false,
            actionable: false,
            actionSucceeded: false,
          },
          durationMs: Date.now() - startedAt,
          snapshotPath: snapshot.screenshotPath,
          ariaPath: snapshot.ariaPath,
          domPath: snapshot.domPath,
          attempts: [...attempts],
          ...providerMeta,
        };
        ctx.healRecords.push(layer3Record);
        ctx.reviewSuggestions.push({
          stepIndex,
          kind,
          reason,
          detail: response.note,
          ...(kind === 'assertion' && step.expected !== undefined
            ? { currentValue: step.expected }
            : {}),
          locator: target,
          confidence: 0,
          ...providerMeta,
        });
        return {
          ok: false,
          layer: 3,
          healRecord: layer3Record,
          snapshot,
          error: `${kind === 'assertion' ? '断言' : '步骤'}变更被护栏拦截：需人工确认（${reason}）`,
        };
      }
      if (response.requiresAssertionChange || response.requiresStepChange) {
        ctx.reviewSuggestions.push({
          stepIndex,
          kind: response.requiresAssertionChange ? 'assertion' : 'step',
          reason: response.note || 'AI 认为需要人工评审断言或步骤变更，已拦截自动修改',
          detail: response.note,
          locator: target,
          confidence: 0,
          ...providerMeta,
        });
      }
      const minConfidence = ctx.options.aiHealMinConfidence ?? DEFAULT_AI_MIN_CONFIDENCE;
      const candidates: Array<{ locator: UiLocator; confidence: number; reason?: string }> = [];
      for (const item of response.candidates ?? []) {
        const locator = normalizeUiLocator(item.locator, {
          allowCss: false,
          allowedStrategies: DESKTOP_LOCATOR_STRATEGIES,
        });
        if (!locator) continue;
        const confidence = Number.isFinite(Number(item.confidence))
          ? Math.max(0, Math.min(1, Number(item.confidence)))
          : 0;
        if (confidence < minConfidence) continue;
        candidates.push({
          locator,
          confidence,
          ...(item.reason ? { reason: item.reason } : {}),
        });
      }
      candidates.sort((a, b) => b.confidence - a.confidence);
      for (const candidate of candidates) {
        const attempt = await attemptWindowsLocator(ctx, candidate.locator, step, mode);
        if (attempt.ok) {
          attempts.push({
            layer: 3,
            status: 'healed',
            locator: candidate.locator,
            confidence: candidate.confidence,
            reason: candidate.reason,
          });
          layer3Record = {
            stepIndex,
            stepAction: step.action,
            layer: 3,
            status: 'healed',
            kind: 'locator',
            oldLocator: target,
            newLocator: candidate.locator,
            confidence: candidate.confidence,
            reason: `AI 语义自愈成功${candidate.reason ? `：${candidate.reason}` : ''}`,
            strategyDetail: 'layer3:ai-semantic',
            verification: attempt.verification,
            durationMs: Date.now() - startedAt,
            snapshotPath: snapshot.screenshotPath,
            ariaPath: snapshot.ariaPath,
            domPath: snapshot.domPath,
            attempts: [...attempts],
            ...providerMeta,
          };
          ctx.healRecords.push(layer3Record);
          return {
            ok: true,
            locator: candidate.locator,
            layer: 3,
            healRecord: layer3Record,
            snapshot,
            verification: attempt.verification,
          };
        }
        attempts.push({
          layer: 3,
          status: 'failed',
          locator: candidate.locator,
          confidence: candidate.confidence,
          reason: attempt.error,
        });
        lastError = attempt.error ?? lastError;
      }
      layer3Record = {
        stepIndex,
        stepAction: step.action,
        layer: 3,
        status: 'failed',
        kind: 'locator',
        oldLocator: target,
        newLocator: null,
        confidence: 0,
        reason:
          candidates.length === 0
            ? response.note || 'AI 未返回可用的语义定位候选'
            : 'AI 候选均未通过真实界面验证',
        strategyDetail: 'layer3:ai-failed',
        verification: {
          unique: false,
          visible: false,
          actionable: false,
          actionSucceeded: false,
        },
        durationMs: Date.now() - startedAt,
        snapshotPath: snapshot.screenshotPath,
        ariaPath: snapshot.ariaPath,
        domPath: snapshot.domPath,
        attempts: [...attempts],
        ...providerMeta,
      };
      ctx.healRecords.push(layer3Record);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      attempts.push({ layer: 3, status: 'failed', reason: `AI 自愈调用失败：${message}` });
      layer3Record = {
        stepIndex,
        stepAction: step.action,
        layer: 3,
        status: 'failed',
        kind: 'locator',
        oldLocator: target,
        newLocator: null,
        confidence: 0,
        reason: `AI 自愈调用失败：${message}`,
        strategyDetail: 'layer3:ai-error',
        verification: {
          unique: false,
          visible: false,
          actionable: false,
          actionSucceeded: false,
        },
        durationMs: Date.now() - startedAt,
        snapshotPath: snapshot.screenshotPath,
        ariaPath: snapshot.ariaPath,
        domPath: snapshot.domPath,
        attempts: [...attempts],
      };
      ctx.healRecords.push(layer3Record);
    }
  }

  const failedRecord: UiHealEventRecord = layer3Record ?? {
    stepIndex,
    stepAction: step.action,
    layer: 2,
    status: 'failed',
    kind: 'locator',
    oldLocator: target,
    newLocator: null,
    confidence: 0,
    reason: lastError || '所有候选与控件树重提取均未找到可操作控件',
    strategyDetail: 'layer2:desktop-tree',
    verification: {
      unique: false,
      visible: false,
      actionable: false,
      actionSucceeded: false,
    },
    durationMs: Date.now() - startedAt,
    snapshotPath: snapshot.screenshotPath,
    ariaPath: snapshot.ariaPath,
    domPath: snapshot.domPath,
    attempts: [...attempts],
  };
  if (!layer3Record) ctx.healRecords.push(failedRecord);
  return {
    ok: false,
    layer: failedRecord.layer,
    healRecord: failedRecord,
    snapshot,
    error: failedRecord.reason || lastError || `未找到元素：${describeLocator(target)}`,
    verification: failedRecord.verification,
  };
}

function recordWindowsAssertionMismatch(
  step: UiStep,
  stepIndex: number,
  ctx: WindowsRunContext,
  actual: string,
  expected: string,
  effectiveLocator: UiLocator | null,
): void {
  const reason = `断言不一致：期望 "${expected}"，实际 "${actual}"。护栏已阻止静默修改断言，需人工确认`;
  const record: UiHealEventRecord = {
    stepIndex,
    stepAction: step.action,
    layer: 0,
    status: 'blocked',
    kind: 'assertion',
    oldLocator: step.target ?? null,
    newLocator: effectiveLocator,
    confidence: 0,
    reason,
    guardrail: 'assertion_change_requires_review',
    strategyDetail: 'guardrail:assertion-mismatch',
    verification: {
      unique: true,
      visible: true,
      actionable: true,
      actionSucceeded: false,
    },
    durationMs: 0,
  };
  ctx.healRecords.push(record);
  ctx.reviewSuggestions.push({
    stepIndex,
    kind: 'assertion',
    reason,
    detail: `步骤 ${stepIndex + 1}（${step.action}）实际值 "${actual}" 与期望 "${expected}" 不一致`,
    currentValue: expected,
    suggestedValue: actual,
    locator: effectiveLocator ?? step.target ?? null,
    confidence: 0,
  });
}

async function runWindowsStep(
  step: UiStep,
  stepIndex: number,
  ctx: WindowsRunContext,
): Promise<UiStepResult> {
  const startedAt = Date.now();
  const base: UiStepResult = {
    index: stepIndex,
    action: step.action,
    description: step.description,
    status: 'passed',
    durationMs: 0,
    target: step.target ?? null,
    effectiveLocator: null,
  };
  try {
    if (remainingMs(ctx) <= 0) throw new Error('桌面 UI 用例执行超时');

    // ---------- switchWindow ----------
    if (step.action === 'switchWindow') {
      const title = renderUiTemplate(step.value ?? step.path ?? '*', ctx.variables);
      try {
        const response = await ctx.client.focusWindow(
          ctx.sessionId,
          title,
          stepTimeoutFor(ctx, step),
        );
        ctx.windowTitle = response.windowTitle;
        if (Array.isArray(response.windows)) ctx.windows = response.windows;
        return {
          ...base,
          status: 'passed',
          durationMs: Date.now() - startedAt,
          actual: response.windowTitle,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ...base,
          status: 'failed',
          durationMs: Date.now() - startedAt,
          error: `切换窗口失败：${message}`,
        };
      }
    }

    // ---------- assertWindow ----------
    if (step.action === 'assertWindow') {
      const expected = renderUiTemplate(step.expected ?? '', ctx.variables);
      let actual = ctx.windowTitle;
      try {
        const current = await ctx.client.currentWindow(ctx.sessionId);
        actual = current.windowTitle;
        ctx.windowTitle = actual;
        if (Array.isArray(current.windows)) ctx.windows = current.windows;
      } catch {
        // fall back to last known window title
      }
      const match = step.match ?? 'contains';
      if (!compareText(actual, expected, match)) {
        recordWindowsAssertionMismatch(step, stepIndex, ctx, actual, expected, null);
        return {
          ...base,
          status: 'failed',
          durationMs: Date.now() - startedAt,
          expected,
          actual,
          error: `断言失败（assertWindow）：期望 ${match === 'contains' ? '包含' : '等于'} "${expected}"，实际 "${actual}"`,
        };
      }
      return { ...base, status: 'passed', durationMs: Date.now() - startedAt, expected, actual };
    }

    // ---------- assertHidden (no healing; absence is expected) ----------
    if (step.action === 'assertHidden') {
      const target = step.target;
      if (!target) throw new Error('assertHidden 缺少 target');
      const response = await ctx.client.assert(ctx.sessionId, {
        locator: target,
        action: 'assertHidden',
        timeoutMs: stepTimeoutFor(ctx, step),
      });
      if (response.ok) {
        return {
          ...base,
          status: 'passed',
          durationMs: Date.now() - startedAt,
          actual: response.actual ?? 'hidden',
        };
      }
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        actual: response.actual ?? 'visible',
        error: `断言失败（assertHidden）：元素仍然可见（${describeLocator(target)}）`,
      };
    }

    // ---------- element actions & assertions ----------
    const isAssertion = UI_ASSERTION_ACTIONS.includes(step.action);
    const mode = isAssertion ? 'assert' : 'action';
    const resolution = await resolveWindowsWithHealing(step, stepIndex, ctx, mode);
    if (!resolution.ok || !resolution.locator) {
      const failed: UiStepResult = {
        ...base,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        effectiveLocator: resolution.healRecord?.newLocator ?? null,
        healed: resolution.healRecord?.status === 'healed',
        ...(resolution.healRecord?.status === 'healed' &&
        (resolution.layer === 1 || resolution.layer === 2 || resolution.layer === 3)
          ? { healLayer: resolution.layer }
          : {}),
        error: resolution.error ?? '定位失败',
        snapshotPath: resolution.snapshot?.screenshotPath,
      };
      return failed;
    }
    const effective = resolution.locator;
    const healed = resolution.healRecord?.status === 'healed';
    const healLayer: 1 | 2 | 3 | undefined =
      resolution.layer === 1 || resolution.layer === 2 || resolution.layer === 3
        ? resolution.layer
        : undefined;

    if (!isAssertion) {
      return {
        ...base,
        status: 'passed',
        durationMs: Date.now() - startedAt,
        effectiveLocator: effective,
        value: step.value !== undefined ? renderUiTemplate(step.value, ctx.variables) : undefined,
        healed,
        ...(healed && healLayer ? { healLayer } : {}),
      };
    }

    const expected =
      step.expected !== undefined ? renderUiTemplate(step.expected, ctx.variables) : '';
    const response = await ctx.client.assert(ctx.sessionId, {
      locator: effective,
      action: step.action,
      ...(expected ? { expected } : {}),
      match: step.match ?? 'exact',
      timeoutMs: stepTimeoutFor(ctx, step),
    });
    const actual = response.actual ?? '';
    if (!response.ok) {
      if (response.stage !== 'resolve' && ['assertText', 'assertValue'].includes(step.action)) {
        recordWindowsAssertionMismatch(step, stepIndex, ctx, actual, expected, effective);
      }
      const error = response.error
        ? `断言失败（${step.action}）：${response.error}`
        : `断言失败（${step.action}）：期望 "${expected}"，实际 "${actual}"`;
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        effectiveLocator: effective,
        expected,
        actual,
        healed,
        ...(healed && healLayer ? { healLayer } : {}),
        error,
        snapshotPath: resolution.snapshot?.screenshotPath,
      };
    }
    return {
      ...base,
      status: 'passed',
      durationMs: Date.now() - startedAt,
      effectiveLocator: effective,
      expected: expected || undefined,
      actual,
      healed,
      ...(healed && healLayer ? { healLayer } : {}),
    };
  } catch (error) {
    return {
      ...base,
      status: 'failed',
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message.split('\n')[0] : String(error),
    };
  }
}

function describeAssertionTarget(step: UiStepResult): string {
  if (step.action === 'assertWindow') return '(窗口)';
  return describeLocator(step.effectiveLocator ?? step.target ?? null);
}

/**
 * Executes a desktop UI case against a Windows native app through the Windows Agent HTTP protocol.
 * Reuses the layered self-healing pipeline (rules -> UIA tree re-extraction -> AI candidates -> real UI
 * verification -> audit trail) and the same guardrails as the Web runner.
 */
export async function executeWindowsCase(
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
  const appPath = variables.APP_PATH || options.appPath || definition.path || '';
  const appTitle = appPath ? basename(appPath) : '';
  let status: UiCaseResult['status'] = 'passed';
  let error: string | undefined;
  let windowTitle = '';
  let windows: DesktopWindowInfo[] = [];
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
      error: '未配置桌面应用路径：请设置环境变量/用例变量 APP_PATH 或用例 path',
      artifacts: [],
      platform: 'windows',
      windowTitle: '',
      appTitle: '',
      windows: [],
    };
  }

  const client = new WindowsAgentClient({
    baseUrl: options.agentUrl ?? variables.AGENT_URL ?? 'http://127.0.0.1:8765',
    ...((options.agentToken ?? variables.AGENT_TOKEN)
      ? { token: options.agentToken ?? variables.AGENT_TOKEN }
      : {}),
    timeoutMs: stepTimeoutMs,
  });

  let sessionId = '';
  try {
    const session = await client.startSession({
      appPath,
      args: buildArgs(options, variables),
      workingDirectory: options.cwd ?? variables.APP_DIR,
      env: buildEnv(options.env, variables),
      timeoutMs: Math.min(caseTimeoutMs, 30_000),
    });
    sessionId = session.sessionId;
    windowTitle = session.windowTitle;
    windows = session.windows ?? [];

    const ctx: WindowsRunContext = {
      client,
      sessionId,
      windowTitle,
      windows,
      options,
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
      const stepResult = await runWindowsStep(step, index, ctx);
      steps.push(stepResult);
      if (stepResult.status === 'failed') {
        status = 'failed';
        error = stepResult.error ?? '步骤执行失败';
        break;
      }
    }
    windowTitle = ctx.windowTitle;
    windows = ctx.windows;

    try {
      const finalShot = join(options.artifactsDir, 'final.png');
      const png = await client.screenshot(sessionId);
      writeFileSync(finalShot, png);
      if (existsSync(finalShot)) {
        artifacts.push({ name: 'final.png', path: finalShot, contentType: 'image/png' });
      }
    } catch {
      // best-effort final screenshot
    }
    if (status !== 'passed') {
      const snapshotCtx: WindowsRunContext = {
        client,
        sessionId,
        windowTitle,
        windows,
        options,
        artifactsDir: options.artifactsDir,
        variables,
        stepTimeoutMs,
        deadline: startedAt + caseTimeoutMs,
        healRecords,
        reviewSuggestions,
        artifacts,
      };
      lastSnapshot = await safeCaptureWindowsSnapshot(snapshotCtx, 'failure');
      windowTitle = snapshotCtx.windowTitle;
    }
  } catch (caught) {
    status = 'error';
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    if (sessionId) await client.stopSession(sessionId);
  }

  const healed = healRecords.some((record) => record.status === 'healed');
  const assertions = steps
    .filter((step) => UI_ASSERTION_ACTIONS.includes(step.action))
    .map((step) => ({
      type: step.action,
      passed: step.status === 'passed',
      expected: step.expected ?? null,
      actual: step.actual ?? null,
      target: describeAssertionTarget(step),
      healed: step.healed === true,
      ...(step.healLayer ? { healLayer: step.healLayer } : {}),
      message: step.error ?? null,
    }));

  return {
    status,
    durationMs: Date.now() - startedAt,
    finalUrl: `desktop://windows/${encodeURIComponent(appPath)}`,
    pageTitle: windowTitle,
    steps,
    assertions,
    healed,
    healRecords,
    reviewSuggestions,
    ...(error ? { error } : {}),
    artifacts,
    ...(lastSnapshot ? { snapshot: lastSnapshot } : {}),
    platform: 'windows',
    windowTitle,
    appTitle,
    windows: windows.map((item) => item.title),
  };
}

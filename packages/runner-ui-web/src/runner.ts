import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from 'playwright';
import {
  buildLayer1Candidates,
  describeLocator,
  findAriaCandidates,
  locatorKey,
  locatorText,
  normalizeUiLocator,
  renderUiTemplate,
} from './locator';
import type {
  UiArtifactFile,
  UiCaseDefinition,
  UiCaseResult,
  UiHealAttempt,
  UiHealEventRecord,
  UiHealVerification,
  UiLocator,
  UiPageContext,
  UiReviewSuggestion,
  UiRunOptions,
  UiSnapshotInfo,
  UiStep,
  UiStepResult,
} from './types';
import { UI_ASSERTION_ACTIONS } from './types';

const MAX_DOM_LENGTH = 30_000;
const DEFAULT_STEP_TIMEOUT_MS = 10_000;
const DEFAULT_CASE_TIMEOUT_MS = 60_000;
const DEFAULT_AI_MIN_CONFIDENCE = 0.5;

export interface RunContext {
  page: Page;
  options: UiRunOptions;
  artifactsDir: string;
  variables: Record<string, string>;
  stepTimeoutMs: number;
  deadline: number;
  healRecords: UiHealEventRecord[];
  reviewSuggestions: UiReviewSuggestion[];
  artifacts: UiArtifactFile[];
}

export function trimDom(html: string, maxLength = MAX_DOM_LENGTH): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, maxLength);
}

function resolveUrl(baseUrl: string, path: string): string {
  if (/^(https?:|data:)/i.test(path)) return path;
  try {
    return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
  } catch {
    return `${baseUrl.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
  }
}

function remainingMs(ctx: RunContext): number {
  return ctx.deadline - Date.now();
}

function stepTimeoutFor(ctx: RunContext, step: UiStep): number {
  const configured = step.timeoutMs ?? ctx.stepTimeoutMs;
  return Math.max(500, Math.min(configured, remainingMs(ctx)));
}

function toBaseLocator(page: Page, locator: UiLocator): Locator {
  const exact = locator.exact !== false;
  switch (locator.strategy) {
    case 'role': {
      const options: Parameters<Page['getByRole']>[1] = {};
      if (locator.name !== undefined) {
        options.name = locator.name;
        options.exact = exact;
      }
      if (locator.level !== undefined) options.level = locator.level;
      return page.getByRole(locator.role as Parameters<Page['getByRole']>[0], options);
    }
    case 'label':
      return page.getByLabel(locatorText(locator), { exact });
    case 'placeholder':
      return page.getByPlaceholder(locatorText(locator), { exact });
    case 'text':
      return page.getByText(locatorText(locator), { exact });
    case 'testid':
      return page.getByTestId(locatorText(locator));
    case 'altText':
      return page.getByAltText(locatorText(locator), { exact });
    case 'title':
      return page.getByTitle(locatorText(locator), { exact });
    case 'css':
      return page.locator(locatorText(locator));
    default:
      throw new Error(`Unsupported locator strategy: ${String(locator.strategy)}`);
  }
}

interface InspectedLocator {
  ok: boolean;
  locator?: Locator;
  unique: boolean;
  visible: boolean;
  actionable: boolean;
  error?: string;
}

async function inspectLocator(
  page: Page,
  locator: UiLocator,
  mode: 'action' | 'assert',
  action: UiStep['action'],
  timeoutMs: number,
): Promise<InspectedLocator> {
  const base = toBaseLocator(page, locator);
  let total = 0;
  try {
    total = await base.count();
  } catch (error) {
    return {
      ok: false,
      unique: false,
      visible: false,
      actionable: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  let target: Locator;
  let unique: boolean;
  if (locator.nth !== undefined) {
    if (total <= locator.nth) {
      return {
        ok: false,
        unique: false,
        visible: false,
        actionable: false,
        error: `未找到元素：${describeLocator(locator)}（匹配 ${total} 个）`,
      };
    }
    target = base.nth(locator.nth);
    unique = true;
  } else {
    unique = total === 1;
    if (total === 0) {
      return {
        ok: false,
        unique: false,
        visible: false,
        actionable: false,
        error: `未找到元素：${describeLocator(locator)}`,
      };
    }
    if (total > 1) {
      return {
        ok: false,
        unique: false,
        visible: false,
        actionable: false,
        error: `定位器不唯一：${describeLocator(locator)}（匹配 ${total} 个）`,
      };
    }
    target = base;
  }
  const visible = await target.isVisible().catch(() => false);
  if (!visible) {
    return {
      ok: false,
      locator: target,
      unique,
      visible: false,
      actionable: false,
      error: `元素不可见：${describeLocator(locator)}`,
    };
  }
  let actionable = true;
  try {
    if (['fill', 'press'].includes(action)) {
      actionable = await target.isEditable({ timeout: Math.min(1000, timeoutMs) });
    } else if (['click', 'check', 'uncheck', 'hover', 'select', 'waitFor'].includes(action)) {
      actionable = await target.isEnabled({ timeout: Math.min(1000, timeoutMs) });
    }
  } catch {
    actionable = false;
  }
  if (mode === 'assert') {
    // Assertions only require a uniquely resolved visible element (assertEnabled checks later).
    return { ok: true, locator: target, unique, visible, actionable: true };
  }
  if (!actionable) {
    return {
      ok: false,
      locator: target,
      unique,
      visible,
      actionable: false,
      error: `元素不可操作：${describeLocator(locator)}`,
    };
  }
  return { ok: true, locator: target, unique, visible, actionable };
}

interface ActionAttempt {
  ok: boolean;
  error?: string;
  verification: UiHealVerification;
}

async function attemptLocator(
  page: Page,
  locator: UiLocator,
  step: UiStep,
  ctx: RunContext,
  mode: 'action' | 'assert',
): Promise<ActionAttempt> {
  const timeout = stepTimeoutFor(ctx, step);
  const inspected = await inspectLocator(page, locator, mode, step.action, timeout);
  if (!inspected.ok || !inspected.locator) {
    return {
      ok: false,
      error: inspected.error,
      verification: {
        unique: inspected.unique,
        visible: inspected.visible,
        actionable: inspected.actionable,
        actionSucceeded: false,
      },
    };
  }
  if (mode === 'assert') {
    return {
      ok: true,
      verification: { unique: true, visible: true, actionable: true, actionSucceeded: true },
    };
  }
  const target = inspected.locator;
  const renderedValue = step.value !== undefined ? renderUiTemplate(step.value, ctx.variables) : '';
  try {
    switch (step.action) {
      case 'click':
        await target.click({ timeout });
        break;
      case 'fill':
        await target.fill(renderedValue, { timeout });
        break;
      case 'select':
        await target.selectOption(renderedValue, { timeout });
        break;
      case 'press':
        await target.press(renderedValue || 'Enter', { timeout });
        break;
      case 'check':
        await target.check({ timeout });
        break;
      case 'uncheck':
        await target.uncheck({ timeout });
        break;
      case 'hover':
        await target.hover({ timeout });
        break;
      case 'waitFor':
        await target.waitFor({ state: 'visible', timeout });
        break;
      default:
        throw new Error(`Unsupported action: ${step.action}`);
    }
  } catch (error) {
    return {
      ok: false,
      error: `动作 ${step.action} 执行失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      verification: { unique: true, visible: true, actionable: true, actionSucceeded: false },
    };
  }
  return {
    ok: true,
    verification: { unique: true, visible: true, actionable: true, actionSucceeded: true },
  };
}

export async function captureSnapshot(
  page: Page,
  ctx: RunContext,
  name: string,
): Promise<UiSnapshotInfo> {
  const mask = ctx.options.maskSnapshotText ?? ((value: string) => value);
  const aria = mask(
    await page
      .locator('body')
      .ariaSnapshot()
      .catch(() => ''),
  );
  const dom = mask(trimDom(await page.content().catch(() => '')));
  const url = page.url();
  const title = await page.title().catch(() => '');
  const ariaPath = join(ctx.artifactsDir, `${name}.aria.txt`);
  const domPath = join(ctx.artifactsDir, `${name}.dom.html`);
  const screenshotPath = join(ctx.artifactsDir, `${name}.png`);
  writeFileSync(ariaPath, aria, 'utf8');
  writeFileSync(domPath, dom, 'utf8');
  try {
    await page.screenshot({ path: screenshotPath, fullPage: false, timeout: 5000 });
  } catch {
    // screenshot is best-effort
  }
  ctx.artifacts.push(
    { name: `${name}.aria.txt`, path: ariaPath, contentType: 'text/plain; charset=utf-8' },
    { name: `${name}.dom.html`, path: domPath, contentType: 'text/html; charset=utf-8' },
  );
  if (existsSync(screenshotPath)) {
    ctx.artifacts.push({ name: `${name}.png`, path: screenshotPath, contentType: 'image/png' });
  }
  return { url, title, aria, dom, screenshotPath, ariaPath, domPath };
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

async function resolveWithHealing(
  step: UiStep,
  stepIndex: number,
  ctx: RunContext,
  mode: 'action' | 'assert',
): Promise<ResolutionResult> {
  const target = step.target;
  if (!target) {
    return { ok: false, error: '步骤缺少 target 定位器' };
  }
  const startedAt = Date.now();
  const attempts: UiHealAttempt[] = [];
  const primaryKey = locatorKey(target);
  const layer1Candidates = buildLayer1Candidates(step);
  let lastError = '';

  // -------- Layer 1: locator priority + multi-candidate fallback --------
  for (let index = 0; index < layer1Candidates.length; index += 1) {
    const candidate = layer1Candidates[index];
    const attempt = await attemptLocator(ctx.page, candidate, step, ctx, mode);
    if (attempt.ok) {
      if (locatorKey(candidate) === primaryKey) {
        return { ok: true, locator: candidate, verification: attempt.verification };
      }
      const durationMs = Date.now() - startedAt;
      const confidence = index <= (step.fallbacks?.length ?? 0) ? 0.95 : 0.9;
      const healSnapshot = await captureSnapshot(ctx.page, ctx, `heal-step-${stepIndex + 1}`);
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
  const snapshot = await captureSnapshot(ctx.page, ctx, `failure-step-${stepIndex + 1}`);

  // -------- Layer 2: accessibility tree structured re-extraction (no LLM) --------
  const layer2 = findAriaCandidates(step, snapshot.aria);
  for (const candidate of layer2) {
    const attempt = await attemptLocator(ctx.page, candidate.locator, step, ctx, mode);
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
        reason: `可访问性树结构化重提取成功（相似度 ${candidate.similarity}）`,
        strategyDetail: 'layer2:aria-tree',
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

  // -------- Layer 3: AI semantic healing + real page verification + guardrails --------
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
        ...(ctx.options.platform ? { platform: ctx.options.platform } : {}),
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
        const locator = normalizeUiLocator(item.locator, { allowCss: false });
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
        const attempt = await attemptLocator(ctx.page, candidate.locator, step, ctx, mode);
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
            : 'AI 候选均未通过页面真实验证',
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

  // -------- All layers failed -> one failed episode record --------
  const failedRecord: UiHealEventRecord = layer3Record ?? {
    stepIndex,
    stepAction: step.action,
    layer: 2,
    status: 'failed',
    kind: 'locator',
    oldLocator: target,
    newLocator: null,
    confidence: 0,
    reason: lastError || '所有候选与可访问性重提取均未找到可操作元素',
    strategyDetail: 'layer2:aria-tree',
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
  if (!layer3Record) {
    ctx.healRecords.push(failedRecord);
  }
  return {
    ok: false,
    layer: failedRecord.layer,
    healRecord: failedRecord,
    snapshot,
    error: failedRecord.reason || lastError || `未找到元素：${describeLocator(target)}`,
    verification: failedRecord.verification,
  };
}

function compareText(actual: string, expected: string, match: 'exact' | 'contains'): boolean {
  const left = actual.trim().replace(/\s+/g, ' ').toLowerCase();
  const right = expected.trim().replace(/\s+/g, ' ').toLowerCase();
  return match === 'contains' ? left.includes(right) : left === right;
}

export function recordAssertionMismatch(
  step: UiStep,
  stepIndex: number,
  ctx: RunContext,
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

export async function runStep(
  step: UiStep,
  stepIndex: number,
  ctx: RunContext,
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
  const { page } = ctx;
  try {
    if (remainingMs(ctx) <= 0) throw new Error('UI 用例执行超时');

    // ---------- goto ----------
    if (step.action === 'goto') {
      const path = step.path ?? '';
      if (!path) throw new Error('goto 步骤缺少 path');
      const url = resolveUrl(ctx.options.baseUrl, renderUiTemplate(path, ctx.variables));
      await page.goto(url, {
        waitUntil: 'load',
        timeout: stepTimeoutFor(ctx, step),
      });
      return {
        ...base,
        status: 'passed',
        durationMs: Date.now() - startedAt,
        actual: page.url(),
      };
    }

    // ---------- assertUrl ----------
    if (step.action === 'assertUrl') {
      const expected = renderUiTemplate(step.expected ?? '', ctx.variables);
      const actual = page.url();
      const match = step.match ?? 'contains';
      const ok = compareText(actual, expected, match);
      if (!ok) {
        recordAssertionMismatch(step, stepIndex, ctx, actual, expected, null);
        return {
          ...base,
          status: 'failed',
          durationMs: Date.now() - startedAt,
          expected,
          actual,
          error: `断言失败（assertUrl）：期望 ${match === 'contains' ? '包含' : '等于'} "${expected}"，实际 "${actual}"`,
        };
      }
      return { ...base, status: 'passed', durationMs: Date.now() - startedAt, expected, actual };
    }

    // ---------- assertHidden ----------
    if (step.action === 'assertHidden') {
      const target = step.target;
      if (!target) throw new Error('assertHidden 缺少 target');
      const baseLocator = toBaseLocator(page, target);
      const count = await baseLocator.count().catch(() => 0);
      const visible =
        count > 0
          ? await baseLocator
              .first()
              .isVisible()
              .catch(() => false)
          : false;
      if (count === 0 || !visible) {
        return {
          ...base,
          status: 'passed',
          durationMs: Date.now() - startedAt,
          actual: count === 0 ? 'not_found' : 'hidden',
        };
      }
      return {
        ...base,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        actual: 'visible',
        error: `断言失败（assertHidden）：元素仍然可见（${describeLocator(target)}）`,
      };
    }

    // ---------- element actions & assertions ----------
    const isAssertion = UI_ASSERTION_ACTIONS.includes(step.action);
    const mode = isAssertion ? 'assert' : 'action';
    const resolution = await resolveWithHealing(step, stepIndex, ctx, mode);
    if (!resolution.ok || !resolution.locator) {
      const failed: UiStepResult = {
        ...base,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        effectiveLocator: resolution.healRecord?.newLocator ?? null,
        healed: resolution.healRecord?.status === 'healed',
        ...(resolution.layer === 1 || resolution.layer === 2 || resolution.layer === 3
          ? resolution.healRecord?.status === 'healed'
            ? { healLayer: resolution.layer }
            : {}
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

    // Evaluate assertion against resolved element
    const target = toBaseLocator(page, effective);
    let actual = '';
    const expected =
      step.expected !== undefined ? renderUiTemplate(step.expected, ctx.variables) : '';
    let ok = true;
    let error = '';

    if (step.action === 'assertVisible') {
      ok = await target.isVisible().catch(() => false);
      actual = ok ? 'visible' : 'hidden';
      if (!ok) error = `断言失败（assertVisible）：元素不可见（${describeLocator(effective)}）`;
    } else if (step.action === 'assertEnabled') {
      ok = await target.isEnabled().catch(() => false);
      actual = ok ? 'enabled' : 'disabled';
      if (!ok) error = `断言失败（assertEnabled）：元素不可用（${describeLocator(effective)}）`;
    } else if (step.action === 'assertText') {
      const inner = await target.innerText().catch(() => '');
      const content = inner || (await target.textContent().catch(() => '')) || '';
      actual = content.trim();
      const match = step.match ?? 'exact';
      ok = compareText(actual, expected, match);
      if (!ok) error = `断言失败（assertText）：期望 "${expected}"，实际 "${actual}"`;
    } else if (step.action === 'assertValue') {
      actual = await target.inputValue().catch(() => '');
      const match = step.match ?? 'exact';
      ok = compareText(actual, expected, match);
      if (!ok) error = `断言失败（assertValue）：期望 "${expected}"，实际 "${actual}"`;
    }

    if (!ok) {
      if (['assertText', 'assertValue'].includes(step.action)) {
        recordAssertionMismatch(step, stepIndex, ctx, actual, expected, effective);
      }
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

async function closeVideoPath(
  context: BrowserContext,
  video: ReturnType<Page['video']>,
): Promise<string | undefined> {
  await context.close().catch(() => undefined);
  if (!video) return undefined;
  try {
    const path = await video.path();
    return path && existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Executes a single UI case in an isolated BrowserContext with layered self-healing.
 */
export async function executeUiCase(
  definition: UiCaseDefinition,
  options: UiRunOptions,
): Promise<UiCaseResult> {
  const startedAt = Date.now();
  const stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const caseTimeoutMs = options.caseTimeoutMs ?? DEFAULT_CASE_TIMEOUT_MS;
  mkdirSync(options.artifactsDir, { recursive: true });
  const artifacts: UiArtifactFile[] = [];
  const healRecords: UiHealEventRecord[] = [];
  const reviewSuggestions: UiReviewSuggestion[] = [];
  const steps: UiStepResult[] = [];

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let video: ReturnType<Page['video']> = null;
  let tracePath: string | undefined;
  let lastSnapshot: UiSnapshotInfo | undefined;
  let status: UiCaseResult['status'] = 'passed';
  let error: string | undefined;
  let finalUrl = '';
  let pageTitle = '';

  try {
    browser = await chromium.launch({ headless: options.headless !== false });
    const videoDir = join(options.artifactsDir, 'video');
    if (options.recordVideo) {
      mkdirSync(videoDir, { recursive: true });
      try {
        context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
        });
      } catch {
        context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      }
    } else {
      context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    }
    page = await context.newPage();
    page.setDefaultTimeout(stepTimeoutMs);
    video = page.video();
    if (options.trace !== false) {
      tracePath = join(options.artifactsDir, 'trace.zip');
      try {
        await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      } catch {
        tracePath = undefined;
      }
    }

    const ctx: RunContext = {
      page,
      options,
      artifactsDir: options.artifactsDir,
      variables: { ...(definition.variables ?? {}), ...(options.variables ?? {}) },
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
      const stepResult = await runStep(step, index, ctx);
      steps.push(stepResult);
      if (stepResult.status === 'failed') {
        status = 'failed';
        error = stepResult.error ?? '步骤执行失败';
        break;
      }
    }

    if (page) {
      finalUrl = page.url();
      pageTitle = await page.title().catch(() => '');
      const finalShot = join(options.artifactsDir, 'final.png');
      try {
        await page.screenshot({ path: finalShot, fullPage: false, timeout: 5000 });
        if (existsSync(finalShot)) {
          artifacts.push({ name: 'final.png', path: finalShot, contentType: 'image/png' });
        }
      } catch {
        // best-effort final screenshot
      }
    }
    if (status !== 'passed' && page) {
      lastSnapshot = await captureSnapshot(
        page,
        {
          page,
          options,
          artifactsDir: options.artifactsDir,
          variables: {},
          stepTimeoutMs,
          deadline: startedAt + caseTimeoutMs,
          healRecords,
          reviewSuggestions,
          artifacts,
        } satisfies RunContext,
        'failure',
      );
    }
  } catch (caught) {
    status = 'error';
    error = caught instanceof Error ? caught.message : String(caught);
    if (page) {
      finalUrl = page.url();
      pageTitle = await page.title().catch(() => '');
      try {
        lastSnapshot = await captureSnapshot(
          page,
          {
            page,
            options,
            artifactsDir: options.artifactsDir,
            variables: {},
            stepTimeoutMs,
            deadline: startedAt + caseTimeoutMs,
            healRecords,
            reviewSuggestions,
            artifacts,
          } satisfies RunContext,
          'failure',
        );
      } catch {
        // ignore snapshot failure
      }
    }
  } finally {
    if (context) {
      if (tracePath) {
        try {
          await context.tracing.stop({ path: tracePath });
          if (existsSync(tracePath)) {
            artifacts.push({ name: 'trace.zip', path: tracePath, contentType: 'application/zip' });
          }
        } catch {
          // tracing stop is best-effort
        }
      }
      const videoPath = await closeVideoPath(context, video);
      if (videoPath) {
        artifacts.push({ name: 'video.webm', path: videoPath, contentType: 'video/webm' });
      }
    }
    if (browser) {
      await browser.close().catch(() => undefined);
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
      target: describeLocator(step.effectiveLocator ?? step.target ?? null),
      healed: step.healed === true,
      ...(step.healLayer ? { healLayer: step.healLayer } : {}),
      message: step.error ?? null,
    }));

  return {
    status,
    durationMs: Date.now() - startedAt,
    finalUrl,
    pageTitle,
    steps,
    assertions,
    healed,
    healRecords,
    reviewSuggestions,
    ...(error ? { error } : {}),
    artifacts,
    ...(lastSnapshot ? { snapshot: lastSnapshot } : {}),
  };
}

/** Captures the accessibility tree + trimmed DOM of a page (used as AI generation context). */
export async function capturePageSnapshot(
  url: string,
  options: { timeoutMs?: number; headless?: boolean } = {},
): Promise<UiPageContext> {
  const browser = await chromium.launch({ headless: options.headless !== false });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: options.timeoutMs ?? 15000 });
    const ariaSnapshot = await page
      .locator('body')
      .ariaSnapshot()
      .catch(() => '');
    const domSnippet = trimDom(await page.content().catch(() => ''), 20_000);
    const title = await page.title().catch(() => '');
    const finalUrl = page.url();
    await context.close().catch(() => undefined);
    return { url: finalUrl, title, ariaSnapshot, domSnippet };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

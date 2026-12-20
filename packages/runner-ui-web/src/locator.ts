import {
  ALL_LOCATOR_STRATEGIES,
  DESKTOP_LOCATOR_STRATEGIES,
  SEMANTIC_LOCATOR_STRATEGIES,
  UI_ASSERTION_ACTIONS,
  UI_DESKTOP_ONLY_ACTIONS,
  UI_STEP_ACTIONS,
  type UiCaseDefinition,
  type UiLocator,
  type UiLocatorStrategy,
  type UiPlatform,
  type UiStep,
  type UiStepAction,
  type UiValidationResult,
} from './types';

export const DEFAULT_LAYER2_THRESHOLD = 0.45;

const STRATEGY_PRIORITY: Record<UiLocatorStrategy, number> = {
  automationId: 1,
  role: 2,
  name: 3,
  label: 4,
  placeholder: 5,
  testid: 6,
  text: 7,
  altText: 8,
  title: 9,
  css: 10,
};

export const UI_PLATFORMS: UiPlatform[] = ['web', 'electron', 'windows'];

export function isDesktopPlatform(
  platform: UiPlatform | string,
): platform is 'electron' | 'windows' {
  return platform === 'electron' || platform === 'windows';
}

export function allowedLocatorStrategies(platform: UiPlatform): UiLocatorStrategy[] {
  if (platform === 'windows') return [...DESKTOP_LOCATOR_STRATEGIES];
  return [...SEMANTIC_LOCATOR_STRATEGIES, 'css'];
}

export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function bigrams(value: string): string[] {
  const normalized = normalizeText(value);
  if (normalized.length <= 1) return normalized ? [normalized] : [];
  const result: string[] = [];
  for (let index = 0; index < normalized.length - 1; index += 1) {
    result.push(normalized.slice(index, index + 2));
  }
  return result;
}

/** Sørensen–Dice similarity over character bigrams (works for Chinese and English labels). */
export function diceSimilarity(a: string, b: string): number {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftGrams = bigrams(left);
  const rightGrams = bigrams(right);
  if (leftGrams.length === 0 || rightGrams.length === 0) {
    return left.includes(right) || right.includes(left) ? 0.5 : 0;
  }
  const counts = new Map<string, number>();
  for (const gram of leftGrams) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let overlap = 0;
  for (const gram of rightGrams) {
    const remaining = counts.get(gram) ?? 0;
    if (remaining > 0) {
      overlap += 1;
      counts.set(gram, remaining - 1);
    }
  }
  return (2 * overlap) / (leftGrams.length + rightGrams.length);
}

export function isSemanticLocator(locator: UiLocator): boolean {
  return (
    SEMANTIC_LOCATOR_STRATEGIES.includes(locator.strategy) ||
    DESKTOP_LOCATOR_STRATEGIES.includes(locator.strategy)
  );
}

export function locatorText(locator: UiLocator): string {
  if (locator.strategy === 'role') return locator.name ?? locator.value ?? '';
  return locator.value ?? locator.name ?? '';
}

export function locatorKey(locator: UiLocator): string {
  return JSON.stringify({
    strategy: locator.strategy,
    role: locator.role ?? null,
    name: locator.name ?? null,
    value: locator.value ?? null,
    exact: locator.exact !== false,
    level: locator.level ?? null,
    nth: locator.nth ?? null,
  });
}

export function describeLocator(locator: UiLocator | null | undefined): string {
  if (!locator) return '(无)';
  const exactSuffix = locator.exact === false ? ', exact=false' : '';
  const levelSuffix = locator.level !== undefined ? `, level=${locator.level}` : '';
  const nthSuffix = locator.nth !== undefined ? `, nth=${locator.nth}` : '';
  switch (locator.strategy) {
    case 'role':
      return `role=${locator.role ?? '?'}[name="${locator.name ?? ''}"${exactSuffix}${levelSuffix}${nthSuffix}]`;
    case 'testid':
      return `testid="${locatorText(locator)}"${nthSuffix}`;
    case 'css':
      return `css="${locatorText(locator)}"${nthSuffix}`;
    case 'automationId':
      return `automationId="${locatorText(locator)}"${nthSuffix}`;
    case 'name':
      return `name="${locatorText(locator)}"${exactSuffix}${nthSuffix}`;
    default:
      return `${locator.strategy}="${locatorText(locator)}"${exactSuffix}${nthSuffix}`;
  }
}

export function locatorPriority(locator: UiLocator): number {
  return STRATEGY_PRIORITY[locator.strategy] ?? 99;
}

/**
 * Auto-derives alternative semantic locators from a single locator for layer-1 fallback.
 * e.g. role=button[name="登录"] -> text="登录"; label="邮箱" -> placeholder="邮箱".
 */
export function deriveFallbackLocators(target: UiLocator): UiLocator[] {
  const text = locatorText(target).trim();
  const exact = target.exact !== false;
  if (!text) return [];
  const result: UiLocator[] = [];
  if (target.strategy === 'role') {
    const role = (target.role ?? '').toLowerCase();
    if (role === 'button') {
      result.push({ strategy: 'role', role: 'link', name: text, exact });
    } else if (role === 'link') {
      result.push({ strategy: 'role', role: 'button', name: text, exact });
    } else if (role === 'textbox' || role === 'searchbox') {
      result.push({ strategy: 'label', value: text, exact });
    } else if (role === 'heading') {
      result.push({ strategy: 'text', value: text, exact });
    }
  } else if (target.strategy === 'label') {
    result.push({ strategy: 'placeholder', value: text, exact });
    result.push({ strategy: 'role', role: 'textbox', name: text, exact });
  } else if (target.strategy === 'placeholder') {
    result.push({ strategy: 'label', value: text, exact });
  } else if (target.strategy === 'text') {
    result.push({ strategy: 'role', role: 'button', name: text, exact });
    result.push({ strategy: 'role', role: 'link', name: text, exact });
    result.push({ strategy: 'role', role: 'heading', name: text, exact });
  } else if (target.strategy === 'altText') {
    result.push({ strategy: 'role', role: 'img', name: text, exact });
  }
  return result;
}

/** Layer 1: primary locator -> explicit fallbacks -> auto-derived semantic alternates. */
export function buildLayer1Candidates(step: UiStep): UiLocator[] {
  const target = step.target;
  if (!target) return [];
  const candidates: UiLocator[] = [];
  const seen = new Set<string>();
  const push = (locator: UiLocator) => {
    const key = locatorKey(locator);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(locator);
  };
  push(target);
  for (const fallback of step.fallbacks ?? []) push(fallback);
  for (const derived of deriveFallbackLocators(target)) push(derived);
  return candidates;
}

export interface AriaNode {
  role: string;
  name: string;
  level?: number;
  disabled?: boolean;
  checked?: boolean;
  line: string;
}

function unescapeQuoted(value: string): string {
  return value.replace(/\\(["\\])/g, '$1');
}

/**
 * Parses Playwright `ariaSnapshot()` text output into flat nodes.
 * Example lines: `- heading "待办事项" [level=1]`, `- button "登录"`, `- text: 学习 TestMind`.
 */
export function parseAriaSnapshot(snapshot: string): AriaNode[] {
  const nodes: AriaNode[] = [];
  for (const rawLine of snapshot.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('-')) continue;
    const content = trimmed.replace(/^-\s?/, '').trim();
    if (!content) continue;
    const colonMatch = /^([a-zA-Z][\w-]*):\s*(.*)$/.exec(content);
    if (colonMatch && !content.includes('"')) {
      const role = colonMatch[1].toLowerCase();
      const name = colonMatch[2].trim().replace(/^"(.*)"$/, '$1');
      if (role === 'text' && name) {
        nodes.push({ role: 'text', name, line: content });
      }
      continue;
    }
    const nodeMatch = /^([a-zA-Z][\w-]*)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s*\[([^\]]*)\])?/.exec(
      content,
    );
    if (!nodeMatch) continue;
    const role = nodeMatch[1].toLowerCase();
    const name = nodeMatch[2] !== undefined ? unescapeQuoted(nodeMatch[2]) : '';
    const attrs = nodeMatch[3] ?? '';
    const levelMatch = /level=(\d+)/.exec(attrs);
    nodes.push({
      role,
      name,
      ...(levelMatch ? { level: Number(levelMatch[1]) } : {}),
      disabled: /\[disabled\]|disabled=true/.test(attrs),
      checked: /checked/.test(attrs) ? true : undefined,
      line: content,
    });
  }
  return nodes;
}

const CLICKABLE_ROLES = [
  'button',
  'link',
  'checkbox',
  'radio',
  'menuitem',
  'tab',
  'option',
  'switch',
];
const INPUT_ROLES = ['textbox', 'searchbox', 'combobox', 'spinbutton'];
const VALUE_ROLES = [...INPUT_ROLES, 'checkbox', 'radio', 'switch'];

export function compatibleRolesForAction(action: UiStepAction, preferredRole?: string): string[] {
  let roles: string[] = [];
  if (['click', 'hover', 'check', 'uncheck', 'waitFor'].includes(action)) {
    roles = CLICKABLE_ROLES;
  } else if (['fill', 'press', 'select'].includes(action)) {
    roles = INPUT_ROLES;
  } else if (action === 'assertValue') {
    roles = VALUE_ROLES;
  }
  if (preferredRole && !roles.includes(preferredRole)) {
    roles = roles.length > 0 ? [...roles, preferredRole] : [preferredRole];
  }
  return roles;
}

export interface Layer2Candidate {
  locator: UiLocator;
  confidence: number;
  similarity: number;
  node: AriaNode;
}

/**
 * Layer 2: accessibility-tree structured re-extraction without any LLM.
 * Matches the step intent (target accessible name / text) against aria nodes with fuzzy similarity.
 */
export function findAriaCandidates(
  step: UiStep,
  snapshot: string,
  options: { limit?: number; threshold?: number } = {},
): Layer2Candidate[] {
  const target = step.target;
  if (!target) return [];
  const intentName = locatorText(target).trim();
  if (!intentName) return [];
  const threshold = options.threshold ?? DEFAULT_LAYER2_THRESHOLD;
  const limit = options.limit ?? 3;
  const preferredRole = target.strategy === 'role' ? target.role?.toLowerCase() : undefined;
  const allowedRoles = compatibleRolesForAction(step.action, preferredRole);
  const nodes = parseAriaSnapshot(snapshot);
  const candidates: Layer2Candidate[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (!node.name || node.role === 'text' || node.role === 'document' || node.role === 'generic') {
      continue;
    }
    if (node.disabled) continue;
    if (allowedRoles.length > 0 && !allowedRoles.includes(node.role)) continue;
    const baseSimilarity = diceSimilarity(intentName, node.name);
    if (baseSimilarity < threshold) continue;
    const roleBonus = preferredRole && node.role === preferredRole ? 0.08 : 0;
    const score = Math.min(1, baseSimilarity + roleBonus);
    const locator: UiLocator = {
      strategy: 'role',
      role: node.role,
      name: node.name,
      exact: true,
      ...(node.role === 'heading' && node.level !== undefined ? { level: node.level } : {}),
    };
    const key = locatorKey(locator);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      locator,
      confidence: Number(Math.min(0.9, 0.55 + score * 0.35).toFixed(2)),
      similarity: Number(score.toFixed(3)),
      node,
    });
  }
  candidates.sort((a, b) => b.similarity - a.similarity || b.confidence - a.confidence);
  return candidates.slice(0, limit);
}

export function isValidLocatorStrategy(value: unknown): value is UiLocatorStrategy {
  return typeof value === 'string' && ALL_LOCATOR_STRATEGIES.includes(value as UiLocatorStrategy);
}

/** Sanitizes untrusted (e.g. AI) locator candidates; drops CSS unless explicitly allowed. */
export function normalizeUiLocator(
  raw: unknown,
  options: { allowCss?: boolean; allowedStrategies?: UiLocatorStrategy[] } = {},
): UiLocator | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const strategy = record.strategy;
  if (!isValidLocatorStrategy(strategy)) return null;
  if (strategy === 'css' && !options.allowCss) return null;
  if (options.allowedStrategies && !options.allowedStrategies.includes(strategy)) return null;
  const locator: UiLocator = { strategy };
  if (typeof record.role === 'string' && record.role.trim()) {
    locator.role = record.role.trim().toLowerCase();
  }
  if (typeof record.name === 'string' && record.name.trim()) locator.name = record.name.trim();
  if (typeof record.value === 'string' && record.value.trim()) locator.value = record.value.trim();
  if (typeof record.exact === 'boolean') locator.exact = record.exact;
  if (typeof record.level === 'number' && Number.isFinite(record.level)) {
    locator.level = Math.trunc(record.level);
  }
  if (typeof record.nth === 'number' && Number.isFinite(record.nth) && record.nth >= 0) {
    locator.nth = Math.trunc(record.nth);
  }
  if (locator.strategy === 'role') {
    if (!locator.role) return null;
  } else if (!locator.value && !locator.name) {
    return null;
  }
  return locator;
}

export function validateUiLocator(locator: UiLocator): string[] {
  const errors: string[] = [];
  if (!isValidLocatorStrategy(locator.strategy)) {
    errors.push(`不支持的定位策略: ${String(locator.strategy)}`);
    return errors;
  }
  if (locator.strategy === 'role' && !locator.role) {
    errors.push('role 定位器缺少 role');
  }
  if (locator.strategy !== 'role' && !locatorText(locator)) {
    errors.push(`${locator.strategy} 定位器缺少取值`);
  }
  return errors;
}

export function validateUiCaseDefinition(definition: UiCaseDefinition): UiValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!definition.name?.trim()) errors.push('用例名称不能为空');
  if (!UI_PLATFORMS.includes(definition.platform)) {
    errors.push('平台必须为 web、electron 或 windows');
  }
  const platform: UiPlatform = UI_PLATFORMS.includes(definition.platform)
    ? definition.platform
    : 'web';
  const isDesktop = isDesktopPlatform(platform);
  const allowed = allowedLocatorStrategies(platform);
  if (!Array.isArray(definition.steps) || definition.steps.length === 0) {
    errors.push('UI 用例至少需要一个步骤');
  }
  const steps = Array.isArray(definition.steps) ? definition.steps : [];
  steps.forEach((step, index) => {
    const prefix = `步骤 ${index + 1}`;
    if (!UI_STEP_ACTIONS.includes(step.action)) {
      errors.push(`${prefix} 的动作不受支持: ${String(step.action)}`);
      return;
    }
    if (!isDesktop && UI_DESKTOP_ONLY_ACTIONS.includes(step.action)) {
      errors.push(`${prefix} ${step.action} 仅支持桌面端用例`);
      return;
    }
    if (step.action === 'goto') {
      if (isDesktop) {
        errors.push(`${prefix} 桌面端用例不支持 goto`);
        return;
      }
      if (!step.path && !definition.path) errors.push(`${prefix} goto 缺少 path`);
      return;
    }
    if (step.action === 'assertUrl') {
      if (isDesktop) {
        errors.push(`${prefix} 桌面端用例不支持 assertUrl，请使用 assertWindow`);
        return;
      }
      if (!step.expected) errors.push(`${prefix} assertUrl 缺少 expected`);
      return;
    }
    if (step.action === 'switchWindow') {
      if (!step.value && !step.path) {
        errors.push(`${prefix} switchWindow 缺少窗口标题（value）`);
      }
      return;
    }
    if (step.action === 'assertWindow') {
      if (!step.expected) errors.push(`${prefix} assertWindow 缺少 expected`);
      return;
    }
    if (!step.target) {
      errors.push(`${prefix} 缺少 target 定位器`);
      return;
    }
    const validateForPlatform = (locator: UiLocator, label: string) => {
      errors.push(...validateUiLocator(locator).map((error) => `${label}: ${error}`));
      if (!allowed.includes(locator.strategy)) {
        errors.push(`${label}: 平台 ${platform} 不支持定位策略 ${locator.strategy}`);
      }
      if (!isSemanticLocator(locator) && locator.strategy === 'css') {
        warnings.push(`${label} 使用了非语义定位器（css），建议改为语义定位器`);
      }
    };
    validateForPlatform(step.target, prefix);
    for (const fallback of step.fallbacks ?? []) {
      validateForPlatform(fallback, `${prefix} fallback`);
    }
    if (step.action === 'fill' && step.value === undefined) {
      errors.push(`${prefix} fill 缺少 value`);
    }
    if (step.action === 'select' && step.value === undefined) {
      errors.push(`${prefix} select 缺少 value`);
    }
    if (['assertText', 'assertValue'].includes(step.action) && step.expected === undefined) {
      errors.push(`${prefix} ${step.action} 缺少 expected`);
    }
    if (
      UI_ASSERTION_ACTIONS.includes(step.action) &&
      step.match &&
      !['exact', 'contains'].includes(step.match)
    ) {
      errors.push(`${prefix} match 仅支持 exact 或 contains`);
    }
  });
  return { valid: errors.length === 0, errors, warnings };
}

export function renderUiTemplate(value: string, variables: Record<string, string>): string {
  return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key: string) => {
    if (Object.hasOwn(variables, key)) return String(variables[key]);
    return match;
  });
}

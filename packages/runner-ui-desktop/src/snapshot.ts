import {
  DEFAULT_LAYER2_THRESHOLD,
  diceSimilarity,
  locatorKey,
  locatorText,
  normalizeText,
  type UiLocator,
  type UiStep,
  type UiStepAction,
} from '@testmind/runner-ui-web';
import type { DesktopTreeNode, DesktopTreeSnapshotNode, Layer2DesktopCandidate } from './types';

export const MAX_DESKTOP_SNAPSHOT_LENGTH = 30_000;
const MAX_DESKTOP_NODES = 1500;
const MAX_DESKTOP_DEPTH = 10;

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)/i;
const SECRET_VALUE_PATTERN =
  /((?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*)([^\s,;]+)/gi;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._-]+/gi;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Masks secrets (password/token/apiKey patterns, bearer tokens, emails) in desktop UI tree snapshots.
 * Applied before persisting evidence or sending snapshots to AI providers.
 */
export function maskSensitiveText(
  value: string | null | undefined,
  options: { maskEmails?: boolean } = {},
): string {
  if (!value) return '';
  let result = value.replace(SECRET_VALUE_PATTERN, '$1***').replace(BEARER_PATTERN, '$1***');
  if (options.maskEmails !== false) result = result.replace(EMAIL_PATTERN, '***@***');
  return result;
}

export function normalizeControlType(value: string | undefined | null): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return 'custom';
  const withoutPrefix = raw.includes('.') ? (raw.split('.').pop() ?? raw) : raw;
  return withoutPrefix.replace(/^controltype_/, '');
}

function escapeQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();
}

function unescapeQuoted(value: string): string {
  return value.replace(/\\(["\\])/g, '$1');
}

function isSensitiveControl(node: DesktopTreeNode): boolean {
  if (node.isPassword) return true;
  return (
    SENSITIVE_KEY_PATTERN.test(node.name ?? '') ||
    SENSITIVE_KEY_PATTERN.test(node.automationId ?? '')
  );
}

/**
 * Serializes a desktop control tree into an aria-like indented text snapshot:
 * `- button "登录" automationId="loginButton" [focused]`.
 */
export function serializeDesktopTree(
  nodes: DesktopTreeNode[],
  options: { maxLength?: number; maxNodes?: number; maskEmails?: boolean } = {},
): string {
  const maxLength = options.maxLength ?? MAX_DESKTOP_SNAPSHOT_LENGTH;
  const maxNodes = options.maxNodes ?? MAX_DESKTOP_NODES;
  const lines: string[] = [];
  let count = 0;
  let truncated = false;

  const walk = (items: DesktopTreeNode[], depth: number) => {
    if (depth > MAX_DESKTOP_DEPTH) return;
    for (const node of items) {
      if (count >= maxNodes) {
        truncated = true;
        return;
      }
      count += 1;
      const role = normalizeControlType(node.controlType);
      const sensitive = isSensitiveControl(node);
      const name = node.name
        ? maskSensitiveText(node.name, { maskEmails: options.maskEmails })
        : '';
      const automationId = node.automationId
        ? maskSensitiveText(node.automationId, { maskEmails: false })
        : '';
      const flags: string[] = [];
      if (node.enabled === false) flags.push('disabled');
      if (node.visible === false) flags.push('offscreen');
      if (node.focused) flags.push('focused');
      if (node.checked) flags.push('checked');
      if (node.selected) flags.push('selected');
      if (sensitive) flags.push('password');

      let value: string | undefined;
      if (node.value) {
        if (sensitive) {
          value = '***';
        } else {
          value = maskSensitiveText(node.value, { maskEmails: options.maskEmails });
        }
      }

      let line = `${'  '.repeat(depth)}- ${role}`;
      if (name) line += ` "${escapeQuoted(name)}"`;
      if (automationId) line += ` automationId="${escapeQuoted(automationId)}"`;
      if (value) line += ` value="${escapeQuoted(value)}"`;
      if (flags.length > 0) line += ` [${flags.join(',')}]`;
      lines.push(line);
      if (node.children && node.children.length > 0) walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  if (truncated) lines.push('... (truncated)');
  const text = lines.join('\n');
  if (text.length > maxLength) {
    return `${text.slice(0, maxLength)}\n... (truncated)`;
  }
  return text;
}

/** Returns a sanitized copy of the control tree with sensitive names/values masked. */
export function sanitizeDesktopNodes(
  nodes: DesktopTreeNode[],
  options: { maskEmails?: boolean; maxNodes?: number; maxDepth?: number } = {},
): DesktopTreeNode[] {
  const maxNodes = options.maxNodes ?? MAX_DESKTOP_NODES;
  const maxDepth = options.maxDepth ?? MAX_DESKTOP_DEPTH;
  let count = 0;

  const walk = (items: DesktopTreeNode[], depth: number): DesktopTreeNode[] => {
    if (depth > maxDepth) return [];
    const result: DesktopTreeNode[] = [];
    for (const node of items) {
      if (count >= maxNodes) break;
      count += 1;
      const sensitive = isSensitiveControl(node);
      const sanitized: DesktopTreeNode = {
        controlType: normalizeControlType(node.controlType),
      };
      if (node.name) {
        sanitized.name = maskSensitiveText(node.name, { maskEmails: options.maskEmails }).slice(
          0,
          200,
        );
      }
      if (node.automationId) {
        sanitized.automationId = maskSensitiveText(node.automationId, {
          maskEmails: false,
        }).slice(0, 200);
      }
      if (node.value && !sensitive) {
        sanitized.value = maskSensitiveText(node.value, {
          maskEmails: options.maskEmails,
        }).slice(0, 200);
      }
      if (sensitive) sanitized.isPassword = true;
      if (node.enabled !== undefined) sanitized.enabled = node.enabled;
      if (node.visible !== undefined) sanitized.visible = node.visible;
      if (node.focused !== undefined) sanitized.focused = node.focused;
      if (node.checked !== undefined) sanitized.checked = node.checked;
      if (node.selected !== undefined) sanitized.selected = node.selected;
      if (node.bounds) sanitized.bounds = node.bounds;
      if (node.children && node.children.length > 0) {
        const children = walk(node.children, depth + 1);
        if (children.length > 0) sanitized.children = children;
      }
      result.push(sanitized);
    }
    return result;
  };
  return walk(nodes, 0);
}

const TREE_LINE_PATTERN =
  /^(\s*)-\s+([a-zA-Z][\w-]*)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+automationId="((?:[^"\\]|\\.)*)")?(?:\s+value="((?:[^"\\]|\\.)*)")?(?:\s+\[([^\]]*)\])?\s*$/;

/** Parses serialized desktop tree text back into flat nodes with depth (hierarchy preserved). */
export function parseDesktopTreeSnapshot(snapshot: string): DesktopTreeSnapshotNode[] {
  const nodes: DesktopTreeSnapshotNode[] = [];
  for (const rawLine of snapshot.split(/\r?\n/)) {
    if (!rawLine.trim().startsWith('-')) continue;
    const match = TREE_LINE_PATTERN.exec(rawLine);
    if (!match) continue;
    const indent = match[1] ?? '';
    const role = normalizeControlType(match[2]);
    const name = match[3] !== undefined ? unescapeQuoted(match[3]) : '';
    const automationId = match[4] !== undefined ? unescapeQuoted(match[4]) : undefined;
    const value = match[5] !== undefined ? unescapeQuoted(match[5]) : undefined;
    const attrs = match[6] ?? '';
    nodes.push({
      depth: Math.floor(indent.length / 2),
      role,
      name,
      ...(automationId ? { automationId } : {}),
      ...(value !== undefined ? { value } : {}),
      disabled: /(?:^|,)disabled(?:,|$)/.test(attrs),
      offscreen: /(?:^|,)offscreen(?:,|$)/.test(attrs),
      focused: /(?:^|,)focused(?:,|$)/.test(attrs),
      password: /(?:^|,)password(?:,|$)/.test(attrs),
      checked: /(?:^|,)checked(?:,|$)/.test(attrs) ? true : undefined,
      selected: /(?:^|,)selected(?:,|$)/.test(attrs) ? true : undefined,
      line: rawLine.trim(),
    });
  }
  return nodes;
}

const CLICK_ROLES = [
  'button',
  'hyperlink',
  'menuitem',
  'tabitem',
  'listitem',
  'checkbox',
  'radiobutton',
  'splitbutton',
  'treeitem',
  'list',
  'combobox',
];
const INPUT_ROLES = ['edit', 'combobox', 'document', 'spinner', 'text'];
const VALUE_ROLES = ['edit', 'combobox', 'checkbox', 'radiobutton', 'spinner', 'slider'];
const TEXT_ROLES = [
  'text',
  'edit',
  'button',
  'listitem',
  'tabitem',
  'window',
  'document',
  'custom',
];

export function compatibleDesktopRolesForAction(
  action: UiStepAction,
  preferredRole?: string,
): string[] {
  let roles: string[] = [];
  if (['click', 'hover', 'check', 'uncheck', 'waitFor', 'select'].includes(action)) {
    roles = CLICK_ROLES;
  } else if (['fill', 'press'].includes(action)) {
    roles = INPUT_ROLES;
  } else if (action === 'assertValue') {
    roles = VALUE_ROLES;
  } else if (action === 'assertText') {
    roles = TEXT_ROLES;
  }
  if (preferredRole) {
    const normalized = normalizeControlType(preferredRole);
    if (!roles.includes(normalized)) {
      roles = roles.length > 0 ? [...roles, normalized] : [normalized];
    }
  }
  return roles;
}

/**
 * Layer 2 for Windows native apps: structured re-extraction from the serialized UIA control tree.
 * Matches the step intent against control names / automation ids with fuzzy similarity.
 */
export function findDesktopTreeCandidates(
  step: UiStep,
  snapshot: string,
  options: { limit?: number; threshold?: number } = {},
): Layer2DesktopCandidate[] {
  const target = step.target;
  if (!target) return [];
  const intent = locatorText(target).trim();
  if (!intent) return [];
  const threshold = options.threshold ?? DEFAULT_LAYER2_THRESHOLD;
  const limit = options.limit ?? 3;
  const preferredRole =
    target.strategy === 'role' && target.role ? normalizeControlType(target.role) : undefined;
  const allowedRoles = compatibleDesktopRolesForAction(step.action, preferredRole);
  const nodes = parseDesktopTreeSnapshot(snapshot);
  const intentNormalized = normalizeText(intent);
  const candidates: Layer2DesktopCandidate[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    if (node.disabled || node.offscreen) continue;
    if (node.role === 'window' || node.role === 'pane' || node.role === 'group') continue;
    if (!node.name && !node.automationId) continue;
    if (allowedRoles.length > 0 && !allowedRoles.includes(node.role)) continue;
    const nameSim = node.name ? diceSimilarity(intent, node.name) : 0;
    const autoSim = node.automationId ? diceSimilarity(intent, node.automationId) : 0;
    let containSim = 0;
    if (node.name) {
      const nodeName = normalizeText(node.name);
      if (
        nodeName &&
        (nodeName.includes(intentNormalized) || intentNormalized.includes(nodeName))
      ) {
        containSim = 0.6;
      }
    }
    const baseSimilarity = Math.max(nameSim, autoSim, containSim);
    if (baseSimilarity < threshold) continue;
    const roleBonus = preferredRole && node.role === preferredRole ? 0.08 : 0;
    const score = Math.min(1, baseSimilarity + roleBonus);
    const confidence = Number(Math.min(0.9, 0.55 + score * 0.35).toFixed(2));

    const locators: UiLocator[] = [];
    if (node.name) {
      locators.push({
        strategy: 'role',
        role: node.role,
        name: node.name,
        exact: true,
      });
    }
    if (node.automationId && (autoSim >= threshold || !node.name)) {
      locators.push({ strategy: 'automationId', value: node.automationId });
    }
    if (node.name && locators.length === 0) {
      locators.push({ strategy: 'name', value: node.name, exact: true });
    }

    for (const locator of locators) {
      const key = locatorKey(locator);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        locator,
        confidence,
        similarity: Number(score.toFixed(3)),
        node,
      });
      if (candidates.length >= limit * 2) break;
    }
  }
  candidates.sort((a, b) => b.similarity - a.similarity || b.confidence - a.confidence);
  return candidates.slice(0, limit);
}

/**
 * Builds layer-1 candidates for desktop locators: primary locator -> explicit fallbacks.
 * Unlike Web, we do not derive a bare `name` fallback from `role + name`: desktop trees contain
 * non-interactive labels with the same text (e.g. a "登录" title and a "登录" button), so dropping
 * the control type could match the wrong element. Fuzzy tree re-extraction (layer 2) handles renames.
 */
export function buildDesktopLayer1Candidates(step: UiStep): UiLocator[] {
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
  return candidates;
}

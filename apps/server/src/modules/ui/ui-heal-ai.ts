import { buildUiHealMessages, PROMPT_VERSIONS } from '@testmind/ai';
import {
  normalizeUiLocator,
  type UiHealAiResponse,
  type UiHealCandidate,
} from '@testmind/runner-ui-web';

export interface UiHealMeta {
  provider: string;
  model: string;
  promptVersion?: string;
}

/** Normalizes AI heal responses and enforces the semantic-locator guardrail (no css/xpath). */
export function normalizeUiHealResponse(raw: unknown, meta: UiHealMeta): UiHealAiResponse {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const candidates: UiHealCandidate[] = [];
  if (Array.isArray(record.candidates)) {
    for (const item of record.candidates) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const locator = normalizeUiLocator(entry.locator, { allowCss: false });
      if (!locator) continue;
      const confidenceRaw = Number(entry.confidence);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.max(0, Math.min(1, confidenceRaw))
        : 0;
      candidates.push({
        locator,
        confidence,
        ...(typeof entry.reason === 'string' && entry.reason.trim()
          ? { reason: entry.reason.trim().slice(0, 300) }
          : {}),
      });
    }
  }
  candidates.sort((a, b) => b.confidence - a.confidence);
  return {
    candidates: candidates.slice(0, 5),
    requiresAssertionChange: record.requiresAssertionChange === true,
    requiresStepChange: record.requiresStepChange === true,
    note: typeof record.note === 'string' ? record.note.trim().slice(0, 1000) : '',
    provider: meta.provider,
    model: meta.model,
    promptVersion: meta.promptVersion ?? PROMPT_VERSIONS.uiHeal,
  };
}

export function buildUiHealMessagesInput(request: {
  step: unknown;
  action: string;
  description?: string;
  pageUrl: string;
  pageTitle: string;
  ariaSnapshot: string;
  domSnippet: string;
  previousAttempts: unknown[];
}) {
  return buildUiHealMessages({
    step: (request.step ?? {}) as Record<string, unknown>,
    action: request.action,
    ...(request.description ? { description: request.description } : {}),
    pageUrl: request.pageUrl,
    pageTitle: request.pageTitle,
    ariaSnapshot: request.ariaSnapshot,
    domSnippet: request.domSnippet,
    previousAttempts: request.previousAttempts as Array<Record<string, unknown>>,
  });
}

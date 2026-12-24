import type { OutputLocale, TestPlanDraft } from '@testmind/ai';
import { defaultPlanPassCriteria } from '@testmind/shared';
import type { PlanPassCriteria } from '../runs/plan-criteria';

const CRITERIA_KEYWORD =
  /(通过率|覆盖率|通过标准|验收标准|准入标准|达标线|高风险[^，。；;]{0,20}失败|pass\s*rate|pass\s*criteria|coverage\s*(?:rate|ratio|threshold)|high[- ]risk[^,.;]{0,30}fail)/i;

const CRITERIA_THRESHOLD =
  /(\d+(?:\.\d+)?\s*%|不低于|不少于|至少|达到|≥|>=|<=|不超过|最多|阈值|要求|at\s+least|minimum|maximum|no\s+more\s+than|threshold)/i;

function isCriteriaSentence(sentence: string): boolean {
  return CRITERIA_KEYWORD.test(sentence) && CRITERIA_THRESHOLD.test(sentence);
}

const HISTORY_SENTENCE_PATTERNS: RegExp[] = [
  /在(?:原有|现有|当前|之前)[^。；;.!?\n]{0,40}基础上/,
  /原有[^。；;.!?\n]{0,30}基础上/,
  /原(?:有|来)?(?:测试)?计划(?:中|的|范围|基础上)?/,
  /本次(?:修改|修订|调整|更新|补充|新增|移除|删除|保留|迭代)/,
  /(?:修改|修订|调整|变更)意见/,
  /(?:根据|依据)(?:(?:你的?|您的?|用户的?|本次|上述|前述)[^。；;.!?\n]{0,8}|修改|修订|变更)(?:意见|反馈|要求|调整|修改|指示)?/,
  /上一版|此前版本|之前版本|历史版本|历史信息/,
  /保留原有|沿用原有|继承原有/,
  /暂未纳入(?:本次)?(?:测试)?范围|未包含其端点定义/,
  /当前确认[^。；;.!?\n]{0,40}未包含/,
  /已按(?:当前|最新)?(?:模型快照|修改意见|修订意见|要求|反馈)/,
  /\bprevious(?:ly)?\b/i,
  /\bformerly\b|\boriginally\b/i,
  /\bthis\s+(?:revision|revision request|update request|change request|update)\b/i,
  /\baccording to\s+(?:the\s+)?(?:user|feedback|request|instructions?)\b/i,
  /\b(?:based on|compared (?:to|with))\s+(?:the\s+)?(?:previous|original|old|existing)\s+(?:plan|version)\b/i,
  /\brevision\s+(?:request|note|feedback|history)\b/i,
  /\bchange history\b|\bchangelog\b/i,
];

function isHistorySentence(sentence: string): boolean {
  return HISTORY_SENTENCE_PATTERNS.some((pattern) => pattern.test(sentence));
}

function splitSentences(text: string): string[] {
  return text.match(/[^。.!?！？\n]+[。.!?！？\n]?/g) ?? [text];
}

function joinSentences(parts: string[]): string {
  return parts
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。；;,.!?！？])/g, '$1')
    .trim();
}

/** 移除文本中重复描述测试通过标准/覆盖指标的句子，避免与 passCriteria 字段不一致。 */
export function stripCriteriaSentences(text: string): string {
  if (!text.trim()) return text;
  const kept = splitSentences(text).filter((part) => !isCriteriaSentence(part));
  return joinSentences(kept);
}

/** 移除描述修改过程、对比旧版本或引用用户反馈的历史叙述，仅保留最终状态信息。 */
export function stripHistorySentences(text: string): string {
  if (!text.trim()) return text;
  const kept = splitSentences(text).filter((part) => !isHistorySentence(part));
  return joinSentences(kept)
    .replace(/^(?:同时|此外|另外|并且|而且|并|且)[，,、\s]*/u, '')
    .replace(/^(?:Also|Additionally|Moreover|In addition)[,:\s]+/i, '')
    .trim();
}

function fallbackSummary(
  plan: { scope?: { endpoints?: unknown[] }; riskLevel?: string },
  locale: OutputLocale,
): string {
  const count = plan.scope?.endpoints?.length ?? 0;
  const risk = plan.riskLevel === 'high' ? '高' : plan.riskLevel === 'low' ? '低' : '中';
  if (locale === 'en-US') {
    const riskEn = plan.riskLevel === 'high' ? 'high' : plan.riskLevel === 'low' ? 'low' : 'medium';
    return `This plan covers ${count} endpoints, focusing on ${riskEn}-risk endpoints and core business flows.`;
  }
  return `本计划覆盖 ${count} 个接口，聚焦${risk}风险接口与核心业务链路。`;
}

function defaultApproach(locale: OutputLocale): string {
  return locale === 'en-US'
    ? 'Risk-first: cover high-risk endpoints and core business flows, then add exception, boundary, auth and idempotency scenarios'
    : '风险优先：先覆盖高风险接口与核心业务链路，再补充异常、边界、鉴权与幂等场景';
}

export function sanitizePlanFinalText<
  T extends {
    summary?: string;
    riskLevel?: string;
    scope?: { endpoints?: unknown[] };
    strategy: { approach: string; notes?: string[] };
  },
>(plan: T, locale: OutputLocale = 'zh-CN'): T {
  const cleaned = stripPlanCriteriaText(plan);
  const rawSummary = cleaned.summary;
  let summary = rawSummary !== undefined ? stripHistorySentences(rawSummary) : rawSummary;
  if (rawSummary?.trim() && !summary?.trim()) {
    summary = fallbackSummary(cleaned, locale);
  }
  const rawApproach = cleaned.strategy.approach;
  const strippedApproach = stripHistorySentences(rawApproach);
  const approach =
    rawApproach.trim() && !strippedApproach.trim() ? defaultApproach(locale) : strippedApproach;
  const notes = (cleaned.strategy.notes ?? [])
    .map((note) => stripHistorySentences(note))
    .map((note) => note.trim())
    .filter(Boolean);
  return {
    ...cleaned,
    summary,
    strategy: {
      ...cleaned.strategy,
      approach,
      notes,
    },
  };
}

export function stripPlanCriteriaText<
  T extends {
    summary?: string;
    strategy: { approach: string; notes?: string[] };
  },
>(plan: T): T {
  const notes = (plan.strategy.notes ?? [])
    .map((note) => stripCriteriaSentences(note))
    .filter((note) => note.trim().length > 0);
  return {
    ...plan,
    summary: plan.summary !== undefined ? stripCriteriaSentences(plan.summary) : plan.summary,
    strategy: {
      ...plan.strategy,
      approach: stripCriteriaSentences(plan.strategy.approach),
      notes,
    },
  };
}

/**
 * Normalizes an AI-returned test plan draft. Pass criteria are determined by system policy
 * (default strict criteria for new plans, or preserved criteria for revisions); any values
 * returned by the model are ignored.
 */
export function normalizePlanDraft(
  raw: unknown,
  fallbackName: string,
  locale: OutputLocale = 'zh-CN',
  passCriteria: PlanPassCriteria = defaultPlanPassCriteria(),
): TestPlanDraft {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const scope = (record.scope ?? {}) as Record<string, unknown>;
  const strategy = (record.strategy ?? {}) as Record<string, unknown>;
  return sanitizePlanFinalText(
    {
      name: typeof record.name === 'string' && record.name ? record.name : fallbackName,
      scope: {
        endpoints: Array.isArray(scope.endpoints) ? scope.endpoints.map(String) : [],
        excluded: Array.isArray(scope.excluded) ? scope.excluded.map(String) : [],
      },
      riskLevel:
        record.riskLevel === 'high' || record.riskLevel === 'medium' || record.riskLevel === 'low'
          ? record.riskLevel
          : 'medium',
      strategy: {
        approach:
          typeof strategy.approach === 'string'
            ? strategy.approach
            : locale === 'en-US'
              ? 'Risk-first'
              : '风险优先',
        scenarios: Array.isArray(strategy.scenarios) ? strategy.scenarios.map(String) : [],
        notes: Array.isArray(strategy.notes) ? strategy.notes.map(String) : [],
      },
      passCriteria: { ...passCriteria },
      summary: typeof record.summary === 'string' ? record.summary : '',
    },
    locale,
  );
}

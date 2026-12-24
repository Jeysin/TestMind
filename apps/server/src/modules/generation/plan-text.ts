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

/** 移除文本中重复描述测试通过标准/覆盖指标的句子，避免与 passCriteria 字段不一致。 */
export function stripCriteriaSentences(text: string): string {
  if (!text.trim()) return text;
  const parts = text.match(/[^。.!?！？\n]+[。.!?！？\n]?/g) ?? [text];
  const kept = parts.filter((part) => !isCriteriaSentence(part));
  return kept
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。；;,.!?！？])/g, '$1')
    .trim();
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
  return stripPlanCriteriaText({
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
  });
}

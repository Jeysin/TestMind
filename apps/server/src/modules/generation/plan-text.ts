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

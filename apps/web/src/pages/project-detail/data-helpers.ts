import type { PreflightSuggestion } from '@/services/api';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

export function suggestionText(suggestion: PreflightSuggestion, t: Translate): string {
  switch (suggestion.action) {
    case 'bind_env':
      return t('绑定环境变量 {name}', { name: suggestion.key ?? '' });
    case 'bind_dataset':
      return t('绑定数据集字段 {name}', { name: suggestion.key ?? '' });
    case 'bind_resource':
      return t('绑定数据资源 {name}', { name: suggestion.resourceName ?? suggestion.key ?? '' });
    case 'attach_fixture':
      return t('绑定数据夹具 {name}', { name: suggestion.fixtureName ?? '' });
    case 'generate_fixture':
      return t('AI 生成前置造数步骤');
    case 'select_dataset':
      return t('选择数据集 {name}', { name: suggestion.datasetName ?? '' });
    case 'edit_case':
      return suggestion.label || t('在用例测试数据面板配置数据来源');
    default:
      return suggestion.label;
  }
}

export function parseJsonText<T>(text: string | undefined, fallback: T, errorMessage: string): T {
  if (!text?.trim()) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(errorMessage);
  }
}

export const JSON_TEXT_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.6,
};

export const FIXTURE_CONFIG_EXAMPLE = {
  setupSteps: [
    {
      kind: 'http',
      name: '创建测试数据',
      method: 'POST',
      path: '/api/members',
      request: {
        headers: { 'Content-Type': 'application/json' },
        body: { name: 'fixture_{{__run_suffix}}' },
      },
      assertions: [{ type: 'status', expected: 201 }],
      extractions: [{ name: 'memberId', path: '$.id' }],
    },
    {
      kind: 'db_seed',
      seedScriptId: '<已批准的数据准备脚本 ID>',
      name: '初始化基础数据',
    },
  ],
  teardownSteps: [
    {
      name: '清理测试数据',
      method: 'DELETE',
      path: '/api/members/{{memberId}}',
      assertions: [{ type: 'status', expected: 204 }],
    },
  ],
};

export function environmentPolicyLabel(
  policy: { provisioningMode?: string } | null | undefined,
): 'read_only' | 'allow' {
  return policy?.provisioningMode === 'read_only' ? 'read_only' : 'allow';
}

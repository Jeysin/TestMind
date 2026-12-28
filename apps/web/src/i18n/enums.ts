/**
 * Unified dictionary for product-controlled enum fields.
 *
 * Labels and descriptions are Chinese source keys translated through the UI locale,
 * independent of the project content language. Unknown/legacy values are always
 * preserved and rendered as raw values (or as custom options when editing).
 */

export interface EnumEntry {
  label: string;
  description?: string;
  color?: string;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

export const ENUM_DICTIONARIES = {
  scenario: {
    positive: {
      label: '正向',
      description: '正常有效的请求，验证成功路径与响应结构',
      color: 'green',
    },
    negative: {
      label: '负向',
      description: '缺少必填参数或非法输入，验证错误处理',
      color: 'orange',
    },
    boundary: {
      label: '边界',
      description: '枚举极值、最小/最大值与边界长度',
      color: 'blue',
    },
    auth: {
      label: '鉴权',
      description: '未携带鉴权信息或凭证无效，验证鉴权拦截',
      color: 'purple',
    },
    exception: {
      label: '异常',
      description: '字段类型错误或异常输入，验证异常处理',
      color: 'red',
    },
    idempotency: {
      label: '幂等',
      description: '写操作携带幂等键重复提交，验证结果一致',
      color: 'cyan',
    },
    not_found: {
      label: '资源不存在',
      description: '访问不存在的资源或路径参数，验证 404 处理',
      color: 'default',
    },
    login: {
      label: '登录流程',
      description: '登录与认证流程验证',
      color: 'geekblue',
    },
    crud: {
      label: '核心 CRUD',
      description: '核心增删改查流程验证',
      color: 'cyan',
    },
    critical_path: {
      label: '关键路径',
      description: '关键业务路径端到端验证',
      color: 'blue',
    },
    smoke: {
      label: '冒烟',
      description: '快速冒烟验证主要流程可用性',
      color: 'green',
    },
  },
  riskLevel: {
    high: {
      label: '高风险',
      description: '核心或高风险接口，需要优先覆盖',
      color: 'red',
    },
    medium: {
      label: '中风险',
      description: '一般业务接口，按计划覆盖',
      color: 'orange',
    },
    low: {
      label: '低风险',
      description: '低影响或辅助接口，可降低优先级',
      color: 'green',
    },
  },
  caseType: {
    api: { label: '接口', color: 'blue' },
    ui_web: { label: 'Web UI', color: 'cyan' },
    ui_desktop: { label: '桌面 UI', color: 'purple' },
  },
  planStatus: {
    draft: { label: '草稿', color: 'blue' },
    approved: { label: '已评审', color: 'green' },
    archived: { label: '已归档', color: 'default' },
  },
  caseStatus: {
    draft: { label: '草稿', color: 'blue' },
    approved: { label: '已采纳', color: 'green' },
    rejected: { label: '已拒绝', color: 'red' },
    archived: { label: '已归档', color: 'default' },
  },
  runStatus: {
    queued: { label: '排队中', color: 'blue' },
    running: { label: '运行中', color: 'processing' },
    succeeded: { label: '成功', color: 'green' },
    failed: { label: '失败', color: 'red' },
    cancelled: { label: '已取消', color: 'default' },
    blocked: { label: '阻塞', color: 'gold' },
  },
  resultStatus: {
    passed: { label: '通过', color: 'green' },
    failed: { label: '失败', color: 'red' },
    error: { label: '错误', color: 'orange' },
    skipped: { label: '跳过', color: 'default' },
    blocked: { label: '阻塞', color: 'gold' },
  },
  assertionType: {
    status: { label: '状态码', description: '校验响应 HTTP 状态码' },
    header: { label: '响应头', description: '校验响应头字段' },
    jsonField: { label: 'JSON 字段', description: '校验 JSON 指定路径的字段值' },
    jsonRequired: { label: '必填字段', description: '校验 JSON 对象包含全部必填字段' },
    jsonType: { label: '字段类型', description: '校验 JSON 字段的数据类型' },
    schema: { label: 'Schema 校验', description: '按 JSON Schema 校验响应体' },
    responseTime: { label: '响应时间', description: '校验响应耗时不超过阈值' },
    businessRule: { label: '业务规则', description: '在受限沙箱中执行布尔表达式' },
  },
  diffKind: {
    added: { label: '已新增', color: 'green' },
    removed: { label: '已移除', color: 'red' },
    changed: { label: '已修改', color: 'orange' },
  },
  suiteType: {
    smoke: { label: '冒烟', color: 'green' },
    regression: { label: '回归', color: 'blue' },
    custom: { label: '自定义', color: 'default' },
  },
  runTrigger: {
    manual: { label: '手工执行' },
    suite: { label: '套件触发' },
    plan: { label: '计划触发' },
    retry: { label: '重试' },
    retry_blocked: { label: '重跑阻塞' },
    defect_regression: { label: '缺陷回归' },
  },
  perfSource: {
    ai: { label: 'AI 生成' },
    fixture: { label: '内置模板' },
    manual: { label: '手工维护' },
  },
  blockedReason: {
    data_unbound: { label: '数据未绑定', description: '变量缺少可用数据来源' },
    env_missing: { label: '环境变量缺失', description: '绑定的环境变量不存在' },
    dataset_field_missing: { label: '数据集字段缺失', description: '数据集未选择或不包含字段' },
    resource_missing: { label: '数据资源缺失', description: '绑定的数据资源不存在' },
    resource_disabled: { label: '数据资源已停用', description: '绑定的数据资源被停用' },
    resource_empty: { label: '数据资源为空', description: '数据资源解析结果为空' },
    resource_invalid: { label: '数据资源无效', description: '数据资源配置或校验失败' },
    resource_error: { label: '数据资源异常', description: '数据资源解析失败' },
    setup_failed: { label: '前置造数失败', description: '数据夹具 Setup 阶段失败' },
    setup_extract_missing: { label: '前置变量缺失', description: '前置步骤未提取所需变量' },
    unresolved_variable: { label: '变量未解析', description: '执行时未能解析模板变量' },
    fixture_not_approved: { label: '夹具未批准', description: '绑定的数据夹具尚未批准' },
    fixture_archived: { label: '夹具已归档', description: '绑定的数据夹具已归档' },
    fixture_not_attached: { label: '夹具未绑定', description: '数据夹具未绑定到用例或运行' },
    read_only_environment: { label: '只读环境', description: '只读环境禁止执行造数夹具' },
  },
  dataReadiness: {
    ready: { label: '就绪', color: 'green' },
    needs_binding: { label: '需绑定', color: 'orange' },
    blocked: { label: '阻塞', color: 'red' },
  },
  requirementStatus: {
    resolved_static: { label: '已解析', color: 'green' },
    resolvable_runtime: { label: '运行时解析', color: 'blue' },
    unbound: { label: '未绑定', color: 'orange' },
    source_missing: { label: '来源缺失', color: 'red' },
    source_error: { label: '来源异常', color: 'red' },
  },
  bindingType: {
    literal: { label: '字面量' },
    env: { label: '环境变量' },
    dataset: { label: '数据集字段' },
    data_resource: { label: '数据资源' },
    fixture: { label: '数据夹具' },
    extraction: { label: '前置提取' },
    generator: { label: '生成器' },
    builtin: { label: '内置变量' },
  },
  generatorKind: {
    uuid: { label: 'UUID' },
    timestamp: { label: '时间戳（毫秒）' },
    timestamp_suffix: { label: '时间戳后 8 位' },
    random_digits: { label: '6 位随机数字' },
    random_email: { label: '随机邮箱' },
  },
  dataResourceType: {
    static: { label: '静态值' },
    generator: { label: '生成器' },
    sql: { label: 'SQL 查询' },
    http: { label: 'HTTP 请求' },
  },
  fixtureStatus: {
    draft: { label: '草稿', color: 'blue' },
    approved: { label: '已批准', color: 'green' },
    archived: { label: '已归档', color: 'default' },
  },
  cleanupStatus: {
    pending: { label: '待执行', color: 'blue' },
    done: { label: '已完成', color: 'green' },
    failed: { label: '失败', color: 'red' },
  },
  resourceStatus: {
    unknown: { label: '未检测', color: 'default' },
    ok: { label: '正常', color: 'green' },
    empty: { label: '空结果', color: 'orange' },
    error: { label: '状态异常', color: 'red' },
  },
  dataSourceStatus: {
    unknown: { label: '未检测', color: 'default' },
    ok: { label: '连接正常', color: 'green' },
    error: { label: '连接失败', color: 'red' },
  },
  fixturePhase: {
    setup: { label: 'Setup' },
    teardown: { label: 'Teardown' },
  },
} as const satisfies Record<string, Record<string, EnumEntry>>;

export type EnumKind = keyof typeof ENUM_DICTIONARIES;

export const PLAN_SCENARIO_VALUES = [
  'positive',
  'negative',
  'boundary',
  'auth',
  'exception',
  'idempotency',
  'not_found',
] as const;

export const UI_SCENARIO_VALUES = ['login', 'crud', 'critical_path', 'smoke'] as const;

export const CASE_SCENARIO_VALUES = [...PLAN_SCENARIO_VALUES, ...UI_SCENARIO_VALUES] as const;

export const CASE_TYPE_VALUES = ['api', 'ui_web', 'ui_desktop'] as const;

export interface EnumOption {
  value: string;
  label: string;
  description?: string;
}

function dictionaryOf(kind: EnumKind): Record<string, EnumEntry> {
  return ENUM_DICTIONARIES[kind] as Record<string, EnumEntry>;
}

export function enumEntry(kind: EnumKind, value: string): EnumEntry | undefined {
  return dictionaryOf(kind)[value];
}

export function enumLabel(kind: EnumKind, value: string, t: Translate): string {
  const entry = enumEntry(kind, value);
  return entry ? t(entry.label) : value;
}

export function enumDescription(kind: EnumKind, value: string, t: Translate): string | undefined {
  const entry = enumEntry(kind, value);
  return entry?.description ? t(entry.description) : undefined;
}

export function enumColor(kind: EnumKind, value: string): string {
  return enumEntry(kind, value)?.color ?? 'default';
}

export function enumTagMeta(
  kind: EnumKind,
  value: string,
  t: Translate,
): { label: string; color: string } {
  const entry = enumEntry(kind, value);
  return {
    label: entry ? t(entry.label) : value,
    color: entry?.color ?? 'default',
  };
}

export function enumOptions(
  kind: EnumKind,
  t: Translate,
  options: {
    values?: readonly string[];
    includeUnknown?: readonly (string | null | undefined)[];
  } = {},
): EnumOption[] {
  const entries = dictionaryOf(kind);
  const values = options.values ?? Object.keys(entries);
  const result: EnumOption[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const entry = entries[value];
    if (!entry) continue;
    seen.add(value);
    result.push({
      value,
      label: t(entry.label),
      ...(entry.description ? { description: t(entry.description) } : {}),
    });
  }
  const extraValues = options.includeUnknown ?? (options.values ? [] : Object.keys(entries));
  for (const item of extraValues) {
    const value = typeof item === 'string' ? item.trim() : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const entry = entries[value];
    result.push({
      value,
      label: entry ? t(entry.label) : t('{value}（自定义）', { value }),
      ...(entry
        ? entry.description
          ? { description: t(entry.description) }
          : {}
        : { description: t('历史数据中的自定义取值，保存时会保留') }),
    });
  }
  return result;
}

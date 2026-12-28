import {
  BLOCKED_REASON_CODES,
  type BlockedReasonCode,
  DATA_LIMITS,
  type DataProvisioningMode,
  RESULT_STATUSES,
  type ResultStatus,
  uuidv7,
} from '@testmind/shared';

export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const RESERVED_VARIABLE_PREFIX = '__';
export const BUILTIN_VARIABLE_NAMES = [
  '__run_id',
  '__run_suffix',
  '__iteration',
  '__uuid',
  '__timestamp',
] as const;
export type BuiltinVariableName = (typeof BUILTIN_VARIABLE_NAMES)[number];

export const GENERATOR_KINDS = [
  'uuid',
  'timestamp',
  'timestamp_suffix',
  'random_digits',
  'random_email',
] as const;
export type GeneratorKind = (typeof GENERATOR_KINDS)[number];

export const DATA_REQUIREMENT_KINDS = ['entity', 'state', 'scalar', 'boundary'] as const;
export type DataRequirementKind = (typeof DATA_REQUIREMENT_KINDS)[number];

export const VARIABLE_BINDING_TYPES = [
  'literal',
  'env',
  'dataset',
  'data_resource',
  'fixture',
  'extraction',
  'generator',
  'builtin',
  'double',
] as const;
export type VariableBindingType = (typeof VARIABLE_BINDING_TYPES)[number];

export interface DataRequirement {
  variable: string;
  description: string;
  kind?: DataRequirementKind;
  entity?: string;
  condition?: string;
  required?: boolean;
  suggestedProviders?: VariableBindingType[];
}

export interface VariableBinding {
  type: VariableBindingType;
  key?: string;
  value?: string;
  fixtureId?: string;
  variable?: string;
  generator?: string;
  /** Dependency double slug or id (binding type `double`). */
  double?: string;
  /** Field extracted from the double side channel, e.g. code, link, openid, accessToken. */
  field?: string;
  /** Optional filter value (e.g. phone number) matched against the double result. */
  match?: string;
}

export interface CaseVariableDefinition {
  name: string;
  source?: string;
  example?: string;
  binding?: VariableBinding;
}

export interface FixtureRequestDefinition {
  pathParams?: Record<string, string>;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: unknown;
  auth?: boolean;
}

export interface FixtureExtraction {
  name: string;
  path: string;
  source?: 'body' | 'header' | 'status';
}

export interface FixtureStep {
  kind?: 'http' | 'db_seed';
  seedScriptId?: string;
  name?: string;
  method: string;
  path: string;
  request?: FixtureRequestDefinition;
  assertions?: Array<Record<string, unknown>>;
  extractions?: FixtureExtraction[];
  scripts?: { pre?: string; post?: string };
  timeoutMs?: number;
}

export interface FixtureConfig {
  setupSteps: FixtureStep[];
  teardownSteps: FixtureStep[];
  variables?: CaseVariableDefinition[];
}

export interface DataPolicy {
  provisioningMode: DataProvisioningMode;
  allowSeedScripts: boolean;
}

export interface BlockedReason {
  code: BlockedReasonCode | string;
  message: string;
  variable?: string;
  provider?: { type: string; key?: string };
  fixtureId?: string | null;
  suggestion?: string;
}

export interface DataTraceRequirement {
  variable: string;
  required: boolean;
  status: 'resolved' | 'missing' | 'error';
  source?: string;
  key?: string;
  fixtureRunId?: string;
  maskedValue?: string;
  durationMs?: number;
  code?: string;
  message?: string;
}

export interface DataTrace {
  requirements: DataTraceRequirement[];
  unresolved: string[];
}

export type DataReadinessLevel = 'ready' | 'needs_binding' | 'blocked';
export type RequirementReadinessStatus =
  'resolved_static' | 'resolvable_runtime' | 'unbound' | 'source_missing' | 'source_error';

export interface RequirementEvaluation extends DataRequirement {
  required: boolean;
  status: RequirementReadinessStatus;
  code?: BlockedReasonCode;
  message?: string;
  provider?: { type: string; key?: string; fixtureId?: string };
  implicit?: boolean;
}

export interface CaseReadinessInput {
  id: string;
  name?: string;
  type?: string;
  scenario?: string;
  method?: string;
  path?: string;
  request?: Record<string, unknown>;
  variables?: CaseVariableDefinition[];
  dataRequirements?: DataRequirement[];
  extractions?: Array<{ name?: string }>;
  fixtureIds?: string[];
}

export interface ReadinessSourceSnapshot {
  policy: DataProvisioningMode;
  envKeys: string[];
  hasDataset: boolean;
  datasetFields: string[];
  datasetPartialFields?: string[];
  resources: Record<string, { enabled: boolean; lastStatus?: string }>;
  fixtures: Record<string, { status: string; provides: string[] }>;
  builtinNames?: string[];
  /** Approved dependency doubles keyed by id and slug. */
  doubles?: Record<string, { status: string }>;
}

export interface CaseReadinessResult {
  readiness: DataReadinessLevel;
  requirements: RequirementEvaluation[];
  warnings: string[];
  provides: string[];
}

export function isValidVariableName(name: string, options?: { allowReserved?: boolean }): boolean {
  if (!VARIABLE_NAME_PATTERN.test(name)) return false;
  if (!options?.allowReserved && name.startsWith(RESERVED_VARIABLE_PREFIX)) return false;
  return true;
}

export function isBuiltinVariableName(name: string): name is BuiltinVariableName {
  return (BUILTIN_VARIABLE_NAMES as readonly string[]).includes(name);
}

export function normalizeDataRequirements(input: unknown): DataRequirement[] {
  if (!Array.isArray(input)) return [];
  const result: DataRequirement[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const variable = typeof record.variable === 'string' ? record.variable.trim() : '';
    if (!isValidVariableName(variable) || seen.has(variable)) continue;
    const kind =
      typeof record.kind === 'string' &&
      (DATA_REQUIREMENT_KINDS as readonly string[]).includes(record.kind)
        ? (record.kind as DataRequirementKind)
        : undefined;
    const suggested = Array.isArray(record.suggestedProviders)
      ? record.suggestedProviders.filter(
          (value): value is VariableBindingType =>
            typeof value === 'string' &&
            (VARIABLE_BINDING_TYPES as readonly string[]).includes(value),
        )
      : undefined;
    const requirement: DataRequirement = {
      variable,
      description: typeof record.description === 'string' ? record.description.slice(0, 500) : '',
      ...(kind ? { kind } : {}),
      ...(typeof record.entity === 'string' && record.entity.trim()
        ? { entity: record.entity.trim().slice(0, 100) }
        : {}),
      ...(typeof record.condition === 'string' && record.condition.trim()
        ? { condition: record.condition.trim().slice(0, 500) }
        : {}),
      required: record.required !== false,
      ...(suggested && suggested.length > 0 ? { suggestedProviders: suggested } : {}),
    };
    result.push(requirement);
    seen.add(variable);
  }
  return result;
}

export function normalizeVariableBinding(input: unknown): VariableBinding | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  if (!(VARIABLE_BINDING_TYPES as readonly string[]).includes(type)) return undefined;
  const binding: VariableBinding = { type: type as VariableBindingType };
  for (const key of [
    'key',
    'value',
    'fixtureId',
    'variable',
    'generator',
    'double',
    'field',
    'match',
  ] as const) {
    if (typeof record[key] === 'string' && (record[key] as string).trim()) {
      binding[key] = (record[key] as string).trim().slice(0, 200);
    }
  }
  return binding;
}

export function normalizeCaseVariables(input: unknown): CaseVariableDefinition[] {
  if (!Array.isArray(input)) return [];
  const result: CaseVariableDefinition[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!isValidVariableName(name) || seen.has(name)) continue;
    const binding = normalizeVariableBinding(record.binding);
    result.push({
      name,
      ...(typeof record.source === 'string' ? { source: record.source.slice(0, 200) } : {}),
      ...(record.example !== undefined && record.example !== null
        ? { example: String(record.example).slice(0, 1000) }
        : {}),
      ...(binding ? { binding } : {}),
    });
    seen.add(name);
  }
  return result;
}

export function normalizeFixtureStep(input: unknown): FixtureStep | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const kind = record.kind === 'db_seed' ? 'db_seed' : 'http';
  if (kind === 'db_seed') {
    const seedScriptId = typeof record.seedScriptId === 'string' ? record.seedScriptId.trim() : '';
    if (!seedScriptId) return null;
    return {
      kind: 'db_seed',
      seedScriptId,
      ...(typeof record.name === 'string' && record.name.trim()
        ? { name: record.name.trim().slice(0, 200) }
        : {}),
      method: 'SEED',
      path: '',
      ...(record.timeoutMs !== undefined ? { timeoutMs: normalizeTimeout(record.timeoutMs) } : {}),
    };
  }
  const method = typeof record.method === 'string' ? record.method.trim().toUpperCase() : '';
  const path = typeof record.path === 'string' ? record.path.trim() : '';
  if (!method || !path) return null;
  const step: FixtureStep = {
    kind: 'http',
    method,
    path: path.slice(0, 500),
  };
  if (typeof record.name === 'string' && record.name.trim()) {
    step.name = record.name.trim().slice(0, 200);
  }
  if (record.request && typeof record.request === 'object' && !Array.isArray(record.request)) {
    step.request = record.request as FixtureRequestDefinition;
  }
  if (Array.isArray(record.assertions)) {
    step.assertions = record.assertions.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item),
    );
  }
  if (Array.isArray(record.extractions)) {
    step.extractions = record.extractions
      .map((item): FixtureExtraction | null => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const entry = item as Record<string, unknown>;
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const extractionPath = typeof entry.path === 'string' ? entry.path : '';
        if (!isValidVariableName(name)) return null;
        const source =
          entry.source === 'header' ? 'header' : entry.source === 'status' ? 'status' : 'body';
        return { name, path: extractionPath, source };
      })
      .filter((item): item is FixtureExtraction => Boolean(item));
  }
  if (record.scripts && typeof record.scripts === 'object' && !Array.isArray(record.scripts)) {
    const scripts = record.scripts as Record<string, unknown>;
    const normalized: { pre?: string; post?: string } = {};
    if (typeof scripts.pre === 'string') normalized.pre = scripts.pre;
    if (typeof scripts.post === 'string') normalized.post = scripts.post;
    if (Object.keys(normalized).length > 0) step.scripts = normalized;
  }
  if (record.timeoutMs !== undefined) step.timeoutMs = normalizeTimeout(record.timeoutMs);
  return step;
}

function normalizeTimeout(value: unknown): number | undefined {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return Math.min(120_000, Math.max(100, Math.round(numeric)));
}

export function normalizeFixtureConfig(input: unknown): {
  config: FixtureConfig;
  issues: string[];
} {
  const issues: string[] = [];
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const parseSteps = (value: unknown, field: string): FixtureStep[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      issues.push(`${field} 必须是数组`);
      return [];
    }
    const steps: FixtureStep[] = [];
    value.forEach((item, index) => {
      const step = normalizeFixtureStep(item);
      if (!step) {
        issues.push(`${field} 第 ${index + 1} 步缺少有效的 method / path`);
        return;
      }
      steps.push(step);
    });
    if (steps.length > DATA_LIMITS.maxFixtureSteps) {
      issues.push(`${field} 步骤数不能超过 ${DATA_LIMITS.maxFixtureSteps}`);
      return steps.slice(0, DATA_LIMITS.maxFixtureSteps);
    }
    return steps;
  };
  const setupSteps = parseSteps(record.setupSteps, 'setupSteps');
  const teardownSteps = parseSteps(record.teardownSteps, 'teardownSteps');
  if (setupSteps.length === 0 && teardownSteps.length === 0) {
    issues.push('数据夹具至少需要一个 Setup 或 Teardown 步骤');
  }
  const variables = normalizeCaseVariables(record.variables);
  return {
    config: { setupSteps, teardownSteps, ...(variables.length > 0 ? { variables } : {}) },
    issues,
  };
}

export function computeFixtureProvides(config: FixtureConfig): string[] {
  const names = new Set<string>();
  for (const step of config.setupSteps ?? []) {
    for (const extraction of step.extractions ?? []) {
      if (isValidVariableName(extraction.name)) {
        names.add(extraction.name);
      }
    }
  }
  return [...names];
}

export function normalizeDataPolicy(input: unknown): DataPolicy {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  return {
    provisioningMode: record.provisioningMode === 'read_only' ? 'read_only' : 'allow',
    allowSeedScripts: record.allowSeedScripts === true,
  };
}

export function makeRunSuffix(runId: string): string {
  const hex = runId.replace(/[^0-9a-fA-F]/g, '');
  if (!hex) {
    return String(Date.now()).slice(-10).padStart(10, '0');
  }
  try {
    const numeric = BigInt(`0x${hex.slice(-16)}`) % 10_000_000_000n;
    return numeric.toString().padStart(10, '0');
  } catch {
    return String(Date.now()).slice(-10).padStart(10, '0');
  }
}

export function createRunBuiltins(runId: string, now = Date.now()): Record<string, string> {
  return {
    __run_id: runId,
    __run_suffix: makeRunSuffix(runId),
    __uuid: uuidv7(),
    __timestamp: String(now),
  };
}

export function createIterationBuiltins(
  runId: string,
  iteration: number,
  now = Date.now(),
): Record<string, string> {
  return {
    ...createRunBuiltins(runId, now),
    __iteration: String(iteration),
  };
}

export function generateBuiltinValue(kind: string): string {
  switch (kind) {
    case 'uuid':
      return uuidv7();
    case 'timestamp':
      return String(Date.now());
    case 'timestamp_suffix':
      return String(Date.now()).slice(-8);
    case 'random_digits':
      return String(Math.floor(100_000 + Math.random() * 900_000));
    case 'random_email':
      return `qa_${makeRunSuffix(uuidv7())}@example.com`;
    default:
      return uuidv7();
  }
}

export function isGeneratorKind(value: string): value is GeneratorKind {
  return (GENERATOR_KINDS as readonly string[]).includes(value);
}

export function collectTemplateVariables(value: unknown): string[] {
  const names = new Set<string>();
  const visit = (input: unknown): void => {
    if (typeof input === 'string') {
      const pattern = /\{\{\s*(secret:)?([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
      let match = pattern.exec(input);
      while (match) {
        const secretFlag = match[1];
        const name = match[2];
        if (!secretFlag && !name.startsWith(RESERVED_VARIABLE_PREFIX)) {
          names.add(name);
        }
        match = pattern.exec(input);
      }
      return;
    }
    if (Array.isArray(input)) {
      for (const item of input) visit(item);
      return;
    }
    if (input && typeof input === 'object') {
      for (const item of Object.values(input as Record<string, unknown>)) visit(item);
    }
  };
  visit(value);
  return [...names];
}

export function evaluateCaseReadiness(
  caseInput: CaseReadinessInput,
  sources: ReadinessSourceSnapshot,
  priorRuntimeVars: string[] = [],
): CaseReadinessResult {
  const warnings: string[] = [];
  const declaredVars = normalizeCaseVariables(caseInput.variables);
  const declaredByName = new Map(declaredVars.map((item) => [item.name, item]));
  const explicitRequirements = normalizeDataRequirements(caseInput.dataRequirements);
  const templateVars = collectTemplateVariables({
    path: caseInput.path ?? '',
    request: caseInput.request ?? {},
  });

  const requirements: Array<DataRequirement & { implicit?: boolean }> =
    explicitRequirements.length > 0
      ? explicitRequirements
      : (() => {
          const names = new Set<string>([
            ...declaredVars.map((item) => item.name),
            ...templateVars,
          ]);
          return [...names].map((variable) => ({
            variable,
            description: '',
            required: true,
            implicit: true,
          }));
        })();

  const envKeys = new Set(sources.envKeys);
  const datasetFields = new Set(sources.datasetFields);
  const partialDatasetFields = new Set(sources.datasetPartialFields ?? []);
  const priorVars = new Set(priorRuntimeVars);
  const builtinNames = new Set<string>(sources.builtinNames ?? BUILTIN_VARIABLE_NAMES);

  const evaluations: RequirementEvaluation[] = [];
  for (const requirement of requirements) {
    const declared = declaredByName.get(requirement.variable);
    const binding = declared?.binding;
    let status: RequirementReadinessStatus = 'unbound';
    let code: BlockedReasonCode | undefined;
    let message: string | undefined;
    let provider: RequirementEvaluation['provider'];
    let required = requirement.required !== false;

    const evaluateExplicitBinding = (): boolean => {
      if (!binding) return false;
      provider = {
        type: binding.type,
        ...(binding.key ? { key: binding.key } : {}),
        ...(binding.fixtureId ? { fixtureId: binding.fixtureId } : {}),
      };
      switch (binding.type) {
        case 'literal': {
          const value = binding.value ?? declared?.example;
          if (value !== undefined && String(value).trim() !== '') {
            status = 'resolved_static';
          } else {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.DATA_UNBOUND;
            message = '绑定的字面量值缺失';
          }
          return true;
        }
        case 'env': {
          const key = binding.key ?? requirement.variable;
          if (envKeys.has(key)) {
            status = 'resolved_static';
          } else {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.ENV_MISSING;
            message = `环境变量 ${key} 不存在`;
          }
          return true;
        }
        case 'dataset': {
          const key = binding.key ?? requirement.variable;
          if (sources.hasDataset && datasetFields.has(key)) {
            status = 'resolved_static';
          } else {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.DATASET_FIELD_MISSING;
            message = sources.hasDataset
              ? `数据集字段 ${key} 缺失${partialDatasetFields.has(key) ? '（部分行缺失）' : ''}`
              : '未选择测试数据集';
          }
          return true;
        }
        case 'data_resource': {
          const key = binding.key ?? requirement.variable;
          const resource = sources.resources[key];
          if (!resource) {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.RESOURCE_MISSING;
            message = `数据资源 ${key} 不存在`;
          } else if (!resource.enabled) {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.RESOURCE_DISABLED;
            message = `数据资源 ${key} 已停用`;
          } else if (resource.lastStatus === 'error') {
            status = 'source_error';
            code = BLOCKED_REASON_CODES.RESOURCE_ERROR;
            message = `数据资源 ${key} 最近解析失败`;
          } else {
            status = 'resolvable_runtime';
          }
          return true;
        }
        case 'fixture': {
          const targetVar = binding.variable ?? requirement.variable;
          let fixtureId = binding.fixtureId;
          let fixture = fixtureId ? sources.fixtures[fixtureId] : undefined;
          if (!fixture && !fixtureId) {
            const match = Object.entries(sources.fixtures).find(([, info]) =>
              info.provides.includes(targetVar),
            );
            if (match) {
              fixtureId = match[0];
              fixture = match[1];
            }
          }
          if (fixtureId) provider = { type: 'fixture', key: fixtureId, fixtureId };
          if (!fixture) {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.FIXTURE_NOT_ATTACHED;
            message = `夹具未绑定到当前用例或运行${fixtureId ? `（${fixtureId}）` : ''}`;
          } else if (fixture.status === 'archived') {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.FIXTURE_ARCHIVED;
            message = '绑定的夹具已归档';
          } else if (fixture.status !== 'approved') {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.FIXTURE_NOT_APPROVED;
            message = '绑定的夹具尚未批准';
          } else if (!fixture.provides.includes(targetVar)) {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.SETUP_EXTRACT_MISSING;
            message = `夹具未提供变量 ${targetVar}`;
          } else {
            status = 'resolvable_runtime';
          }
          return true;
        }
        case 'extraction': {
          const targetVar = binding.variable ?? requirement.variable;
          if (priorVars.has(targetVar)) {
            status = 'resolvable_runtime';
          } else {
            status = 'unbound';
            code = BLOCKED_REASON_CODES.SETUP_EXTRACT_MISSING;
            message = `缺少前置提取变量 ${targetVar}`;
          }
          return true;
        }
        case 'generator': {
          const kind = binding.generator ?? 'uuid';
          if (isGeneratorKind(kind)) {
            status = 'resolved_static';
          } else {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.RESOURCE_INVALID;
            message = `未知生成器 ${kind}`;
          }
          return true;
        }
        case 'builtin': {
          const name = binding.generator ?? binding.key ?? requirement.variable;
          if (builtinNames.has(name)) {
            status = 'resolved_static';
          } else {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.RESOURCE_INVALID;
            message = `未知内置变量 ${name}`;
          }
          return true;
        }
        case 'double': {
          const ref = binding.double ?? binding.key;
          const doubleInfo = ref ? sources.doubles?.[ref] : undefined;
          if (ref) provider = { type: 'double', key: ref };
          if (!doubleInfo) {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.DOUBLE_UNAVAILABLE;
            message = `依赖替身 ${ref ?? ''} 不存在或未关联到当前项目`;
          } else if (doubleInfo.status === 'archived') {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.DOUBLE_ARCHIVED;
            message = `依赖替身 ${ref} 已归档`;
          } else if (doubleInfo.status !== 'approved') {
            status = 'source_missing';
            code = BLOCKED_REASON_CODES.DOUBLE_NOT_APPROVED;
            message = `依赖替身 ${ref} 尚未批准`;
          } else {
            status = 'resolvable_runtime';
          }
          return true;
        }
        default:
          return false;
      }
    };

    if (binding) {
      evaluateExplicitBinding();
    } else {
      if (declared?.example !== undefined && String(declared.example).trim() !== '') {
        status = 'resolved_static';
        provider = { type: 'literal' };
      } else if (envKeys.has(requirement.variable)) {
        status = 'resolved_static';
        provider = { type: 'env', key: requirement.variable };
      } else if (sources.hasDataset && datasetFields.has(requirement.variable)) {
        status = 'resolved_static';
        provider = { type: 'dataset', key: requirement.variable };
      } else if (priorVars.has(requirement.variable)) {
        status = 'resolvable_runtime';
        provider = { type: 'extraction', key: requirement.variable };
      } else if (builtinNames.has(requirement.variable)) {
        status = 'resolved_static';
        provider = { type: 'builtin', key: requirement.variable };
      } else {
        status = 'unbound';
        code = BLOCKED_REASON_CODES.DATA_UNBOUND;
        message = requirement.implicit
          ? `变量 ${requirement.variable} 没有可用数据来源`
          : `缺少测试数据：${requirement.variable}`;
        if (requirement.implicit) {
          required = false;
          warnings.push(`变量 ${requirement.variable} 未绑定数据来源（旧用例兼容模式）`);
        }
      }
    }

    evaluations.push({
      ...requirement,
      required,
      status,
      ...(code ? { code } : {}),
      ...(message ? { message } : {}),
      ...(provider ? { provider } : {}),
      ...(requirement.implicit ? { implicit: true } : {}),
    });
  }

  const blocking = evaluations.filter((item) => item.required);
  const unsatisfied = blocking.filter(
    (item) =>
      item.status === 'unbound' ||
      item.status === 'source_missing' ||
      item.status === 'source_error',
  );
  let readiness: DataReadinessLevel = 'ready';
  if (unsatisfied.length > 0) {
    const hardBlockedCodes = new Set<string>([
      BLOCKED_REASON_CODES.FIXTURE_NOT_APPROVED,
      BLOCKED_REASON_CODES.FIXTURE_ARCHIVED,
      BLOCKED_REASON_CODES.RESOURCE_DISABLED,
      BLOCKED_REASON_CODES.READ_ONLY_ENVIRONMENT,
      BLOCKED_REASON_CODES.RESOURCE_ERROR,
      BLOCKED_REASON_CODES.DOUBLE_UNAVAILABLE,
      BLOCKED_REASON_CODES.DOUBLE_NOT_APPROVED,
      BLOCKED_REASON_CODES.DOUBLE_ARCHIVED,
    ]);
    const hasError = unsatisfied.some(
      (item) =>
        item.status === 'source_error' || (item.code ? hardBlockedCodes.has(item.code) : false),
    );
    const hasCandidateSource =
      sources.envKeys.length > 0 ||
      sources.hasDataset ||
      Object.keys(sources.resources).length > 0 ||
      Object.keys(sources.fixtures).length > 0 ||
      priorRuntimeVars.length > 0 ||
      sources.policy === 'allow';
    readiness = hasError || !hasCandidateSource ? 'blocked' : 'needs_binding';
  }

  const provides = (caseInput.extractions ?? [])
    .map((item) => (typeof item?.name === 'string' ? item.name : ''))
    .filter((name) => isValidVariableName(name));

  return { readiness, requirements: evaluations, warnings, provides };
}

export function isResultStatus(value: string): value is ResultStatus {
  return (RESULT_STATUSES as readonly string[]).includes(value);
}

export function normalizeBlockedReason(
  input: unknown,
  fallback: BlockedReason = { code: BLOCKED_REASON_CODES.DATA_UNBOUND, message: '测试数据未就绪' },
): BlockedReason {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fallback;
  const record = input as Record<string, unknown>;
  const code = typeof record.code === 'string' && record.code ? record.code : fallback.code;
  const message =
    typeof record.message === 'string' && record.message ? record.message : fallback.message;
  const reason: BlockedReason = { code, message };
  if (typeof record.variable === 'string' && record.variable) reason.variable = record.variable;
  if (record.provider && typeof record.provider === 'object' && !Array.isArray(record.provider)) {
    const provider = record.provider as Record<string, unknown>;
    reason.provider = {
      type: typeof provider.type === 'string' ? provider.type : 'unknown',
      ...(typeof provider.key === 'string' ? { key: provider.key } : {}),
    };
  }
  if (typeof record.fixtureId === 'string' || record.fixtureId === null) {
    reason.fixtureId = record.fixtureId as string | null;
  }
  if (typeof record.suggestion === 'string' && record.suggestion) {
    reason.suggestion = record.suggestion;
  }
  return reason;
}

import { Injectable } from '@nestjs/common';
import {
  type BlockedReason,
  type CaseVariableDefinition,
  collectTemplateVariables,
  type DataRequirement,
  type DataTrace,
  type DataTraceRequirement,
  generateBuiltinValue,
  isGeneratorKind,
  normalizeCaseVariables,
  normalizeDataRequirements,
  type VariableBinding,
} from '@testmind/core';
import { BLOCKED_REASON_CODES } from '@testmind/shared';
import { loadConfig } from '../../config';
import { type environments } from '../../db/schema';
import { DataProviderService, ResourceResolutionError } from './data-provider.service';
import { DataResourcesService } from './data-resources.service';
import { hashCacheKey, maskResolvedValue } from './data-utils';

type EnvironmentRow = typeof environments.$inferSelect;

export interface ResolveCaseDataInput {
  projectId: string;
  environment: EnvironmentRow;
  caseRow: {
    id: string;
    name?: string;
    type?: string;
    scenario?: string;
    path?: string;
    request?: unknown;
    steps?: unknown;
    variables?: unknown;
    dataRequirements?: unknown;
    extractions?: unknown;
    fixtureIds?: string[];
  };
  extraVariables: Record<string, string>;
  fixtureOutputs: Record<string, Record<string, string>>;
  fixtureScopes?: Record<string, string>;
  fixtureRunIds?: Record<string, string>;
  datasetRow?: Record<string, unknown>;
  builtins: Record<string, string>;
  secrets: Record<string, string>;
  allowPrivateNetwork?: boolean;
  resourceCache?: Map<string, Promise<Awaited<ReturnType<DataProviderService['resolve']>>>>;
  /** Resolves a `double` binding by reading the dependency double side channel. */
  doubleExtractor?: (
    binding: VariableBinding,
  ) => Promise<{ ok: true; value: string } | { ok: false; code: string; message: string }>;
}

export interface ResolveCaseDataOutput {
  explicitVariables: Record<string, string>;
  trace: DataTrace;
  blockedReason?: BlockedReason;
}

function suggestionForCode(code: string): string {
  switch (code) {
    case BLOCKED_REASON_CODES.DATA_UNBOUND:
      return '为该变量绑定环境变量、数据资源、数据集字段或前置造数夹具';
    case BLOCKED_REASON_CODES.ENV_MISSING:
      return '检查环境变量或在用例测试数据面板重新绑定数据来源';
    case BLOCKED_REASON_CODES.DATASET_FIELD_MISSING:
      return '选择包含该字段的数据集或调整数据集字段映射';
    case BLOCKED_REASON_CODES.RESOURCE_MISSING:
    case BLOCKED_REASON_CODES.RESOURCE_DISABLED:
      return '检查环境数据资源是否存在并已启用';
    case BLOCKED_REASON_CODES.RESOURCE_EMPTY:
    case BLOCKED_REASON_CODES.RESOURCE_INVALID:
    case BLOCKED_REASON_CODES.RESOURCE_ERROR:
      return '检查数据资源查询条件、数据源连接与数据内容，或改用前置造数夹具';
    case BLOCKED_REASON_CODES.SETUP_FAILED:
      return '查看前置造数执行证据并修复夹具步骤';
    case BLOCKED_REASON_CODES.SETUP_EXTRACT_MISSING:
      return '检查前置夹具的提取规则，或调整夹具绑定的变量名';
    case BLOCKED_REASON_CODES.FIXTURE_NOT_APPROVED:
    case BLOCKED_REASON_CODES.FIXTURE_ARCHIVED:
    case BLOCKED_REASON_CODES.FIXTURE_NOT_ATTACHED:
      return '检查夹具状态并绑定已批准的夹具到用例或运行';
    default:
      return '检查测试数据配置后重试';
  }
}

@Injectable()
export class DataResolverService {
  private readonly config = loadConfig();

  constructor(
    private readonly resources: DataResourcesService,
    private readonly providers: DataProviderService,
  ) {}

  async resolveCaseData(input: ResolveCaseDataInput): Promise<ResolveCaseDataOutput> {
    const declaredVars = normalizeCaseVariables(input.caseRow.variables);
    const declaredByName = new Map(declaredVars.map((item) => [item.name, item]));
    const explicitRequirements = normalizeDataRequirements(input.caseRow.dataRequirements);
    const envVariables = input.environment.variables ?? {};
    const explicit: Record<string, string> = {};
    const traceRequirements: DataTraceRequirement[] = [];
    const traceUnresolved: string[] = [];
    let blockedReason: BlockedReason | undefined;

    const setBlocked = (reason: BlockedReason) => {
      if (!blockedReason) blockedReason = reason;
    };

    const resolveBinding = async (
      binding: VariableBinding,
      variable: string,
      declared?: CaseVariableDefinition,
    ): Promise<{
      ok: boolean;
      value?: string;
      source?: string;
      key?: string;
      fixtureRunId?: string;
      maskedValue?: string;
      durationMs?: number;
      code?: string;
      message?: string;
      provider?: { type: string; key?: string; fixtureId?: string };
    }> => {
      const provider = {
        type: binding.type,
        ...(binding.key ? { key: binding.key } : {}),
        ...(binding.fixtureId ? { fixtureId: binding.fixtureId } : {}),
      };
      switch (binding.type) {
        case 'literal': {
          const value = binding.value ?? declared?.example;
          if (value !== undefined && String(value).trim() !== '') {
            const stringValue = String(value);
            return {
              ok: true,
              value: stringValue,
              source: 'literal',
              key: variable,
              maskedValue: maskResolvedValue(stringValue),
              provider,
            };
          }
          return {
            ok: false,
            code: BLOCKED_REASON_CODES.DATA_UNBOUND,
            message: `变量 ${variable} 的字面量值缺失`,
            provider,
          };
        }
        case 'env': {
          const key = binding.key ?? variable;
          const value = envVariables[key] ?? input.secrets[key];
          if (value !== undefined) {
            return {
              ok: true,
              value,
              source: 'env',
              key,
              maskedValue: maskResolvedValue(value),
              provider,
            };
          }
          return {
            ok: false,
            code: BLOCKED_REASON_CODES.ENV_MISSING,
            message: `环境变量 ${key} 不存在`,
            provider,
          };
        }
        case 'dataset': {
          const key = binding.key ?? variable;
          const raw = input.datasetRow?.[key];
          if (raw !== undefined && raw !== null) {
            const value = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
            return {
              ok: true,
              value,
              source: 'dataset',
              key,
              maskedValue: maskResolvedValue(value),
              provider,
            };
          }
          return {
            ok: false,
            code: BLOCKED_REASON_CODES.DATASET_FIELD_MISSING,
            message: `数据集当前行缺少字段 ${key}`,
            provider,
          };
        }
        case 'data_resource': {
          const key = binding.key ?? variable;
          const resource = await this.resources.getByName(
            input.projectId,
            input.environment.id,
            key,
          );
          if (!resource) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.RESOURCE_MISSING,
              message: `数据资源 ${key} 不存在`,
              provider,
            };
          }
          if (!resource.enabled) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.RESOURCE_DISABLED,
              message: `数据资源 ${key} 已停用`,
              provider,
            };
          }
          const cache = input.resourceCache ?? new Map();
          const paramsContext: Record<string, string> = {};
          for (const [paramKey, paramValue] of Object.entries(input.datasetRow ?? {})) {
            if (paramValue !== undefined && paramValue !== null) {
              paramsContext[paramKey] =
                typeof paramValue === 'object' ? JSON.stringify(paramValue) : String(paramValue);
            }
          }
          Object.assign(paramsContext, envVariables, input.extraVariables, input.builtins);
          const cacheKey = `${resource.id}:${hashCacheKey({
            dataset: input.datasetRow ?? null,
            extra: input.extraVariables,
            builtins: input.builtins,
          })}`;
          let promise = cache.get(cacheKey);
          if (!promise) {
            promise = this.providers.resolve(resource, {
              projectId: input.projectId,
              environment: input.environment,
              variables: paramsContext,
              secrets: input.secrets,
              allowPrivateNetwork: input.allowPrivateNetwork ?? this.config.ssrfAllowPrivateNetwork,
            });
            cache.set(cacheKey, promise);
          }
          try {
            const resolved = await promise;
            return {
              ok: true,
              value: resolved.value,
              source: 'data_resource',
              key: resource.name,
              maskedValue: resolved.maskedValue,
              durationMs: resolved.durationMs,
              provider,
            };
          } catch (error) {
            const code =
              error instanceof ResourceResolutionError
                ? error.code
                : BLOCKED_REASON_CODES.RESOURCE_ERROR;
            return {
              ok: false,
              code,
              message: error instanceof Error ? error.message : String(error),
              provider,
            };
          }
        }
        case 'fixture': {
          const target = binding.variable ?? variable;
          let fixtureId = binding.fixtureId;
          let output: Record<string, string> | undefined;
          if (fixtureId) {
            output = input.fixtureOutputs[fixtureId];
          } else {
            for (const [id, values] of Object.entries(input.fixtureOutputs)) {
              if (values[target] !== undefined) {
                fixtureId = id;
                output = values;
                break;
              }
            }
          }
          if (!output || output[target] === undefined) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.SETUP_EXTRACT_MISSING,
              message: `前置夹具未提取到变量 ${target}`,
              provider,
            };
          }
          const value = output[target];
          const scope = fixtureId ? input.fixtureScopes?.[fixtureId] : undefined;
          return {
            ok: true,
            value,
            source: scope === 'case' ? 'case_fixture' : 'run_fixture',
            key: fixtureId,
            ...(fixtureId && input.fixtureRunIds?.[fixtureId]
              ? { fixtureRunId: input.fixtureRunIds[fixtureId] }
              : {}),
            maskedValue: maskResolvedValue(value),
            provider,
          };
        }
        case 'extraction': {
          const target = binding.variable ?? variable;
          const value = input.extraVariables[target];
          if (value === undefined) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.SETUP_EXTRACT_MISSING,
              message: `缺少前置提取变量 ${target}`,
              provider,
            };
          }
          return {
            ok: true,
            value,
            source: 'extraction',
            key: target,
            maskedValue: maskResolvedValue(value),
            provider,
          };
        }
        case 'generator': {
          const kind = binding.generator ?? 'uuid';
          if (!isGeneratorKind(kind)) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.RESOURCE_INVALID,
              message: `未知生成器 ${kind}`,
              provider,
            };
          }
          const value = generateBuiltinValue(kind);
          return {
            ok: true,
            value,
            source: 'generator',
            key: kind,
            maskedValue: maskResolvedValue(value),
            provider,
          };
        }
        case 'builtin': {
          const name = binding.generator ?? binding.key ?? variable;
          const value = input.builtins[name];
          if (value === undefined) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.RESOURCE_INVALID,
              message: `未知内置变量 ${name}`,
              provider,
            };
          }
          return {
            ok: true,
            value,
            source: 'builtin',
            key: name,
            maskedValue: maskResolvedValue(value),
            provider,
          };
        }
        case 'double': {
          const ref = binding.double ?? binding.key ?? variable;
          const field = binding.field ?? 'code';
          const doubleProvider = { type: 'double', key: ref };
          if (!input.doubleExtractor) {
            return {
              ok: false,
              code: BLOCKED_REASON_CODES.DOUBLE_UNAVAILABLE,
              message: `依赖替身 ${ref} 不可用（当前执行上下文未启用依赖替身解析）`,
              provider: doubleProvider,
            };
          }
          const outcome = await input.doubleExtractor(binding);
          if (!outcome.ok) {
            return {
              ok: false,
              code: outcome.code,
              message: outcome.message,
              provider: doubleProvider,
            };
          }
          return {
            ok: true,
            value: outcome.value,
            source: 'double',
            key: `${ref}.${field}`,
            maskedValue: maskResolvedValue(outcome.value),
            provider: doubleProvider,
          };
        }
        default:
          return {
            ok: false,
            code: BLOCKED_REASON_CODES.DATA_UNBOUND,
            message: `不支持的绑定类型 ${String(binding.type)}`,
            provider,
          };
      }
    };

    const findImplicit = (
      variable: string,
      declared?: CaseVariableDefinition,
    ): {
      source: string;
      key: string;
      value?: string;
      maskedValue: string;
    } | null => {
      if (declared?.example !== undefined && String(declared.example).trim() !== '') {
        return {
          source: 'literal',
          key: variable,
          maskedValue: maskResolvedValue(String(declared.example)),
        };
      }
      if (envVariables[variable] !== undefined) {
        return {
          source: 'env',
          key: variable,
          maskedValue: maskResolvedValue(envVariables[variable]),
        };
      }
      if (input.secrets[variable] !== undefined) {
        return {
          source: 'env',
          key: variable,
          maskedValue: maskResolvedValue(input.secrets[variable]),
        };
      }
      const rowValue = input.datasetRow?.[variable];
      if (rowValue !== undefined && rowValue !== null) {
        const value = typeof rowValue === 'object' ? JSON.stringify(rowValue) : String(rowValue);
        return { source: 'dataset', key: variable, maskedValue: maskResolvedValue(value) };
      }
      if (input.extraVariables[variable] !== undefined) {
        return {
          source: 'extraction',
          key: variable,
          maskedValue: maskResolvedValue(input.extraVariables[variable]),
        };
      }
      if (input.builtins[variable] !== undefined) {
        return {
          source: 'builtin',
          key: variable,
          maskedValue: maskResolvedValue(input.builtins[variable]),
        };
      }
      return null;
    };

    const processed = new Set<string>();
    const processRequirement = async (
      requirement: DataRequirement & { implicit?: boolean },
      declared?: CaseVariableDefinition,
    ) => {
      if (processed.has(requirement.variable)) return;
      processed.add(requirement.variable);
      const binding = declared?.binding;
      if (binding) {
        const resolved = await resolveBinding(binding, requirement.variable, declared);
        if (resolved.ok && resolved.value !== undefined) {
          explicit[requirement.variable] = resolved.value;
          traceRequirements.push({
            variable: requirement.variable,
            required: requirement.required !== false,
            status: 'resolved',
            ...(resolved.source ? { source: resolved.source } : {}),
            ...(resolved.key ? { key: resolved.key } : {}),
            ...(resolved.fixtureRunId ? { fixtureRunId: resolved.fixtureRunId } : {}),
            ...(resolved.maskedValue !== undefined ? { maskedValue: resolved.maskedValue } : {}),
            ...(resolved.durationMs !== undefined ? { durationMs: resolved.durationMs } : {}),
          });
        } else {
          const code = resolved.code ?? BLOCKED_REASON_CODES.DATA_UNBOUND;
          const message = resolved.message ?? `测试数据缺失：${requirement.variable}`;
          traceRequirements.push({
            variable: requirement.variable,
            required: requirement.required !== false,
            status: code === BLOCKED_REASON_CODES.RESOURCE_ERROR ? 'error' : 'missing',
            code,
            message,
            ...(resolved.provider?.type ? { source: resolved.provider.type } : {}),
          });
          setBlocked({
            code,
            message,
            variable: requirement.variable,
            ...(resolved.provider
              ? {
                  provider: {
                    type: resolved.provider.type,
                    ...(resolved.provider.key ? { key: resolved.provider.key } : {}),
                  },
                }
              : {}),
            ...(resolved.provider?.fixtureId ? { fixtureId: resolved.provider.fixtureId } : {}),
            suggestion: suggestionForCode(code),
          });
        }
        return;
      }
      const implicit = findImplicit(requirement.variable, declared);
      if (implicit) {
        traceRequirements.push({
          variable: requirement.variable,
          required: requirement.required !== false,
          status: 'resolved',
          source: implicit.source,
          key: implicit.key,
          maskedValue: implicit.maskedValue,
        });
        return;
      }
      if (requirement.required === false) return;
      if (requirement.implicit) {
        // Legacy variables without explicit data requirements keep old behaviour:
        // the runner will report unresolved variables as blocked when referenced.
        return;
      }
      const code = BLOCKED_REASON_CODES.DATA_UNBOUND;
      const message = `缺少测试数据：${requirement.variable}`;
      traceRequirements.push({
        variable: requirement.variable,
        required: true,
        status: 'missing',
        code,
        message,
      });
      setBlocked({
        code,
        message,
        variable: requirement.variable,
        suggestion: suggestionForCode(code),
      });
    };

    if (explicitRequirements.length > 0) {
      for (const requirement of explicitRequirements) {
        await processRequirement(requirement, declaredByName.get(requirement.variable));
      }
    } else {
      const caseRecord = input.caseRow as Record<string, unknown>;
      const templateVars = collectTemplateVariables({
        path: caseRecord.path,
        request: caseRecord.request,
        steps: caseRecord.steps,
      });
      const names = new Set<string>([...declaredVars.map((item) => item.name), ...templateVars]);
      for (const variable of names) {
        await processRequirement(
          { variable, description: '', required: true, implicit: true },
          declaredByName.get(variable),
        );
      }
    }

    // Variables with explicit binding but no declared data requirement still resolve.
    for (const variable of declaredVars) {
      if (processed.has(variable.name) || !variable.binding) continue;
      processed.add(variable.name);
      const resolved = await resolveBinding(variable.binding, variable.name, variable);
      if (resolved.ok && resolved.value !== undefined) {
        explicit[variable.name] = resolved.value;
        traceRequirements.push({
          variable: variable.name,
          required: true,
          status: 'resolved',
          ...(resolved.source ? { source: resolved.source } : {}),
          ...(resolved.key ? { key: resolved.key } : {}),
          ...(resolved.maskedValue !== undefined ? { maskedValue: resolved.maskedValue } : {}),
        });
      } else {
        const code = resolved.code ?? BLOCKED_REASON_CODES.DATA_UNBOUND;
        const message = resolved.message ?? `测试数据缺失：${variable.name}`;
        traceRequirements.push({
          variable: variable.name,
          required: true,
          status: code === BLOCKED_REASON_CODES.RESOURCE_ERROR ? 'error' : 'missing',
          code,
          message,
        });
        setBlocked({
          code,
          message,
          variable: variable.name,
          ...(resolved.provider
            ? {
                provider: {
                  type: resolved.provider.type,
                  ...(resolved.provider.key ? { key: resolved.provider.key } : {}),
                },
              }
            : {}),
          suggestion: suggestionForCode(code),
        });
      }
    }

    return {
      explicitVariables: explicit,
      trace: { requirements: traceRequirements, unresolved: traceUnresolved },
      ...(blockedReason ? { blockedReason } : {}),
    };
  }
}

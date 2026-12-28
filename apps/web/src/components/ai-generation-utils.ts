import { enumLabel } from '../i18n/enums';
import type { GenerationTask } from '../services/api';

export type Translate = (key: string, vars?: Record<string, unknown>) => string;
export type GenerationTaskType = GenerationTask['type'];

export const GENERATION_TASK_TYPE_LABELS: Record<GenerationTaskType, string> = {
  test_plan: '生成测试计划',
  api_cases: '生成接口用例',
  test_suites: '生成测试套件',
  test_data_sets: '生成测试数据',
  business_flows: '生成业务流',
  endpoint_schemas: 'AI 补全接口模型',
  data_fixtures: '生成前置造数夹具',
  data_binding_suggestions: '分析数据绑定建议',
  case_data_requirements_backfill: '补齐用例数据需求',
  managed_environment: 'AI 生成托管环境',
};

export const GENERATION_STATUS_META: Record<
  GenerationTask['status'],
  { label: string; color: string }
> = {
  pending: { label: '等待中', color: 'default' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const GENERATION_STEP_KEYS: Record<GenerationTaskType, string[]> = {
  test_plan: ['读取系统模型', '生成测试计划方案', '保存测试计划'],
  api_cases: ['读取系统模型', '生成接口用例', '校验与沙箱验证', '保存用例'],
  test_suites: ['加载测试用例', '生成测试套件', '保存测试套件'],
  test_data_sets: ['读取接口与测试用例', '生成测试数据', '保存测试数据'],
  business_flows: ['读取项目上下文', '分析并生成业务流', '保存业务流'],
  endpoint_schemas: ['读取源码上下文', '补全接口模型', '保存模型版本'],
  data_fixtures: ['读取数据需求', '生成前置造数夹具', '校验与保存夹具'],
  data_binding_suggestions: ['加载测试用例', '匹配数据来源', '生成绑定建议'],
  case_data_requirements_backfill: ['加载测试用例', '分析数据依赖', '生成数据需求'],
  managed_environment: ['读取项目上下文', '生成托管环境配置', '校验与保存环境'],
};

export function isActiveGenerationTask(task: GenerationTask): boolean {
  return task.status === 'pending' || task.status === 'running';
}

export function taskPlanId(task: GenerationTask): string | undefined {
  const value = task.input?.planId;
  return typeof value === 'string' && value ? value : undefined;
}

export function filterRelevantGenerationTasks(
  tasks: GenerationTask[],
  type: GenerationTaskType,
  planId?: string,
): GenerationTask[] {
  return tasks
    .filter((task) => {
      if (task.type !== type) return false;
      const inputPlanId = taskPlanId(task);
      return planId ? inputPlanId === planId : !inputPlanId;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function pickDisplayedGenerationTask(tasks: GenerationTask[]): GenerationTask | undefined {
  return tasks.find(isActiveGenerationTask) ?? tasks[0];
}

export function generationTaskTitle(task: GenerationTask, t: Translate): string {
  if (task.type === 'test_plan' && taskPlanId(task)) return t('AI 修改测试计划');
  if (task.type === 'api_cases' && taskPlanId(task)) return t('按测试计划生成测试用例');
  return t(GENERATION_TASK_TYPE_LABELS[task.type]);
}

export function generationSteps(task: GenerationTask, t: Translate): string[] {
  if (task.type === 'test_plan' && taskPlanId(task)) {
    return [t('读取系统模型'), t('修订测试计划'), t('保存修订')];
  }
  return GENERATION_STEP_KEYS[task.type].map((key) => t(key));
}

export interface GenerationStageInfo {
  label: string;
  stepIndex: number;
  steps: string[];
}

function stepIndexFromProgress(progress: number, total: number): number {
  if (total <= 1) return 0;
  const safeProgress = Math.min(100, Math.max(0, progress));
  return Math.min(total - 1, Math.floor((safeProgress / 100) * total));
}

export function resolveGenerationStage(task: GenerationTask, t: Translate): GenerationStageInfo {
  const steps = generationSteps(task, t);
  const lastIndex = Math.max(0, steps.length - 1);
  const fallbackIndex = stepIndexFromProgress(task.progress, steps.length);

  if (task.status === 'succeeded') {
    return { label: t('已完成'), stepIndex: steps.length, steps };
  }
  if (task.status === 'failed') {
    return {
      label: t('在「{step}」阶段失败', { step: steps[fallbackIndex] ?? '' }),
      stepIndex: fallbackIndex,
      steps,
    };
  }
  if (task.status === 'cancelled') {
    return { label: t('任务已取消'), stepIndex: fallbackIndex, steps };
  }

  const stage = task.stage || 'queued';
  const resumingMatch = /^resuming (\d+)\/(\d+)$/.exec(stage);
  if (resumingMatch) {
    return {
      label: t('正在从上次进度恢复（第 {attempt}/{max} 次尝试）', {
        attempt: resumingMatch[1],
        max: resumingMatch[2],
      }),
      stepIndex: fallbackIndex,
      steps,
    };
  }
  const retryingMatch = /^retrying (\d+)\/(\d+)$/.exec(stage);
  if (retryingMatch) {
    return {
      label: t('网络或服务异常，正在自动重试（第 {attempt}/{max} 次）', {
        attempt: retryingMatch[1],
        max: retryingMatch[2],
      }),
      stepIndex: fallbackIndex,
      steps,
    };
  }
  if (task.status === 'pending') {
    return { label: t('等待执行'), stepIndex: 0, steps };
  }

  const generatedCellsMatch = /^generated (\d+)\/(\d+) cells$/.exec(stage);
  if (generatedCellsMatch) {
    return {
      label: t('正在生成接口用例（{done}/{total} 个场景）', {
        done: generatedCellsMatch[1],
        total: generatedCellsMatch[2],
      }),
      stepIndex: 1,
      steps,
    };
  }
  const generatedMatch = /^generated (\d+)\/(\d+) endpoints$/.exec(stage);
  if (generatedMatch) {
    return {
      label: t('正在生成接口用例（{done}/{total} 个接口）', {
        done: generatedMatch[1],
        total: generatedMatch[2],
      }),
      stepIndex: 1,
      steps,
    };
  }

  const mapped: Record<string, { label: string; stepIndex: number }> = {
    queued: { label: t('等待执行'), stepIndex: 0 },
    loading_system_model: { label: t('正在读取系统模型'), stepIndex: 0 },
    loading_source_context: { label: t('正在读取源码上下文'), stepIndex: 0 },
    loading_test_cases: { label: t('正在加载测试用例'), stepIndex: 0 },
    revising_test_plan: { label: t('正在根据修改意见修订测试计划'), stepIndex: 1 },
    generating_test_plan: { label: t('正在根据系统模型生成测试计划'), stepIndex: 1 },
    saving_test_plan: { label: t('正在保存测试计划'), stepIndex: 2 },
    saving_test_plan_revision: { label: t('正在保存计划修订'), stepIndex: 2 },
    generating_api_cases: { label: t('正在生成接口用例'), stepIndex: 1 },
    repairing_api_cases: { label: t('正在补齐缺失或未通过校验的场景'), stepIndex: 1 },
    validating_cases: { label: t('正在校验生成的用例质量'), stepIndex: 2 },
    sandbox_execution: { label: t('正在沙箱中试运行用例'), stepIndex: 2 },
    saving_cases: { label: t('正在保存用例'), stepIndex: lastIndex },
    generating_business_flows: { label: t('正在分析并生成业务流'), stepIndex: 1 },
    saving_business_flows: { label: t('正在保存业务流'), stepIndex: lastIndex },
    generating_endpoint_schemas: { label: t('正在结合源码补全接口模型'), stepIndex: 1 },
    saving_endpoint_schemas: { label: t('正在保存接口模型'), stepIndex: lastIndex },
    generating_test_suites: { label: t('正在生成测试套件'), stepIndex: 1 },
    saving_test_suites: { label: t('正在保存测试套件'), stepIndex: lastIndex },
    generating_test_data_sets: { label: t('正在生成测试数据'), stepIndex: 1 },
    saving_test_data_sets: { label: t('正在保存测试数据'), stepIndex: lastIndex },
    loading_data_requirements: { label: t('正在读取数据需求'), stepIndex: 0 },
    generating_data_fixtures: { label: t('正在生成前置造数夹具'), stepIndex: 1 },
    validating_data_fixtures: { label: t('正在校验前置造数夹具'), stepIndex: 2 },
    matching_data_bindings: { label: t('正在匹配数据来源'), stepIndex: 1 },
    analyzing_existing_cases: { label: t('正在分析用例数据依赖'), stepIndex: 1 },
    loading_project_context: { label: t('正在读取项目上下文'), stepIndex: 0 },
    generating_managed_environment: { label: t('正在生成托管环境配置'), stepIndex: 1 },
    validating_managed_environment: { label: t('正在校验托管环境配置'), stepIndex: 2 },
    saving_managed_environment: { label: t('正在保存托管环境'), stepIndex: lastIndex },
    completed: { label: t('已完成'), stepIndex: steps.length },
  };
  const found = mapped[stage];
  if (found) {
    return { ...found, stepIndex: Math.min(found.stepIndex, steps.length), steps };
  }
  return { label: t('正在执行...'), stepIndex: fallbackIndex, steps };
}

export type GenerationStepState = 'done' | 'active' | 'pending' | 'error' | 'cancelled';

export function generationStepState(
  task: GenerationTask,
  index: number,
  activeIndex: number,
): GenerationStepState {
  if (task.status === 'succeeded' || index < activeIndex) return 'done';
  if (index > activeIndex) return 'pending';
  if (task.status === 'failed') return 'error';
  if (task.status === 'cancelled') return 'cancelled';
  return 'active';
}

export function displayGenerationError(error: string | null | undefined, t: Translate): string {
  if (!error) return t('任务执行失败，未返回具体失败原因');
  const cleaned = error
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || error;
}

export function taskResultSummary(record: GenerationTask, t: Translate): string {
  if (record.status === 'pending') {
    if (/^(retrying|resuming) /.test(record.stage)) {
      return resolveGenerationStage(record, t).label;
    }
    return t('等待执行');
  }
  if (record.status === 'running') return record.stage || t('执行中');
  if (record.status === 'cancelled') return t('任务已取消');
  if (record.status === 'failed') return displayGenerationError(record.error, t);
  const result = record.result ?? {};
  if (record.type === 'test_plan' && result.planId) {
    const riskLevel = result.riskLevel ? String(result.riskLevel) : '';
    return t('计划已生成（{riskLevel}）', {
      riskLevel: riskLevel ? enumLabel('riskLevel', riskLevel, t) : '-',
    });
  }
  if (record.type === 'api_cases') {
    const coverage = (result.coverage ?? {}) as Record<string, unknown>;
    const targetCells = Number(coverage.targetCells ?? 0);
    const endpointTotal = Number(coverage.endpointTotal ?? 0);
    const endpointCovered = Number(coverage.endpointCovered ?? 0);
    const endpointApproved = Number(coverage.endpointApproved ?? endpointCovered);
    const needsReview = Number(result.needsReviewCount ?? coverage.reviewCells ?? 0);
    if (targetCells > 0) {
      const approvedCells = Number(coverage.approvedCells ?? coverage.coveredCells ?? 0);
      const draftCells = Number(coverage.draftCells ?? 0);
      const reviewCells = Number(coverage.reviewCells ?? needsReview);
      const gapCells = Number(result.gapCount ?? coverage.gapCells ?? 0);
      return t(
        '已确认覆盖 {endpointApproved}/{endpointTotal} 接口 · 场景 {approvedCells}/{targetCells} · 草稿 {draftCells} · 建议复核 {reviewCells} · 待补齐 {gapCells}',
        {
          endpointApproved,
          endpointTotal,
          approvedCells,
          targetCells,
          draftCells,
          reviewCells,
          gapCells,
        },
      );
    }
    if (endpointTotal > 0) {
      return t(
        '覆盖 {endpointCovered}/{endpointTotal} 接口 · 生成 {generated} · 建议复核 {needsReview}',
        {
          endpointCovered,
          endpointTotal,
          generated: result.generatedCount ?? 0,
          needsReview,
        },
      );
    }
    return t('生成 {generated} / 采纳 {saved} / 建议复核 {needsReview} / 拒绝 {rejected}', {
      generated: result.generatedCount ?? 0,
      saved: result.savedCount ?? 0,
      needsReview,
      rejected: result.rejectedCount ?? 0,
    });
  }
  if (record.type === 'test_suites') {
    return t('生成并保存 {count} 个套件', { count: result.savedCount ?? 0 });
  }
  if (record.type === 'test_data_sets') {
    return t('生成并保存 {count} 个数据集', { count: result.savedCount ?? 0 });
  }
  if (record.type === 'business_flows') {
    return t('分析并生成 {count} 条业务流（模型 v{version}）', {
      count: result.savedCount ?? 0,
      version: result.modelVersion ?? '-',
    });
  }
  if (record.type === 'data_fixtures') {
    const unresolved = Array.isArray(result.unresolved) ? result.unresolved.length : 0;
    return unresolved > 0
      ? t('生成并保存 {count} 个夹具，另有 {unresolved} 项未自动解决', {
          count: result.savedCount ?? 0,
          unresolved,
        })
      : t('生成并保存 {count} 个夹具', { count: result.savedCount ?? 0 });
  }
  if (record.type === 'data_binding_suggestions') {
    return t('发现 {count} 条数据绑定建议', { count: result.count ?? 0 });
  }
  if (record.type === 'case_data_requirements_backfill') {
    return t('分析 {analyzed} 条用例，{count} 条需要补全数据需求', {
      analyzed: result.analyzedCount ?? 0,
      count: result.count ?? 0,
    });
  }
  if (record.type === 'managed_environment') {
    return t('已生成托管环境「{name}」', {
      name: result.environmentName ?? '-',
    });
  }
  if (record.type === 'endpoint_schemas') {
    const updated = Number(result.updatedCount ?? 0);
    const remaining = Number(result.remainingCount ?? 0);
    if (updated > 0) {
      return remaining > 0
        ? t(
            '补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），仍有 {remaining} 个待补全',
            {
              updated,
              version: result.modelVersion ?? '-',
              remaining,
            },
          )
        : t('补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），已全部补全', {
            updated,
            version: result.modelVersion ?? '-',
          });
    }
    return String(result.message ?? t('接口模型已完整'));
  }
  return '-';
}

export function formatGenerationDuration(seconds: number, t: Translate): string {
  if (!Number.isFinite(seconds) || seconds < 1) return t('不到 1 秒');
  if (seconds < 60) return t('{seconds} 秒', { seconds: Math.floor(seconds) });
  return t('{minutes} 分 {seconds} 秒', {
    minutes: Math.floor(seconds / 60),
    seconds: Math.floor(seconds % 60),
  });
}

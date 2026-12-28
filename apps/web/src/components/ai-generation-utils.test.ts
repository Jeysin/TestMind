import { describe, expect, it } from 'vitest';
import { enUS } from '../i18n/messages/en-US';
import type { GenerationTask } from '../services/api';
import {
  filterRelevantGenerationTasks,
  formatGenerationDuration,
  generationStepState,
  generationTaskTitle,
  pickDisplayedGenerationTask,
  resolveGenerationStage,
  taskResultSummary,
} from './ai-generation-utils';

function createTranslator(catalog: Record<string, string> = {}) {
  return (key: string, vars?: Record<string, unknown>) => {
    const template = catalog[key] ?? key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, (_, name: string) =>
      vars[name] === undefined || vars[name] === null ? `{${name}}` : String(vars[name]),
    );
  };
}

const zh = createTranslator();
const en = createTranslator(enUS);

function makeTask(overrides: Partial<GenerationTask>): GenerationTask {
  return {
    id: 'task-1',
    projectId: 'project-1',
    type: 'business_flows',
    status: 'running',
    progress: 35,
    stage: 'generating_business_flows',
    input: {},
    result: {},
    error: null,
    provider: null,
    model: null,
    promptVersion: null,
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}

describe('AI generation progress helpers', () => {
  it('filters tasks by type and plan scope and orders newest first', () => {
    const tasks = [
      makeTask({ id: 'old-plan', type: 'api_cases', input: { planId: 'plan-1' } }),
      makeTask({
        id: 'new-global',
        type: 'api_cases',
        input: {},
        createdAt: '2026-01-02T00:00:00.000Z',
      }),
      makeTask({ id: 'other-plan', type: 'api_cases', input: { planId: 'plan-2' } }),
      makeTask({ id: 'other-type', type: 'test_plan' }),
    ];
    expect(filterRelevantGenerationTasks(tasks, 'api_cases').map((item) => item.id)).toEqual([
      'new-global',
    ]);
    expect(
      filterRelevantGenerationTasks(tasks, 'api_cases', 'plan-1').map((item) => item.id),
    ).toEqual(['old-plan']);
  });

  it('prefers the active task over a newer finished task', () => {
    const active = makeTask({ id: 'active', status: 'running' });
    const finished = makeTask({
      id: 'finished',
      status: 'succeeded',
      createdAt: '2026-01-03T00:00:00.000Z',
    });
    expect(pickDisplayedGenerationTask([finished, active])?.id).toBe('active');
  });

  it('resolves friendly stages and step positions for each task type', () => {
    const flows = resolveGenerationStage(makeTask({}), zh);
    expect(flows.label).toBe('正在分析并生成业务流');
    expect(flows.steps).toEqual(['读取项目上下文', '分析并生成业务流', '保存业务流']);
    expect(flows.stepIndex).toBe(1);

    const revision = resolveGenerationStage(
      makeTask({
        type: 'test_plan',
        input: { planId: 'plan-1' },
        stage: 'revising_test_plan',
        progress: 25,
      }),
      zh,
    );
    expect(revision.steps).toEqual(['读取系统模型', '修订测试计划', '保存修订']);
    expect(revision.label).toBe('正在根据修改意见修订测试计划');
    expect(revision.stepIndex).toBe(1);

    const chunked = resolveGenerationStage(
      makeTask({
        type: 'api_cases',
        stage: 'generated 2/5 endpoints',
        progress: 45,
      }),
      zh,
    );
    expect(chunked.label).toBe('正在生成接口用例（2/5 个接口）');
    expect(chunked.stepIndex).toBe(1);

    const cells = resolveGenerationStage(
      makeTask({
        type: 'api_cases',
        stage: 'generated 12/40 cells',
        progress: 50,
      }),
      zh,
    );
    expect(cells.label).toBe('正在生成接口用例（12/40 个场景）');
    expect(cells.stepIndex).toBe(1);

    const resuming = resolveGenerationStage(
      makeTask({ type: 'api_cases', status: 'pending', stage: 'resuming 2/4', progress: 36 }),
      zh,
    );
    expect(resuming.label).toBe('正在从上次进度恢复（第 2/4 次尝试）');
    const retrying = resolveGenerationStage(
      makeTask({ type: 'api_cases', status: 'pending', stage: 'retrying 3/4', progress: 36 }),
      en,
    );
    expect(retrying.label).toBe('Network or service issue; auto-retrying (3/4)');

    const unknown = resolveGenerationStage(makeTask({ stage: 'brand_new_stage' }), zh);
    expect(unknown.label).toBe('正在执行...');
  });

  it('localizes the progress panel to English', () => {
    const info = resolveGenerationStage(
      makeTask({ status: 'pending', stage: 'queued', progress: 0 }),
      en,
    );
    expect(info.label).toBe('Waiting to run');
    const flows = resolveGenerationStage(makeTask({}), en);
    expect(flows.label).toBe('Analyzing and generating business flows');
    expect(flows.steps).toEqual([
      'Load project context',
      'Analyze and generate business flows',
      'Save business flows',
    ]);
  });

  it('marks completed, active and failed steps consistently', () => {
    const running = makeTask({});
    expect(generationStepState(running, 0, 1)).toBe('done');
    expect(generationStepState(running, 1, 1)).toBe('active');
    expect(generationStepState(running, 2, 1)).toBe('pending');

    const succeeded = makeTask({ status: 'succeeded', progress: 100, stage: 'completed' });
    const succeededInfo = resolveGenerationStage(succeeded, zh);
    expect(succeededInfo.label).toBe('已完成');
    expect(succeededInfo.stepIndex).toBe(succeededInfo.steps.length);
    expect(generationStepState(succeeded, 2, succeededInfo.stepIndex)).toBe('done');

    const failed = makeTask({ status: 'failed', progress: 35, stage: 'failed' });
    const failedInfo = resolveGenerationStage(failed, zh);
    expect(failedInfo.label).toBe('在「分析并生成业务流」阶段失败');
    expect(generationStepState(failed, 1, failedInfo.stepIndex)).toBe('error');
  });

  it('uses action-specific titles for plan revisions and plan cases', () => {
    expect(generationTaskTitle(makeTask({ type: 'test_plan' }), zh)).toBe('生成测试计划');
    expect(
      generationTaskTitle(makeTask({ type: 'test_plan', input: { planId: 'plan-1' } }), zh),
    ).toBe('AI 修改测试计划');
    expect(
      generationTaskTitle(makeTask({ type: 'api_cases', input: { planId: 'plan-1' } }), zh),
    ).toBe('按测试计划生成测试用例');
  });

  it('formats elapsed durations with localized units', () => {
    expect(formatGenerationDuration(0, zh)).toBe('不到 1 秒');
    expect(formatGenerationDuration(12, zh)).toBe('12 秒');
    expect(formatGenerationDuration(75, zh)).toBe('1 分 15 秒');
    expect(formatGenerationDuration(12, en)).toBe('12s');
  });

  it('summarizes completed results with localized risk level', () => {
    const summary = taskResultSummary(
      makeTask({
        type: 'test_plan',
        status: 'succeeded',
        progress: 100,
        result: { planId: 'plan-1', riskLevel: 'high' },
      }),
      zh,
    );
    expect(summary).toBe('计划已生成（高风险）');

    const coverageSummary = taskResultSummary(
      makeTask({
        type: 'api_cases',
        status: 'succeeded',
        progress: 100,
        result: {
          version: 2,
          generatedCount: 20,
          savedCount: 18,
          needsReviewCount: 2,
          gapCount: 4,
          coverage: {
            targetCells: 30,
            coveredCells: 26,
            approvedCells: 18,
            draftCells: 6,
            reviewCells: 2,
            endpointTotal: 10,
            endpointCovered: 9,
            endpointApproved: 8,
          },
        },
      }),
      zh,
    );
    expect(coverageSummary).toBe(
      '已确认覆盖 8/10 接口 · 场景 18/30 · 草稿 6 · 建议复核 2 · 待补齐 4',
    );
  });

  it('titles and summarizes managed environment tasks', () => {
    const task = makeTask({
      type: 'managed_environment',
      status: 'running',
      progress: 40,
      stage: 'generating_managed_environment',
    });
    expect(generationTaskTitle(task, zh)).toBe('AI 生成托管环境');
    const info = resolveGenerationStage(task, zh);
    expect(info.steps).toEqual(['读取项目上下文', '生成托管环境配置', '校验与保存环境']);
    expect(info.label).toBe('正在生成托管环境配置');
    const done = makeTask({
      type: 'managed_environment',
      status: 'succeeded',
      progress: 100,
      result: { environmentName: 'Demo 托管环境' },
    });
    expect(taskResultSummary(done, zh)).toBe('已生成托管环境「Demo 托管环境」');
  });
});

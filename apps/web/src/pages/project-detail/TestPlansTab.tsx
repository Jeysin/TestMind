import { EditOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { defaultPlanPassCriteria } from '@testmind/shared';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import { useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { EllipsisText } from '@/components/EllipsisText';
import { formatDateTime, useI18n } from '@/i18n';
import {
  type EnumOption,
  enumColor,
  enumLabel,
  enumOptions,
  enumTagMeta,
  PLAN_SCENARIO_VALUES,
} from '@/i18n/enums';
import {
  dataFixturesApi,
  dataSetsApi,
  environmentsApi,
  listAllTestCases,
  type PlanCoverageGap,
  type PlanEvaluation,
  type RunReport,
  type RunResult,
  runsApi,
  systemModelApi,
  type TestPlan,
  type TestRun,
  testCasesApi,
  testPlansApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { PlanCaseDrawer } from './PlanCaseDrawer';
import { PlanCoveragePanel } from './PlanCoveragePanel';
import { PlanCriteriaHelp } from './PlanCriteriaHelp';
import { PreflightResultView, usePreflightQuery } from './RunPreflight';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

function scenarioOptionRender(option: { data: unknown }) {
  const data = option.data as EnumOption;
  return (
    <div>
      <div>{data.label}</div>
      {data.description && (
        <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>{data.description}</div>
      )}
    </div>
  );
}

interface PlanFormValues {
  name: string;
  summary?: string;
  riskLevel: TestPlan['riskLevel'];
  approach: string;
  scenarios: string[];
  notesText: string;
  excludedText: string;
  minPassRatePercent: number;
  minCoveragePercent: number;
  maxHighRiskFailures: number;
  endpointsText: string;
  fixtureIds?: string[];
  defaultDataSetId?: string;
}

interface RunFormValues {
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
  name?: string;
}

type FieldEditorKind =
  | 'text'
  | 'textarea'
  | 'lines'
  | 'select'
  | 'multi-select'
  | 'percent'
  | 'number'
  | 'fixtures'
  | 'default-dataset';

type FieldKey =
  | 'name'
  | 'summary'
  | 'riskLevel'
  | 'approach'
  | 'scenarios'
  | 'notes'
  | 'endpoints'
  | 'excluded'
  | 'minPassRate'
  | 'minCoverage'
  | 'maxHighRiskFailures'
  | 'fixtures'
  | 'defaultDataSet';

interface FieldEditorState {
  key: FieldKey;
  title: string;
  kind: FieldEditorKind;
  value: string | number | string[];
  placeholder?: string;
}

function planEvaluationOf(run: TestRun): PlanEvaluation | null {
  return run.stats?.planEvaluation ?? null;
}

function EvaluationTag({ evaluation }: { evaluation: PlanEvaluation | null | undefined }) {
  const { t } = useI18n();
  if (!evaluation) {
    return <Tag>{t('未评估')}</Tag>;
  }
  return evaluation.passed ? (
    <Tag color="green">{t('达标')}</Tag>
  ) : (
    <Tag color="red">{t('未达标')}</Tag>
  );
}

function EvaluationAlert({ evaluation }: { evaluation: PlanEvaluation | null | undefined }) {
  const { t } = useI18n();
  if (!evaluation) return null;
  if (evaluation.passed) {
    return (
      <Alert
        type="success"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('计划达标：已满足全部通过标准')}
        description={
          <Space wrap size={4}>
            <Tag color="green">
              {t('通过率 {value}%', { value: Math.round(evaluation.metrics.passRate * 100) })}
            </Tag>
            <Tag color="green">
              {t('覆盖率 {value}%', {
                value: Math.round(evaluation.metrics.coverageRatio * 100),
              })}
            </Tag>
            <Tag color="green">
              {t('高风险失败 {count}', { count: evaluation.metrics.highRiskFailures })}
            </Tag>
          </Space>
        }
      />
    );
  }
  return (
    <Alert
      type="error"
      showIcon
      style={{ marginBottom: 12 }}
      message={t('计划未达标')}
      description={
        <div>
          <Space wrap size={4} style={{ marginBottom: 6 }}>
            <Tag color="red">
              {t('通过率 {value}%', { value: Math.round(evaluation.metrics.passRate * 100) })}
            </Tag>
            <Tag color="red">
              {t('覆盖率 {value}%', {
                value: Math.round(evaluation.metrics.coverageRatio * 100),
              })}
            </Tag>
            <Tag color="red">
              {t('高风险失败 {count}', { count: evaluation.metrics.highRiskFailures })}
            </Tag>
            {(evaluation.metrics.blocked ?? 0) > 0 && (
              <Tag color="gold">
                {t('阻塞 {count}', { count: evaluation.metrics.blocked ?? 0 })}
              </Tag>
            )}
          </Space>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {evaluation.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {(evaluation.metrics.blockedCases ?? []).length > 0 && (
            <div style={{ marginTop: 8 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('阻塞用例（未完成验证）')}</div>
              <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--tm-text-secondary)' }}>
                {(evaluation.metrics.blockedCases ?? []).map((item) => (
                  <li key={`${item.caseId}-${item.reason}`}>
                    {item.name}：{item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      }
    />
  );
}

function parseLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function TestPlansTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [creating, setCreating] = useState(false);
  const [detailPlanId, setDetailPlanId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState('basic');
  const [fieldEditor, setFieldEditor] = useState<FieldEditorState | null>(null);
  const [fieldValue, setFieldValue] = useState<string | number | string[]>('');
  const [addCasesPlan, setAddCasesPlan] = useState<TestPlan | null>(null);
  const [addCaseIds, setAddCaseIds] = useState<string[]>([]);
  const [runningPlan, setRunningPlan] = useState<TestPlan | null>(null);
  const [reportRunId, setReportRunId] = useState<string | null>(null);
  const [manualCaseGap, setManualCaseGap] = useState<PlanCoverageGap | null>(null);
  const [gapCaseName, setGapCaseName] = useState('');
  const [gapCaseDescription, setGapCaseDescription] = useState('');
  const [gapCaseRequestText, setGapCaseRequestText] = useState('');
  const [gapCaseAssertionsText, setGapCaseAssertionsText] = useState('');
  const [editingCaseId, setEditingCaseId] = useState<string | null>(null);
  const [approveGatePlan, setApproveGatePlan] = useState<TestPlan | null>(null);
  const [form] = Form.useForm<PlanFormValues>();
  const [runForm] = Form.useForm<RunFormValues>();

  const plansQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans'],
    queryFn: () => testPlansApi.list(projectId),
  });
  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const detailPlanQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans', detailPlanId],
    queryFn: () => testPlansApi.get(projectId, detailPlanId as string),
    enabled: Boolean(detailPlanId),
  });
  const planCasesQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans', detailPlanId, 'cases'],
    queryFn: () => testPlansApi.listCases(projectId, detailPlanId as string),
    enabled: Boolean(detailPlanId),
  });
  const planCoverageQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans', detailPlanId, 'coverage'],
    queryFn: () => testPlansApi.coverage(projectId, detailPlanId as string),
    enabled: Boolean(detailPlanId),
  });
  const planRunsQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans', detailPlanId, 'runs'],
    queryFn: () => testPlansApi.listRuns(projectId, detailPlanId as string),
    enabled: Boolean(detailPlanId),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'queued' || item.status === 'running')
        ? 1500
        : false;
    },
  });
  const allCasesQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', 'all'],
    queryFn: () => listAllTestCases(projectId),
    enabled: Boolean(addCasesPlan),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
  });
  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', 'approved'],
    queryFn: () => dataFixturesApi.list(projectId, { status: 'approved' }),
  });
  const runEnvId = Form.useWatch('environmentId', runForm);
  const runDataSetId = Form.useWatch('dataSetId', runForm);
  const runFixtureIds = Form.useWatch('fixtureIds', runForm);
  const preflightQuery = usePreflightQuery(
    projectId,
    {
      ...(runningPlan ? { planId: runningPlan.id } : {}),
      ...(runEnvId ? { environmentId: runEnvId } : {}),
      ...(runDataSetId ? { dataSetId: runDataSetId } : {}),
      ...(runFixtureIds ? { fixtureIds: runFixtureIds } : {}),
    },
    Boolean(runningPlan && runEnvId && (runningPlan.approvedCaseCount ?? 0) > 0),
  );
  const reportQuery = useQuery({
    queryKey: ['project', projectId, 'runs', reportRunId, 'report'],
    queryFn: () => runsApi.report(projectId, reportRunId as string),
    enabled: Boolean(reportRunId),
    refetchInterval: (query) => {
      const status = query.state.data?.run.status;
      return status === 'queued' || status === 'running' ? 1500 : false;
    },
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-plans'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'endpoint-coverage'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);
  const hasModel = Boolean(modelQuery.data?.model);

  const detailPlan = detailPlanId
    ? (detailPlanQuery.data ??
      plansQuery.data?.items.find((item) => item.id === detailPlanId) ??
      null)
    : null;
  const planCases = planCasesQuery.data?.items ?? [];
  const planRuns = planRunsQuery.data?.items ?? [];
  const planCoverage = planCoverageQuery.data;
  const draftPlanCaseIds = planCases
    .filter((item) => item.status === 'draft')
    .map((item) => item.id);
  const coverageGapCount = planCoverage?.summary.gapCells ?? 0;
  const coverageHasExisting = (planCoverage?.summary.coveredCells ?? 0) > 0;
  const coverageComplete = Boolean(
    planCoverage && planCoverage.summary.targetCells > 0 && planCoverage.summary.gapCells === 0,
  );
  const isTaskActive = (task: (typeof tasks)[number]) =>
    task.status === 'pending' || task.status === 'running';
  const planHasActiveRevision = tasks.some((task) => {
    if (!isTaskActive(task) || task.type !== 'test_plan') return false;
    const input = task.input as { planId?: string } | undefined;
    return input?.planId === detailPlanId;
  });

  const createMutation = useMutation({
    mutationFn: (values: PlanFormValues) =>
      testPlansApi.create(projectId, {
        name: values.name,
        summary: values.summary ?? '',
        riskLevel: values.riskLevel,
        strategy: {
          approach: values.approach,
          scenarios: values.scenarios ?? [],
          notes: parseLines(values.notesText),
        },
        passCriteria: {
          minPassRate: values.minPassRatePercent / 100,
          minCoverage: values.minCoveragePercent / 100,
          maxHighRiskFailures: values.maxHighRiskFailures,
        },
        scope: {
          endpoints: parseLines(values.endpointsText),
          excluded: parseLines(values.excludedText),
        },
        fixtureIds: values.fixtureIds ?? [],
        defaultDataSetId: values.defaultDataSetId ?? null,
      }),
    onSuccess: () => {
      message.success(t('测试计划已创建'));
      closeDrawer();
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const updateFieldMutation = useMutation({
    mutationFn: ({
      planId,
      patch,
    }: {
      planId: string;
      patch: Parameters<typeof testPlansApi.update>[2];
    }) => testPlansApi.update(projectId, planId, patch),
    onSuccess: () => {
      message.success(t('字段已更新'));
      setFieldEditor(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ planId, action }: { planId: string; action: 'approve' | 'archive' }) =>
      action === 'approve'
        ? testPlansApi.approve(projectId, planId)
        : testPlansApi.archive(projectId, planId),
    onSuccess: () => {
      message.success(t('测试计划状态已更新'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deletePlanMutation = useMutation({
    mutationFn: (planId: string) => testPlansApi.remove(projectId, planId),
    onSuccess: (_, planId) => {
      message.success(t('测试计划已删除'));
      if (detailPlanId === planId) setDetailPlanId(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const addCasesMutation = useMutation({
    mutationFn: () => {
      if (!addCasesPlan) throw new Error('No test plan selected');
      return testPlansApi.addCases(projectId, addCasesPlan.id, addCaseIds);
    },
    onSuccess: (result) => {
      message.success(t('已关联 {count} 条用例', { count: result.added }));
      setAddCasesPlan(null);
      setAddCaseIds([]);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const linkExistingCasesMutation = useMutation({
    mutationFn: (caseIds: string[]) => {
      if (!detailPlanId) throw new Error(t('缺少测试计划或场景信息'));
      return testPlansApi.addCases(projectId, detailPlanId, caseIds);
    },
    onSuccess: (result) => {
      message.success(t('已关联 {count} 条已有用例', { count: result.added }));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openApprovePlan = (plan: TestPlan) => {
    if ((plan.approvedCaseCount ?? 0) === 0) {
      setApproveGatePlan(plan);
      return;
    }
    statusMutation.mutate({ planId: plan.id, action: 'approve' });
  };

  const removeCaseMutation = useMutation({
    mutationFn: ({ planId, caseId }: { planId: string; caseId: string }) =>
      testPlansApi.removeCase(projectId, planId, caseId),
    onSuccess: () => {
      message.success(t('已从计划中移除用例'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const bulkApprovePlanCasesMutation = useMutation({
    mutationFn: (caseIds: string[]) => testCasesApi.bulkApprove(projectId, caseIds),
    onSuccess: (result) => {
      message.success(t('已确认 {count} 条用例', { count: result.approved }));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const createGapCaseMutation = useMutation({
    mutationFn: async () => {
      if (!manualCaseGap || !detailPlan) {
        throw new Error(t('缺少测试计划或场景信息'));
      }
      let request: Record<string, unknown> = {
        pathParams: {},
        query: {},
        headers: {},
        auth: true,
      };
      if (gapCaseRequestText.trim()) {
        try {
          const parsed = JSON.parse(gapCaseRequestText);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('invalid');
          }
          request = parsed as Record<string, unknown>;
        } catch {
          throw new Error(t('请求配置必须是合法的 JSON 对象'));
        }
      }
      let assertions: Array<Record<string, unknown>> = [];
      if (gapCaseAssertionsText.trim()) {
        try {
          const parsed = JSON.parse(gapCaseAssertionsText);
          if (!Array.isArray(parsed)) throw new Error('invalid');
          assertions = parsed as Array<Record<string, unknown>>;
        } catch {
          throw new Error(t('断言配置必须是合法的 JSON 数组'));
        }
      }
      if (assertions.length === 0) {
        assertions = [
          {
            type: 'status',
            expected:
              manualCaseGap.scenario === 'auth'
                ? 401
                : manualCaseGap.scenario === 'negative' || manualCaseGap.scenario === 'exception'
                  ? 400
                  : manualCaseGap.scenario === 'not_found'
                    ? 404
                    : manualCaseGap.successCode,
          },
        ];
      }
      if (!gapCaseName.trim()) {
        throw new Error(t('请输入用例名称'));
      }
      return testCasesApi.create(projectId, {
        name: gapCaseName.trim(),
        description: gapCaseDescription.trim(),
        method: manualCaseGap.method,
        path: manualCaseGap.path,
        scenario: manualCaseGap.scenario,
        request,
        assertions,
        planId: detailPlan.id,
      });
    },
    onSuccess: () => {
      message.success(t('已新增用例并关联到当前计划'));
      setManualCaseGap(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openManualCaseForGap = (gap: PlanCoverageGap) => {
    const expected =
      gap.scenario === 'auth'
        ? 401
        : gap.scenario === 'negative' || gap.scenario === 'exception'
          ? 400
          : gap.scenario === 'not_found'
            ? 404
            : gap.successCode;
    const pathParams: Record<string, string> = {};
    for (const match of gap.path.matchAll(/\{([^}]+)\}/g)) {
      pathParams[match[1]] = gap.scenario === 'not_found' ? '999999' : '1';
    }
    setGapCaseName(`${enumLabel('scenario', gap.scenario, t)} - ${gap.method} ${gap.path}`);
    setGapCaseDescription(gap.summary ?? '');
    setGapCaseRequestText(
      JSON.stringify(
        {
          pathParams,
          query: {},
          headers: {},
          auth: gap.scenario !== 'auth',
        },
        null,
        2,
      ),
    );
    setGapCaseAssertionsText(JSON.stringify([{ type: 'status', expected }], null, 2));
    setManualCaseGap(gap);
  };

  const handleFillGaps = (cellKeys?: string[]) => {
    if (!detailPlanId) return;
    createTask.mutate({
      type: 'api_cases',
      planId: detailPlanId,
      mode: 'fill_gaps',
      ...(cellKeys && cellKeys.length > 0 ? { cellKeys } : {}),
    });
  };

  const runPlanMutation = useMutation({
    mutationFn: ({ planId, values }: { planId: string; values: RunFormValues }) =>
      testPlansApi.run(projectId, planId, {
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
        ...(values.dataSetId ? { dataSetId: values.dataSetId } : {}),
        ...(values.fixtureIds ? { fixtureIds: values.fixtureIds } : {}),
        ...(values.name ? { name: values.name } : {}),
      }),
    onSuccess: (run) => {
      message.success(
        t('已创建计划执行「{name}」，可在执行记录与测试报告中查看结果', { name: run.name }),
      );
      setRunningPlan(null);
      setDetailTab('runs');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const closeDrawer = () => {
    setCreating(false);
    setDetailPlanId(null);
  };

  const openCreate = () => {
    const defaults = defaultPlanPassCriteria();
    form.resetFields();
    form.setFieldsValue({
      name: '',
      summary: '',
      riskLevel: 'medium',
      approach: t('手工创建'),
      scenarios: [],
      notesText: '',
      excludedText: '',
      minPassRatePercent: Math.round(defaults.minPassRate * 100),
      minCoveragePercent: Math.round(defaults.minCoverage * 100),
      maxHighRiskFailures: defaults.maxHighRiskFailures,
      endpointsText: '',
      fixtureIds: [],
      defaultDataSetId: undefined,
    });
    setDetailPlanId(null);
    setCreating(true);
  };

  const openDetail = (plan: TestPlan) => {
    setCreating(false);
    setDetailPlanId(plan.id);
    setDetailTab('basic');
  };

  const openAddCases = (plan: TestPlan) => {
    setAddCasesPlan(plan);
    setAddCaseIds([]);
  };

  const openRun = (plan: TestPlan) => {
    setRunningPlan(plan);
    runForm.setFieldsValue({
      environmentId: environmentsQuery.data?.items?.[0]?.id,
      dataSetId: plan.defaultDataSetId ?? undefined,
      fixtureIds: plan.fixtureIds ?? [],
      name: '',
    });
  };

  const startFieldEdit = (editor: FieldEditorState) => {
    setFieldEditor(editor);
    setFieldValue(editor.value);
  };

  const saveFieldEdit = () => {
    if (!fieldEditor || !detailPlan) return;
    if (fieldEditor.key === 'scenarios') {
      updateFieldMutation.mutate({
        planId: detailPlan.id,
        patch: {
          strategy: {
            ...detailPlan.strategy,
            scenarios: Array.isArray(fieldValue) ? fieldValue : [],
          },
        },
      });
      return;
    }
    const raw =
      typeof fieldValue === 'number'
        ? fieldValue
        : Array.isArray(fieldValue)
          ? ''
          : fieldValue.trim();
    const text = String(raw);
    let patch: Parameters<typeof testPlansApi.update>[2];
    switch (fieldEditor.key) {
      case 'name':
        if (!text) {
          message.warning(t('请输入计划名称'));
          return;
        }
        patch = { name: text };
        break;
      case 'summary':
        patch = { summary: text };
        break;
      case 'riskLevel':
        patch = { riskLevel: text as TestPlan['riskLevel'] };
        break;
      case 'approach':
        if (!text) {
          message.warning(t('请输入测试策略'));
          return;
        }
        patch = { strategy: { ...detailPlan.strategy, approach: text } };
        break;
      case 'notes':
        patch = { strategy: { ...detailPlan.strategy, notes: parseLines(text) } };
        break;
      case 'endpoints':
        patch = { scope: { ...detailPlan.scope, endpoints: parseLines(text) } };
        break;
      case 'excluded':
        patch = { scope: { ...detailPlan.scope, excluded: parseLines(text) } };
        break;
      case 'minPassRate':
        patch = {
          passCriteria: {
            ...detailPlan.passCriteria,
            minPassRate: Number(raw) / 100,
          },
        };
        break;
      case 'minCoverage':
        patch = {
          passCriteria: {
            ...detailPlan.passCriteria,
            minCoverage: Number(raw) / 100,
          },
        };
        break;
      case 'maxHighRiskFailures':
        patch = {
          passCriteria: {
            ...detailPlan.passCriteria,
            maxHighRiskFailures: Number(raw),
          },
        };
        break;
      case 'fixtures':
        patch = { fixtureIds: Array.isArray(fieldValue) ? fieldValue : [] };
        break;
      case 'defaultDataSet':
        patch = { defaultDataSetId: text || null };
        break;
    }
    updateFieldMutation.mutate({ planId: detailPlan.id, patch });
  };

  const existingPlanCaseIds = new Set(planCases.map((item) => item.id));
  const selectableCases = (allCasesQuery.data ?? []).filter(
    (item) => !existingPlanCaseIds.has(item.id),
  );
  const environments = environmentsQuery.data?.items ?? [];
  const dataSets = dataSetsQuery.data?.items ?? [];
  const approvedFixtures = fixturesQuery.data?.items ?? [];
  const dataSetNameById = new Map(dataSets.map((item) => [item.id, item.name]));
  const report: RunReport | undefined = reportQuery.data;
  const runTargetPlan =
    runningPlan && detailPlan && detailPlan.id === runningPlan.id ? detailPlan : runningPlan;
  const riskOptions = enumOptions('riskLevel', t);
  const createScenarioOptions = enumOptions('scenario', t, { values: PLAN_SCENARIO_VALUES });
  const editScenarioOptions = enumOptions('scenario', t, {
    values: PLAN_SCENARIO_VALUES,
    includeUnknown: detailPlan?.strategy.scenarios ?? [],
  });

  const renderScenarioTags = (scenarios: string[] | undefined) => {
    if (!scenarios || scenarios.length === 0) return '-';
    return (
      <Space size={4} wrap>
        {scenarios.map((scenario) => (
          <Tag key={scenario} color={enumColor('scenario', scenario)}>
            {enumLabel('scenario', scenario, t)}
          </Tag>
        ))}
      </Space>
    );
  };

  const editButton = (editor: FieldEditorState) =>
    canEdit ? (
      <Tooltip title={t('编辑')}>
        <Button
          type="text"
          size="small"
          icon={<EditOutlined />}
          aria-label={t('编辑')}
          onClick={() => startFieldEdit(editor)}
        />
      </Tooltip>
    ) : null;

  const fieldLabel = (label: string, editor: FieldEditorState) => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <span>{label}</span>
      {editButton(editor)}
    </div>
  );

  const renderScopeGapAlert = (plan: TestPlan | null) => {
    const gaps = plan?.uncoveredScopeEndpoints ?? [];
    if (!plan || gaps.length === 0) return null;
    const coverageTarget = Math.round((plan.passCriteria?.minCoverage ?? 0) * 100);
    return (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('计划范围内仍有 {count} 个接口没有已确认用例', { count: gaps.length })}
        description={
          <div>
            <div
              style={{
                maxHeight: 120,
                overflow: 'auto',
                fontFamily: 'monospace',
                marginBottom: 4,
              }}
            >
              {gaps.map((endpoint) => (
                <div key={endpoint}>{endpoint}</div>
              ))}
            </div>
            <div>
              {t(
                '以上接口不会被执行，将影响「最低覆盖率 ≥ {coverage}%」验收标准。建议先在「关联用例」中为这些接口生成或添加并确认为已确认用例。',
                { coverage: coverageTarget },
              )}
            </div>
          </div>
        }
      />
    );
  };

  const renderRunReport = () => {
    if (reportQuery.isLoading || !report) {
      return (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      );
    }
    const passCriteria = report.run.planSnapshot?.passCriteria as
      | { minPassRate?: number; minCoverage?: number; maxHighRiskFailures?: number }
      | undefined;
    return (
      <div>
        <EvaluationAlert evaluation={report.summary.planEvaluation} />
        <Descriptions size="small" column={3} bordered style={{ marginBottom: 12 }}>
          <Descriptions.Item label={t('执行名称')}>{report.run.name}</Descriptions.Item>
          <Descriptions.Item label={t('状态')}>
            {(() => {
              const meta = enumTagMeta('runStatus', report.run.status, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            })()}
          </Descriptions.Item>
          <Descriptions.Item label={t('环境')}>
            {report.run.environmentName ?? '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('通过率')}>
            {Math.round((report.summary.passRate ?? 0) * 100)}%
          </Descriptions.Item>
          <Descriptions.Item label={t('通过 / 失败 / 错误 / 阻塞')}>
            <Tag color="green">{report.summary.passed}</Tag>
            <Tag color="red">{report.summary.failed}</Tag>
            <Tag color="orange">{report.summary.errors}</Tag>
            <Tag color="gold">{report.summary.blocked ?? 0}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('接口覆盖率')}>
            {t('{covered}/{total}（{percent}%）', {
              covered: report.summary.endpointCoverage.covered,
              total: report.summary.endpointCoverage.total,
              percent: Math.round((report.summary.endpointCoverage.ratio ?? 0) * 100),
            })}
          </Descriptions.Item>
          {passCriteria ? (
            <>
              <Descriptions.Item label={t('计划通过标准')} span={3}>
                {t('最低通过率 {passRate} · 最低覆盖率 {coverage} · 高风险最大失败数 {failures}', {
                  passRate: `${Math.round((passCriteria.minPassRate ?? 0) * 100)}%`,
                  coverage: `${Math.round((passCriteria.minCoverage ?? 0) * 100)}%`,
                  failures: passCriteria.maxHighRiskFailures ?? 0,
                })}
              </Descriptions.Item>
              <Descriptions.Item label={t('指标口径')} span={3}>
                <PlanCriteriaHelp />
              </Descriptions.Item>
            </>
          ) : null}
        </Descriptions>
        {(report.summary.blockedReasons ?? []).length > 0 && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('阻塞原因汇总')}
            description={
              <Space wrap>
                {(report.summary.blockedReasons ?? []).map((item) => (
                  <Tag key={item.code} color="gold">
                    {enumLabel('blockedReason', item.code, t)} × {item.count}
                  </Tag>
                ))}
              </Space>
            }
          />
        )}
        <Table<RunResult>
          rowKey="id"
          size="small"
          pagination={{ pageSize: 10 }}
          dataSource={report.results}
          columns={[
            {
              title: t('结果'),
              dataIndex: 'status',
              width: 80,
              render: (value: string) => {
                const meta = enumTagMeta('resultStatus', value, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            {
              title: t('用例'),
              render: (_, record) => (
                <div>
                  <div>
                    <Tag color="blue">{record.method}</Tag>
                    {record.path}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {`${record.caseName} · ${enumLabel('scenario', record.scenario, t)} · v${record.caseVersion}`}
                  </div>
                </div>
              ),
            },
            {
              title: t('耗时'),
              dataIndex: 'durationMs',
              width: 90,
              render: (value: number) => `${value}ms`,
            },
            {
              title: t('失败原因'),
              width: 260,
              render: (_, record) =>
                record.status === 'blocked' && record.blockedReason
                  ? `${enumLabel('blockedReason', record.blockedReason.code, t)}：${record.blockedReason.message}`
                  : (record.error ?? '-'),
            },
          ]}
        />
      </div>
    );
  };

  const renderBasicInfo = () => {
    if (!detailPlan) return null;
    return (
      <Descriptions
        bordered
        column={1}
        size="middle"
        labelStyle={{ width: 170, whiteSpace: 'nowrap' }}
        contentStyle={{ minWidth: 0 }}
      >
        <Descriptions.Item
          label={fieldLabel(t('计划名称'), {
            key: 'name',
            title: t('编辑计划名称'),
            kind: 'text',
            value: detailPlan.name,
          })}
        >
          {detailPlan.name}
        </Descriptions.Item>
        <Descriptions.Item label={t('状态')}>
          <Space wrap>
            {(() => {
              const meta = enumTagMeta('planStatus', detailPlan.status, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            })()}
            <Tag color={(detailPlan.approvedCaseCount ?? 0) > 0 ? 'green' : 'orange'}>
              {t('可执行用例 {count} 条', { count: detailPlan.approvedCaseCount ?? 0 })}
            </Tag>
            {detailPlan.status === 'approved' && (detailPlan.approvedCaseCount ?? 0) === 0 && (
              <Tag color="orange">{t('待确认用例')}</Tag>
            )}
            {canEdit && detailPlan.status !== 'approved' && (
              <Button size="small" onClick={() => openApprovePlan(detailPlan)}>
                {t('确认')}
              </Button>
            )}
            {canEdit && detailPlan.status !== 'archived' && (
              <Button
                size="small"
                onClick={() => statusMutation.mutate({ planId: detailPlan.id, action: 'archive' })}
              >
                {t('归档')}
              </Button>
            )}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('风险等级'), {
            key: 'riskLevel',
            title: t('编辑风险等级'),
            kind: 'select',
            value: detailPlan.riskLevel,
          })}
        >
          {(() => {
            const meta = enumTagMeta('riskLevel', detailPlan.riskLevel, t);
            return <Tag color={meta.color}>{meta.label}</Tag>;
          })()}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('摘要'), {
            key: 'summary',
            title: t('编辑摘要'),
            kind: 'textarea',
            value: detailPlan.summary,
            placeholder: t('输入测试计划摘要'),
          })}
        >
          <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{detailPlan.summary || '-'}</div>
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('测试策略'), {
            key: 'approach',
            title: t('编辑测试策略'),
            kind: 'textarea',
            value: detailPlan.strategy.approach,
            placeholder: t('输入测试策略'),
          })}
        >
          <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
            {detailPlan.strategy.approach}
          </div>
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('覆盖场景类型'), {
            key: 'scenarios',
            title: t('编辑覆盖场景类型'),
            kind: 'multi-select',
            value: detailPlan.strategy.scenarios ?? [],
          })}
        >
          {renderScenarioTags(detailPlan.strategy.scenarios)}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('策略说明'), {
            key: 'notes',
            title: t('编辑策略说明'),
            kind: 'lines',
            value: (detailPlan.strategy.notes ?? []).join('\n'),
            placeholder: t('每行一条说明'),
          })}
        >
          {(detailPlan.strategy.notes ?? []).length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
              {(detailPlan.strategy.notes ?? []).map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('覆盖接口'), {
            key: 'endpoints',
            title: t('编辑覆盖接口'),
            kind: 'lines',
            value: (detailPlan.scope.endpoints ?? []).join('\n'),
            placeholder: t('每行一个接口，格式：METHOD /path'),
          })}
        >
          {(detailPlan.scope.endpoints ?? []).length > 0 ? (
            <div
              style={{
                maxHeight: 220,
                overflow: 'auto',
                fontFamily: 'monospace',
                lineHeight: 1.8,
              }}
            >
              {detailPlan.scope.endpoints.map((endpoint) => (
                <div key={endpoint}>{endpoint}</div>
              ))}
            </div>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('排除接口'), {
            key: 'excluded',
            title: t('编辑排除接口'),
            kind: 'lines',
            value: (detailPlan.scope.excluded ?? []).join('\n'),
            placeholder: t('每行一个接口，格式：METHOD /path'),
          })}
        >
          {(detailPlan.scope.excluded ?? []).length > 0 ? (
            <div
              style={{
                maxHeight: 160,
                overflow: 'auto',
                fontFamily: 'monospace',
                lineHeight: 1.8,
              }}
            >
              {detailPlan.scope.excluded.map((endpoint) => (
                <div key={endpoint}>{endpoint}</div>
              ))}
            </div>
          ) : (
            '-'
          )}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('最低通过率'), {
            key: 'minPassRate',
            title: t('编辑最低通过率'),
            kind: 'percent',
            value: Math.round(detailPlan.passCriteria.minPassRate * 100),
          })}
        >
          {Math.round(detailPlan.passCriteria.minPassRate * 100)}%
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('最低覆盖率'), {
            key: 'minCoverage',
            title: t('编辑最低覆盖率'),
            kind: 'percent',
            value: Math.round(detailPlan.passCriteria.minCoverage * 100),
          })}
        >
          {Math.round(detailPlan.passCriteria.minCoverage * 100)}%
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('高风险最大失败数'), {
            key: 'maxHighRiskFailures',
            title: t('编辑高风险最大失败数'),
            kind: 'number',
            value: detailPlan.passCriteria.maxHighRiskFailures,
          })}
        >
          {detailPlan.passCriteria.maxHighRiskFailures}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('默认数据集'), {
            key: 'defaultDataSet',
            title: t('编辑默认数据集'),
            kind: 'default-dataset',
            value: detailPlan.defaultDataSetId ?? '',
          })}
        >
          {detailPlan.defaultDataSetId
            ? (dataSetNameById.get(detailPlan.defaultDataSetId) ?? detailPlan.defaultDataSetId)
            : '-'}
        </Descriptions.Item>
        <Descriptions.Item
          label={fieldLabel(t('前置造数夹具'), {
            key: 'fixtures',
            title: t('编辑前置造数夹具'),
            kind: 'fixtures',
            value: detailPlan.fixtureIds ?? [],
          })}
        >
          {(detailPlan.fixtureIds ?? []).length === 0 ? (
            '-'
          ) : (
            <Space wrap size={4}>
              {(detailPlan.fixtureIds ?? []).map((fixtureId) => {
                const fixture = approvedFixtures.find((item) => item.id === fixtureId);
                return (
                  <Tag key={fixtureId} color="purple">
                    {fixture?.name ?? t('夹具 {id}', { id: fixtureId.slice(0, 8) })}
                  </Tag>
                );
              })}
            </Space>
          )}
        </Descriptions.Item>
        <Descriptions.Item label={t('指标口径')}>
          <PlanCriteriaHelp />
        </Descriptions.Item>
        <Descriptions.Item label={t('创建时间')}>
          {formatDateTime(detailPlan.createdAt)}
        </Descriptions.Item>
        <Descriptions.Item label={t('更新时间')}>
          {formatDateTime(detailPlan.updatedAt)}
        </Descriptions.Item>
      </Descriptions>
    );
  };

  const renderCreateForm = () => (
    <Form
      form={form}
      layout="vertical"
      requiredMark={false}
      onFinish={(values) => createMutation.mutate(values)}
    >
      <Form.Item
        label={t('计划名称')}
        name="name"
        rules={[{ required: true, message: t('请输入名称') }]}
      >
        <Input maxLength={200} />
      </Form.Item>
      <Form.Item label={t('摘要')} name="summary">
        <Input.TextArea autoSize={{ minRows: 3, maxRows: 8 }} />
      </Form.Item>
      <Space size={16} wrap style={{ width: '100%' }}>
        <Form.Item label={t('风险等级')} name="riskLevel" rules={[{ required: true }]}>
          <Select style={{ width: 140 }} options={riskOptions} />
        </Form.Item>
        <Form.Item label={t('最低通过率')} name="minPassRatePercent">
          <InputNumber min={0} max={100} step={5} addonAfter="%" />
        </Form.Item>
        <Form.Item label={t('最低覆盖率')} name="minCoveragePercent">
          <InputNumber min={0} max={100} step={5} addonAfter="%" />
        </Form.Item>
        <Form.Item label={t('高风险最大失败数')} name="maxHighRiskFailures">
          <InputNumber min={0} />
        </Form.Item>
      </Space>
      <PlanCriteriaHelp style={{ marginBottom: 12 }} />
      <Form.Item label={t('测试策略')} name="approach" rules={[{ required: true }]}>
        <Input.TextArea autoSize={{ minRows: 3, maxRows: 8 }} />
      </Form.Item>
      <Form.Item
        label={t('覆盖场景类型')}
        name="scenarios"
        extra={t(
          '选择测试计划需要覆盖的场景类型（测试维度），用于生成用例、去重与筛选；不是业务流程或自由描述。',
        )}
      >
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder={t('请选择要覆盖的场景类型')}
          options={createScenarioOptions}
          optionRender={scenarioOptionRender}
        />
      </Form.Item>
      <Form.Item label={t('策略说明（每行一条）')} name="notesText">
        <Input.TextArea
          autoSize={{ minRows: 3, maxRows: 10 }}
          placeholder={t('可选：补充测试策略注意事项')}
        />
      </Form.Item>
      <Form.Item label={t('覆盖接口（每行一个，METHOD /path）')} name="endpointsText">
        <Input.TextArea
          autoSize={{ minRows: 6, maxRows: 16 }}
          placeholder={t('例如：GET /api/todos')}
        />
      </Form.Item>
      <Form.Item label={t('排除接口（每行一个，METHOD /path）')} name="excludedText">
        <Input.TextArea
          autoSize={{ minRows: 4, maxRows: 12 }}
          placeholder={t('可选：不纳入本次测试计划的接口')}
        />
      </Form.Item>
      <Form.Item label={t('默认数据集（可选）')} name="defaultDataSetId">
        <Select
          allowClear
          style={{ width: '100%' }}
          placeholder={t('计划执行时默认使用的数据集')}
          options={dataSets.map((item) => ({
            value: item.id,
            label: t('{name}（{count} 行）', { name: item.name, count: item.rows.length }),
          }))}
        />
      </Form.Item>
      <Form.Item label={t('前置造数夹具（可选，仅已批准夹具）')} name="fixtureIds">
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder={t('计划执行时自动执行 Setup / Teardown 的夹具')}
          loading={fixturesQuery.isLoading}
          options={approvedFixtures.map((fixture) => ({
            value: fixture.id,
            label:
              (fixture.provides ?? []).length > 0
                ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                : fixture.name,
          }))}
        />
      </Form.Item>
    </Form>
  );

  return (
    <div>
      <Space wrap style={{ marginBottom: 16 }}>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建测试计划')}
        </Button>
        <AiGenerateButton
          projectId={projectId}
          label={t('AI 生成测试计划')}
          title={t('AI 生成测试计划')}
          description={t(
            'AI 将基于当前系统模型生成风险驱动的接口测试计划；你可以补充关注重点或约束。',
          )}
          disabled={!canEdit || !hasModel || hasActiveTask}
          loading={createTask.isPending}
          onGenerate={(prompt, locale) =>
            createTask.mutate({
              type: 'test_plan',
              ...(prompt ? { prompt } : {}),
              ...(locale ? { locale } : {}),
            })
          }
        />
        {!hasModel && (
          <Tag>{t('请先在「接口列表」中扫描 Git 仓库 / 导入 OpenAPI / 手工新建接口')}</Tag>
        )}
        {hasActiveTask && <Tag color="processing">{t('生成中...')}</Tag>}
      </Space>
      <AiGenerationProgress projectId={projectId} tasks={tasks} type="test_plan" />
      <Table<TestPlan>
        rowKey="id"
        loading={plansQuery.isLoading}
        dataSource={plansQuery.data?.items ?? []}
        pagination={false}
        scroll={{ x: 1380 }}
        columns={[
          {
            title: t('计划名称'),
            dataIndex: 'name',
            width: 300,
            render: (value: string, record) => (
              <Tooltip title={value}>
                <Button
                  type="link"
                  style={{
                    paddingInline: 0,
                    maxWidth: '100%',
                    height: 'auto',
                    textAlign: 'left',
                  }}
                  onClick={() => openDetail(record)}
                >
                  <span
                    style={{
                      display: 'block',
                      maxWidth: '100%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {value}
                  </span>
                </Button>
              </Tooltip>
            ),
          },
          {
            title: t('风险等级'),
            dataIndex: 'riskLevel',
            width: 100,
            render: (value: string) => {
              const meta = enumTagMeta('riskLevel', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('覆盖场景类型'),
            width: 240,
            render: (_, record) => renderScenarioTags(record.strategy.scenarios),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 90,
            render: (value: string) => {
              const meta = enumTagMeta('planStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('关联用例'),
            width: 150,
            render: (_, record) => (
              <Space size={4} wrap>
                <Tag color="geekblue">{t('{count} 条', { count: record.caseCount ?? 0 })}</Tag>
                <Tooltip title={t('仅已确认用例会被计划执行')}>
                  <Tag color={(record.approvedCaseCount ?? 0) > 0 ? 'green' : 'orange'}>
                    {t('可执行 {count}', { count: record.approvedCaseCount ?? 0 })}
                  </Tag>
                </Tooltip>
                {record.status === 'approved' && (record.approvedCaseCount ?? 0) === 0 && (
                  <Tag color="orange">{t('待确认用例')}</Tag>
                )}
              </Space>
            ),
          },
          {
            title: t('覆盖接口'),
            width: 90,
            render: (_, record) => record.scope.endpoints?.length ?? 0,
          },
          {
            title: t('摘要'),
            dataIndex: 'summary',
            width: 260,
            render: (value: string) => (
              <EllipsisText title={value || '-'}>{value || '-'}</EllipsisText>
            ),
          },
          {
            title: t('操作'),
            width: 200,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button type="link" size="small" onClick={() => openDetail(record)}>
                  {t('详情')}
                </Button>
                {record.status !== 'approved' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => openApprovePlan(record)}
                  >
                    {t('确认')}
                  </Button>
                )}
                {record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ planId: record.id, action: 'archive' })}
                  >
                    {t('归档')}
                  </Button>
                )}
                {canEdit && (
                  <Popconfirm
                    title={t('确定删除该测试计划？关联关系会一并清理，历史执行记录仍保留。')}
                    onConfirm={() => deletePlanMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      {t('删除')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Drawer
        open={creating || Boolean(detailPlanId)}
        onClose={closeDrawer}
        width={980}
        title={
          creating ? (
            t('新建测试计划')
          ) : detailPlan ? (
            <Space wrap size={8}>
              <EllipsisText title={detailPlan.name} style={{ maxWidth: 420 }}>
                {detailPlan.name}
              </EllipsisText>
              {(() => {
                const meta = enumTagMeta('riskLevel', detailPlan.riskLevel, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              })()}
              {(() => {
                const meta = enumTagMeta('planStatus', detailPlan.status, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              })()}
              {detailPlan.status === 'approved' && (detailPlan.approvedCaseCount ?? 0) === 0 && (
                <Tag color="orange">{t('待确认用例')}</Tag>
              )}
            </Space>
          ) : (
            t('测试计划详情')
          )
        }
        extra={
          !creating && detailPlan ? (
            <Space wrap>
              <AiGenerateButton
                projectId={projectId}
                label={t('AI 修改计划')}
                title={t('AI 修改测试计划')}
                description={t(
                  '告诉 AI 你希望如何调整计划「{name}」，例如修改覆盖范围、策略、说明或通过标准。AI 会返回修改后的完整计划内容。',
                  { name: detailPlan.name },
                )}
                placeholder={t(
                  '例如：把覆盖范围缩小到会员卡开卡与充值接口，补充边界与鉴权场景，并在策略说明中强调写后回读校验',
                )}
                requirePrompt
                disabled={!canEdit || !hasModel || hasActiveTask || planHasActiveRevision}
                loading={createTask.isPending}
                buttonType="default"
                onGenerate={(prompt, locale) =>
                  createTask.mutate({
                    type: 'test_plan',
                    planId: detailPlan.id,
                    ...(prompt ? { prompt } : {}),
                    ...(locale ? { locale } : {}),
                  })
                }
              />
              <Button type="primary" disabled={!canEdit} onClick={() => openRun(detailPlan)}>
                {t('执行测试计划')}
              </Button>
            </Space>
          ) : null
        }
        footer={
          creating ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button onClick={closeDrawer}>{t('取消')}</Button>
              <Button
                type="primary"
                loading={createMutation.isPending}
                disabled={!canEdit}
                onClick={() => form.submit()}
              >
                {t('创建测试计划')}
              </Button>
            </div>
          ) : undefined
        }
        destroyOnHidden
      >
        {creating ? (
          renderCreateForm()
        ) : !detailPlan ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <AiGenerationProgress
              projectId={projectId}
              tasks={tasks}
              type="test_plan"
              planId={detailPlan.id}
            />
            <Tabs
              activeKey={detailTab}
              onChange={setDetailTab}
              items={[
                {
                  key: 'basic',
                  label: t('基本信息'),
                  children: renderBasicInfo(),
                },
                {
                  key: 'cases',
                  label: t('关联用例'),
                  children: (
                    <div>
                      <AiGenerationProgress
                        projectId={projectId}
                        tasks={tasks}
                        type="api_cases"
                        planId={detailPlan.id}
                      />
                      {planCoverage ? (
                        <PlanCoveragePanel
                          coverage={planCoverage}
                          planCases={planCases}
                          planStatus={detailPlan.status}
                          approvedCaseCount={detailPlan.approvedCaseCount ?? 0}
                          canEdit={canEdit}
                          hasModel={hasModel}
                          hasActiveTask={hasActiveTask}
                          creatingTask={createTask.isPending}
                          draftCaseIds={draftPlanCaseIds}
                          bulkApproving={bulkApprovePlanCasesMutation.isPending}
                          addingCases={linkExistingCasesMutation.isPending}
                          extraActions={
                            <>
                              <AiGenerateButton
                                projectId={projectId}
                                label={
                                  coverageComplete
                                    ? t('所有场景已覆盖')
                                    : coverageHasExisting && coverageGapCount > 0
                                      ? t('AI 补齐缺失场景（{count}）', {
                                          count: coverageGapCount,
                                        })
                                      : t('AI 生成测试用例')
                                }
                                title={
                                  coverageHasExisting
                                    ? t('按测试计划补齐测试用例')
                                    : t('按测试计划生成测试用例')
                                }
                                description={t(
                                  'AI 将依据计划「{name}」的覆盖范围、策略、风险与通过标准，按「接口 × 场景」覆盖矩阵只生成缺失场景；已覆盖的场景自动复用，有效用例保存为草稿待确认。',
                                  { name: detailPlan.name },
                                )}
                                disabled={
                                  !canEdit || !hasModel || hasActiveTask || coverageComplete
                                }
                                loading={createTask.isPending}
                                buttonType="primary"
                                size="small"
                                onGenerate={(prompt, locale) =>
                                  createTask.mutate({
                                    type: 'api_cases',
                                    planId: detailPlan.id,
                                    mode: 'fill_gaps',
                                    ...(prompt ? { prompt } : {}),
                                    ...(locale ? { locale } : {}),
                                  })
                                }
                              />
                              {!hasModel && <Tag>{t('请先维护系统模型与接口')}</Tag>}
                            </>
                          }
                          onFillGaps={handleFillGaps}
                          onManualAdd={openManualCaseForGap}
                          onAddExistingCases={(caseIds) =>
                            linkExistingCasesMutation.mutate(caseIds)
                          }
                          onOpenAddCases={() => openAddCases(detailPlan)}
                          onOpenCase={(caseId) => setEditingCaseId(caseId)}
                          onApproveCases={(caseIds) => bulkApprovePlanCasesMutation.mutate(caseIds)}
                          onRemoveCase={(caseId) =>
                            removeCaseMutation.mutate({ planId: detailPlan.id, caseId })
                          }
                          onBulkApprove={() =>
                            bulkApprovePlanCasesMutation.mutate(draftPlanCaseIds)
                          }
                        />
                      ) : (
                        <div style={{ padding: 24, textAlign: 'center' }}>
                          <Spin />
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'runs',
                  label: t('执行记录'),
                  children: (
                    <div>
                      <Space wrap style={{ marginBottom: 12 }}>
                        <span style={{ color: 'var(--tm-text-tertiary)', fontSize: 12 }}>
                          {t('仅执行计划下已确认的用例；每次执行都会生成可追溯记录与报告')}
                        </span>
                        {(detailPlan.approvedCaseCount ?? 0) === 0 && (
                          <Tag color="orange">{t('暂无可执行的已确认用例')}</Tag>
                        )}
                      </Space>
                      <Table<TestRun>
                        rowKey="id"
                        size="small"
                        loading={planRunsQuery.isLoading}
                        dataSource={planRuns}
                        pagination={{ pageSize: 10 }}
                        scroll={{ x: 900 }}
                        columns={[
                          {
                            title: t('执行名称'),
                            dataIndex: 'name',
                            width: 240,
                            ellipsis: true,
                          },
                          {
                            title: t('状态'),
                            dataIndex: 'status',
                            width: 100,
                            render: (value: string) => {
                              const meta = enumTagMeta('runStatus', value, t);
                              return <Tag color={meta.color}>{meta.label}</Tag>;
                            },
                          },
                          {
                            title: t('计划达标'),
                            width: 100,
                            render: (_, record) => (
                              <EvaluationTag evaluation={planEvaluationOf(record)} />
                            ),
                          },
                          {
                            title: t('通过率'),
                            width: 90,
                            render: (_, record) =>
                              ['queued', 'running'].includes(record.status)
                                ? '-'
                                : `${Math.round((record.stats?.passRate ?? 0) * 100)}%`,
                          },
                          {
                            title: t('环境'),
                            dataIndex: 'environmentName',
                            width: 120,
                            render: (value: string | null) => value ?? '-',
                          },
                          {
                            title: t('执行时间'),
                            dataIndex: 'createdAt',
                            width: 170,
                            render: (value: string) => formatDateTime(value),
                          },
                          {
                            title: t('操作'),
                            width: 100,
                            render: (_, record) => (
                              <Button
                                type="link"
                                size="small"
                                onClick={() => setReportRunId(record.id)}
                              >
                                {t('查看报告')}
                              </Button>
                            ),
                          },
                        ]}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </div>
        )}
      </Drawer>

      <Modal
        title={fieldEditor?.title}
        open={Boolean(fieldEditor)}
        onCancel={() => setFieldEditor(null)}
        onOk={saveFieldEdit}
        confirmLoading={updateFieldMutation.isPending}
        width={680}
        destroyOnHidden
      >
        {fieldEditor?.kind === 'textarea' || fieldEditor?.kind === 'lines' ? (
          <Input.TextArea
            autoSize={{ minRows: 6, maxRows: 18 }}
            value={String(fieldValue)}
            onChange={(event) => setFieldValue(event.target.value)}
            placeholder={fieldEditor.placeholder}
          />
        ) : fieldEditor?.kind === 'select' ? (
          <Select
            style={{ width: '100%' }}
            value={String(fieldValue)}
            onChange={(value) => setFieldValue(value)}
            options={riskOptions}
          />
        ) : fieldEditor?.kind === 'multi-select' ? (
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            style={{ width: '100%' }}
            placeholder={t('请选择要覆盖的场景类型')}
            value={Array.isArray(fieldValue) ? fieldValue : []}
            onChange={(value) => setFieldValue(value)}
            options={editScenarioOptions}
            optionRender={scenarioOptionRender}
          />
        ) : fieldEditor?.kind === 'fixtures' ? (
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            style={{ width: '100%' }}
            placeholder={t('选择已批准的数据夹具')}
            loading={fixturesQuery.isLoading}
            value={Array.isArray(fieldValue) ? fieldValue : []}
            onChange={(value) => setFieldValue(value)}
            options={approvedFixtures.map((fixture) => ({
              value: fixture.id,
              label:
                (fixture.provides ?? []).length > 0
                  ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                  : fixture.name,
            }))}
          />
        ) : fieldEditor?.kind === 'default-dataset' ? (
          <Select
            allowClear
            style={{ width: '100%' }}
            placeholder={t('选择默认数据集')}
            loading={dataSetsQuery.isLoading}
            value={fieldValue ? String(fieldValue) : undefined}
            onChange={(value) => setFieldValue(value ?? '')}
            options={dataSets.map((item) => ({
              value: item.id,
              label: t('{name}（{count} 行）', { name: item.name, count: item.rows.length }),
            }))}
          />
        ) : fieldEditor?.kind === 'percent' ? (
          <InputNumber
            style={{ width: 220 }}
            min={0}
            max={100}
            step={5}
            addonAfter="%"
            value={Number(fieldValue)}
            onChange={(value) => setFieldValue(value ?? 0)}
          />
        ) : fieldEditor?.kind === 'number' ? (
          <InputNumber
            style={{ width: 220 }}
            min={0}
            value={Number(fieldValue)}
            onChange={(value) => setFieldValue(value ?? 0)}
          />
        ) : (
          <Input
            value={String(fieldValue)}
            onChange={(event) => setFieldValue(event.target.value)}
            placeholder={fieldEditor?.placeholder}
            maxLength={200}
          />
        )}
        {(fieldEditor?.kind === 'lines' || fieldEditor?.kind === 'textarea') && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
            {fieldEditor.kind === 'lines'
              ? t('每行一项，保存时会自动去除首尾空白并忽略空行。')
              : t('支持多行文本。')}
          </div>
        )}
        {fieldEditor?.kind === 'multi-select' && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
            {t(
              '选择测试计划需要覆盖的场景类型（测试维度），用于生成用例、去重与筛选；不是业务流程或自由描述。',
            )}
          </div>
        )}
      </Modal>

      <Modal
        title={t('添加用例 — {name}', { name: addCasesPlan?.name ?? '' })}
        open={Boolean(addCasesPlan)}
        onCancel={() => {
          setAddCasesPlan(null);
          setAddCaseIds([]);
        }}
        onOk={() => addCasesMutation.mutate()}
        confirmLoading={addCasesMutation.isPending}
        okButtonProps={{ disabled: addCaseIds.length === 0 }}
        destroyOnHidden
      >
        <div style={{ marginBottom: 8, color: 'var(--tm-text-secondary)' }}>
          {t('选择要关联到该计划的测试用例（可多选；已在计划中的用例不会重复出现）：')}
        </div>
        <Select
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          style={{ width: '100%' }}
          placeholder={t('选择测试用例')}
          loading={allCasesQuery.isLoading}
          value={addCaseIds}
          onChange={setAddCaseIds}
          options={selectableCases.map((item) => ({
            value: item.id,
            label: `[${enumLabel('caseType', item.type, t)}] ${item.name} · ${enumLabel(
              'caseStatus',
              item.status,
              t,
            )}`,
          }))}
        />
      </Modal>

      <Modal
        title={t('补齐缺失场景 — 人工新增用例')}
        open={Boolean(manualCaseGap)}
        onCancel={() => setManualCaseGap(null)}
        onOk={() => createGapCaseMutation.mutate()}
        confirmLoading={createGapCaseMutation.isPending}
        width={720}
        destroyOnHidden
      >
        {manualCaseGap && (
          <div>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={
                <span>
                  <Tag color="blue">{manualCaseGap.method}</Tag>
                  <span style={{ fontFamily: 'monospace' }}>{manualCaseGap.path}</span>
                  <Tag
                    color={enumColor('scenario', manualCaseGap.scenario)}
                    style={{ marginLeft: 8 }}
                  >
                    {enumLabel('scenario', manualCaseGap.scenario, t)}
                  </Tag>
                </span>
              }
              description={t('保存后用例会自动关联到当前计划，并将该场景标记为待确认覆盖。')}
            />
            <Form layout="vertical" requiredMark={false}>
              <Form.Item label={t('用例名称')} required>
                <Input
                  value={gapCaseName}
                  onChange={(event) => setGapCaseName(event.target.value)}
                  maxLength={300}
                />
              </Form.Item>
              <Form.Item label={t('用例描述')}>
                <Input.TextArea
                  autoSize={{ minRows: 2, maxRows: 4 }}
                  value={gapCaseDescription}
                  onChange={(event) => setGapCaseDescription(event.target.value)}
                />
              </Form.Item>
              <Form.Item label={t('请求配置（JSON）')}>
                <Input.TextArea
                  autoSize={{ minRows: 5, maxRows: 12 }}
                  value={gapCaseRequestText}
                  onChange={(event) => setGapCaseRequestText(event.target.value)}
                  style={{ fontFamily: 'monospace' }}
                />
              </Form.Item>
              <Form.Item label={t('断言配置（JSON 数组）')}>
                <Input.TextArea
                  autoSize={{ minRows: 4, maxRows: 10 }}
                  value={gapCaseAssertionsText}
                  onChange={(event) => setGapCaseAssertionsText(event.target.value)}
                  style={{ fontFamily: 'monospace' }}
                />
              </Form.Item>
            </Form>
          </div>
        )}
      </Modal>

      <Modal
        title={t('执行测试计划 — {name}', { name: runningPlan?.name ?? '' })}
        open={Boolean(runningPlan)}
        onCancel={() => setRunningPlan(null)}
        onOk={() => runForm.submit()}
        okButtonProps={{ disabled: (runningPlan?.approvedCaseCount ?? 0) === 0 }}
        confirmLoading={runPlanMutation.isPending}
        destroyOnHidden
      >
        {(runTargetPlan?.approvedCaseCount ?? 0) === 0 ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('该计划下暂无可执行的已确认用例')}
            description={t(
              '请先在「关联用例」中确认至少一条用例，或通过 AI 生成后采纳；草稿用例不会被执行。',
            )}
          />
        ) : (
          <>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('本次将执行 {count} 条已确认用例', {
                count: runTargetPlan?.approvedCaseCount ?? 0,
              })}
              description={t('执行时会记录用例版本快照，并按计划通过标准自动判定是否达标。')}
            />
            {renderScopeGapAlert(runTargetPlan)}
          </>
        )}
        <Form
          form={runForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) =>
            runningPlan && runPlanMutation.mutate({ planId: runningPlan.id, values })
          }
        >
          <Form.Item label={t('执行名称')} name="name">
            <Input maxLength={200} placeholder={t('可选，默认使用计划名称')} />
          </Form.Item>
          <Form.Item
            label={t('环境')}
            name="environmentId"
            rules={[{ required: true, message: t('请选择运行环境') }]}
          >
            <Select
              loading={environmentsQuery.isLoading}
              placeholder={t('选择环境（需配置 baseUrl）')}
              options={environments.map((item) => ({
                value: item.id,
                label: `${item.name} · ${item.baseUrl || t('未配置 baseUrl')}`,
              }))}
            />
          </Form.Item>
          <Form.Item label={t('数据集（可选）')} name="dataSetId">
            <Select
              allowClear
              placeholder={t('选择数据集后每条用例按数据行迭代执行')}
              options={dataSets.map((item) => ({
                value: item.id,
                label: t('{name}（{count} 行）', { name: item.name, count: item.rows.length }),
              }))}
            />
          </Form.Item>
          <Form.Item label={t('前置造数夹具（可选，仅已批准夹具）')} name="fixtureIds">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('追加本次执行的前置造数夹具（默认继承计划配置）')}
              loading={fixturesQuery.isLoading}
              options={approvedFixtures.map((fixture) => ({
                value: fixture.id,
                label:
                  (fixture.provides ?? []).length > 0
                    ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                    : fixture.name,
              }))}
            />
          </Form.Item>
          <PreflightResultView
            result={preflightQuery.data}
            loading={preflightQuery.isLoading}
            error={preflightQuery.error as Error | null}
          />
        </Form>
      </Modal>

      <Modal
        title={t('计划执行报告 — {name}', { name: report?.run.name ?? '' })}
        open={Boolean(reportRunId)}
        onCancel={() => setReportRunId(null)}
        footer={
          <Space>
            {report?.summary.planEvaluation && !report.summary.planEvaluation.passed && (
              <Button
                onClick={() => {
                  setReportRunId(null);
                  setDetailTab('cases');
                }}
              >
                {t('查看关联用例与覆盖缺口')}
              </Button>
            )}
            <Button onClick={() => setReportRunId(null)}>{t('关闭')}</Button>
          </Space>
        }
        width={1040}
        destroyOnHidden
      >
        {renderRunReport()}
      </Modal>

      <PlanCaseDrawer
        projectId={projectId}
        caseId={editingCaseId}
        canEdit={canEdit}
        onClose={() => setEditingCaseId(null)}
        onChanged={refresh}
      />

      <Modal
        title={t('确认测试计划')}
        open={Boolean(approveGatePlan)}
        onCancel={() => setApproveGatePlan(null)}
        footer={
          <Space>
            <Button onClick={() => setApproveGatePlan(null)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={statusMutation.isPending}
              onClick={() => {
                const target = approveGatePlan;
                setApproveGatePlan(null);
                if (target) statusMutation.mutate({ planId: target.id, action: 'approve' });
              }}
            >
              {t('仍然确认计划')}
            </Button>
          </Space>
        }
        destroyOnHidden
      >
        <Alert
          type="warning"
          showIcon
          message={t('该计划暂无可执行的已确认用例')}
          description={t(
            '当前计划已关联 {cases} 条用例，其中 0 条已确认。计划确认后仍无法执行；建议先确认草稿用例或补充用例，再确认计划。',
            { cases: approveGatePlan?.caseCount ?? 0 },
          )}
        />
      </Modal>
    </div>
  );
}

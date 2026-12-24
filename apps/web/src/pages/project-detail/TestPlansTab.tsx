import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Descriptions,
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
  dataSetsApi,
  environmentsApi,
  listAllTestCases,
  type PlanEvaluation,
  type RunReport,
  type RunResult,
  runsApi,
  systemModelApi,
  type TestCase,
  type TestPlan,
  type TestRun,
  testPlansApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

interface PlanFormValues {
  name: string;
  summary?: string;
  riskLevel: TestPlan['riskLevel'];
  approach: string;
  scenarios: string[];
  notesText: string;
  excludedText: string;
  minPassRate: number;
  minCoverage: number;
  maxHighRiskFailures: number;
  endpointsText: string;
}

interface RunFormValues {
  environmentId?: string;
  dataSetId?: string;
  name?: string;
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
          </Space>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {evaluation.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      }
    />
  );
}

export function TestPlansTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<TestPlan | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [detailPlanId, setDetailPlanId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState('cases');
  const [addCasesPlan, setAddCasesPlan] = useState<TestPlan | null>(null);
  const [addCaseIds, setAddCaseIds] = useState<string[]>([]);
  const [runningPlan, setRunningPlan] = useState<TestPlan | null>(null);
  const [reportRunId, setReportRunId] = useState<string | null>(null);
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
  const planHasActiveGeneration = tasks.some((task) => {
    if (!['pending', 'running'].includes(task.status)) return false;
    if (task.type !== 'api_cases') return false;
    const input = task.input as { planId?: string } | undefined;
    return input?.planId === detailPlanId;
  });

  const saveMutation = useMutation({
    mutationFn: (values: PlanFormValues) => {
      const payload = {
        name: values.name,
        summary: values.summary ?? '',
        riskLevel: values.riskLevel,
        strategy: {
          approach: values.approach,
          scenarios: values.scenarios ?? [],
          notes: values.notesText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
        },
        passCriteria: {
          minPassRate: values.minPassRate,
          minCoverage: values.minCoverage,
          maxHighRiskFailures: values.maxHighRiskFailures,
        },
        scope: {
          endpoints: values.endpointsText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
          excluded: values.excludedText
            .split('\n')
            .map((item) => item.trim())
            .filter(Boolean),
        },
      };
      return editing
        ? testPlansApi.update(projectId, editing.id, payload)
        : testPlansApi.create(projectId, payload);
    },
    onSuccess: () => {
      message.success(editing ? t('测试计划已保存') : t('测试计划已创建'));
      setModalOpen(false);
      setEditing(null);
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

  const removeCaseMutation = useMutation({
    mutationFn: ({ planId, caseId }: { planId: string; caseId: string }) =>
      testPlansApi.removeCase(projectId, planId, caseId),
    onSuccess: () => {
      message.success(t('已从计划中移除用例'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runPlanMutation = useMutation({
    mutationFn: ({ planId, values }: { planId: string; values: RunFormValues }) =>
      testPlansApi.run(projectId, planId, {
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
        ...(values.dataSetId ? { dataSetId: values.dataSetId } : {}),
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

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      name: '',
      summary: '',
      riskLevel: 'medium',
      approach: t('手工创建'),
      scenarios: [],
      notesText: '',
      excludedText: '',
      minPassRate: 1,
      minCoverage: 0.9,
      maxHighRiskFailures: 0,
      endpointsText: '',
    });
    setModalOpen(true);
  };

  const openEdit = (plan: TestPlan) => {
    setEditing(plan);
    form.setFieldsValue({
      name: plan.name,
      summary: plan.summary,
      riskLevel: plan.riskLevel,
      approach: plan.strategy.approach,
      scenarios: plan.strategy.scenarios ?? [],
      notesText: (plan.strategy.notes ?? []).join('\n'),
      excludedText: (plan.scope.excluded ?? []).join('\n'),
      minPassRate: plan.passCriteria.minPassRate,
      minCoverage: plan.passCriteria.minCoverage,
      maxHighRiskFailures: plan.passCriteria.maxHighRiskFailures,
      endpointsText: (plan.scope.endpoints ?? []).join('\n'),
    });
    setModalOpen(true);
  };

  const openDetail = (plan: TestPlan) => {
    setDetailPlanId(plan.id);
    setDetailTab('cases');
  };

  const openAddCases = (plan: TestPlan) => {
    setAddCasesPlan(plan);
    setAddCaseIds([]);
  };

  const openRun = (plan: TestPlan) => {
    setRunningPlan(plan);
    runForm.setFieldsValue({
      environmentId: environmentsQuery.data?.items?.[0]?.id,
      dataSetId: undefined,
      name: '',
    });
  };

  const existingPlanCaseIds = new Set(planCases.map((item) => item.id));
  const selectableCases = (allCasesQuery.data ?? []).filter(
    (item) => !existingPlanCaseIds.has(item.id),
  );
  const environments = environmentsQuery.data?.items ?? [];
  const dataSets = dataSetsQuery.data?.items ?? [];
  const report: RunReport | undefined = reportQuery.data;
  const planScenarioOptions: EnumOption[] = enumOptions('scenario', t, {
    values: PLAN_SCENARIO_VALUES,
    includeUnknown: editing?.strategy.scenarios ?? [],
  });
  const planRiskOptions = enumOptions('riskLevel', t);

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

  const renderRunReport = () => {
    if (reportQuery.isLoading || !report) {
      return (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      );
    }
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
          <Descriptions.Item label={t('通过 / 失败 / 错误')}>
            <Tag color="green">{report.summary.passed}</Tag>
            <Tag color="red">{report.summary.failed}</Tag>
            <Tag color="orange">{report.summary.errors}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('接口覆盖率')}>
            {t('{covered}/{total}（{percent}%）', {
              covered: report.summary.endpointCoverage.covered,
              total: report.summary.endpointCoverage.total,
              percent: Math.round((report.summary.endpointCoverage.ratio ?? 0) * 100),
            })}
          </Descriptions.Item>
          {report.run.planSnapshot?.passCriteria ? (
            <Descriptions.Item label={t('计划通过标准')} span={3}>
              {t('最低通过率 {passRate} · 最低覆盖率 {coverage} · 高风险最大失败数 {failures}', {
                passRate: `${Math.round(
                  ((report.run.planSnapshot.passCriteria as { minPassRate?: number }).minPassRate ??
                    0) * 100,
                )}%`,
                coverage: `${Math.round(
                  ((report.run.planSnapshot.passCriteria as { minCoverage?: number }).minCoverage ??
                    0) * 100,
                )}%`,
                failures:
                  (report.run.planSnapshot.passCriteria as { maxHighRiskFailures?: number })
                    .maxHighRiskFailures ?? 0,
              })}
            </Descriptions.Item>
          ) : null}
        </Descriptions>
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
              render: (_, record) => record.error ?? '-',
            },
          ]}
        />
      </div>
    );
  };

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
      <Table<TestPlan>
        rowKey="id"
        loading={plansQuery.isLoading}
        dataSource={plansQuery.data?.items ?? []}
        pagination={false}
        columns={[
          {
            title: t('计划名称'),
            dataIndex: 'name',
            render: (value: string, record) => (
              <Button type="link" style={{ paddingInline: 0 }} onClick={() => openDetail(record)}>
                {value}
              </Button>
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
            width: 200,
            render: (_, record) => renderScenarioTags(record.strategy.scenarios),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => {
              const meta = enumTagMeta('planStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('关联用例'),
            width: 140,
            render: (_, record) => (
              <Space size={4}>
                <Tag color="geekblue">{t('{count} 条', { count: record.caseCount ?? 0 })}</Tag>
                <Tooltip title={t('仅已确认用例会被计划执行')}>
                  <Tag color="green">
                    {t('可执行 {count}', { count: record.approvedCaseCount ?? 0 })}
                  </Tag>
                </Tooltip>
              </Space>
            ),
          },
          {
            title: t('覆盖接口'),
            width: 90,
            render: (_, record) => record.scope.endpoints?.length ?? 0,
          },
          { title: t('摘要'), dataIndex: 'summary', ellipsis: true },
          {
            title: t('操作'),
            width: 300,
            render: (_, record) => (
              <Space size={0} wrap>
                <Button type="link" size="small" onClick={() => openDetail(record)}>
                  {t('详情')}
                </Button>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  {t('编辑')}
                </Button>
                {record.status !== 'approved' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ planId: record.id, action: 'approve' })}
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

      <Modal
        title={editing ? t('编辑测试计划') : t('新建测试计划')}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label={t('计划名称')}
            name="name"
            rules={[{ required: true, message: t('请输入名称') }]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item label={t('摘要')} name="summary">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item label={t('风险等级')} name="riskLevel" rules={[{ required: true }]}>
              <Select style={{ width: 140 }} options={planRiskOptions} />
            </Form.Item>
            <Form.Item label={t('最低通过率')} name="minPassRate">
              <InputNumber min={0} max={1} step={0.05} />
            </Form.Item>
            <Form.Item label={t('最低覆盖率')} name="minCoverage">
              <InputNumber min={0} max={1} step={0.05} />
            </Form.Item>
            <Form.Item label={t('高风险最大失败数')} name="maxHighRiskFailures">
              <InputNumber min={0} />
            </Form.Item>
          </Space>
          <Form.Item label={t('测试策略')} name="approach" rules={[{ required: true }]}>
            <Input.TextArea rows={2} />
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
              placeholder={t('请选择要覆盖的场景类型')}
              options={planScenarioOptions}
              optionRender={(option) => {
                const data = option.data as EnumOption;
                return (
                  <div>
                    <div>{data.label}</div>
                    {data.description && (
                      <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                        {data.description}
                      </div>
                    )}
                  </div>
                );
              }}
            />
          </Form.Item>
          <Form.Item label={t('策略说明（每行一条）')} name="notesText">
            <Input.TextArea rows={3} placeholder={t('可选：补充测试策略注意事项')} />
          </Form.Item>
          <Form.Item label={t('覆盖接口（每行一个，METHOD /path）')} name="endpointsText">
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item label={t('排除接口（每行一个，METHOD /path）')} name="excludedText">
            <Input.TextArea rows={4} placeholder={t('可选：不纳入本次测试计划的接口')} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('测试计划详情 — {name}', { name: detailPlan?.name ?? '' })}
        open={Boolean(detailPlanId)}
        onCancel={() => setDetailPlanId(null)}
        footer={<Button onClick={() => setDetailPlanId(null)}>{t('关闭')}</Button>}
        width={1100}
        destroyOnHidden
      >
        {!detailPlan ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Descriptions size="small" column={3} bordered style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('名称')}>{detailPlan.name}</Descriptions.Item>
              <Descriptions.Item label={t('状态')}>
                {(() => {
                  const meta = enumTagMeta('planStatus', detailPlan.status, t);
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                })()}
              </Descriptions.Item>
              <Descriptions.Item label={t('风险等级')}>
                {(() => {
                  const meta = enumTagMeta('riskLevel', detailPlan.riskLevel, t);
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                })()}
              </Descriptions.Item>
              <Descriptions.Item label={t('关联用例 / 可执行')}>
                {t('{cases} 条 / {approved} 条', {
                  cases: detailPlan.caseCount ?? planCases.length,
                  approved: detailPlan.approvedCaseCount ?? 0,
                })}
              </Descriptions.Item>
              <Descriptions.Item label={t('覆盖接口')}>
                {detailPlan.scope.endpoints?.length ?? 0}
              </Descriptions.Item>
              <Descriptions.Item label={t('通过标准')}>
                {t('通过率 ≥ {passRate}% · 覆盖率 ≥ {coverage}% · 高风险失败 ≤ {failures}', {
                  passRate: Math.round(detailPlan.passCriteria.minPassRate * 100),
                  coverage: Math.round(detailPlan.passCriteria.minCoverage * 100),
                  failures: detailPlan.passCriteria.maxHighRiskFailures,
                })}
              </Descriptions.Item>
              <Descriptions.Item label={t('测试策略')} span={3}>
                {detailPlan.strategy.approach}
              </Descriptions.Item>
              <Descriptions.Item label={t('覆盖场景类型')} span={3}>
                {renderScenarioTags(detailPlan.strategy.scenarios)}
              </Descriptions.Item>
              <Descriptions.Item label={t('摘要')} span={3}>
                {detailPlan.summary || '-'}
              </Descriptions.Item>
            </Descriptions>

            <Tabs
              activeKey={detailTab}
              onChange={setDetailTab}
              items={[
                {
                  key: 'cases',
                  label: t('关联用例'),
                  children: (
                    <div>
                      <Space wrap style={{ marginBottom: 12 }}>
                        <Button disabled={!canEdit} onClick={() => openAddCases(detailPlan)}>
                          {t('添加已有用例')}
                        </Button>
                        <AiGenerateButton
                          projectId={projectId}
                          label={t('AI 生成测试用例')}
                          title={t('按测试计划生成测试用例')}
                          description={t(
                            'AI 将依据计划「{name}」的覆盖范围、策略、风险与通过标准生成测试用例；有效用例会自动关联到该计划并保持草稿待确认。',
                            { name: detailPlan.name },
                          )}
                          disabled={!canEdit || !hasModel || hasActiveTask}
                          loading={createTask.isPending}
                          buttonType="default"
                          onGenerate={(prompt, locale) =>
                            createTask.mutate({
                              type: 'api_cases',
                              planId: detailPlan.id,
                              ...(prompt ? { prompt } : {}),
                              ...(locale ? { locale } : {}),
                            })
                          }
                        />
                        <Button
                          type="primary"
                          disabled={!canEdit}
                          onClick={() => openRun(detailPlan)}
                        >
                          {t('执行测试计划')}
                        </Button>
                        {planHasActiveGeneration && (
                          <Tag color="processing">{t('该计划正在生成用例...')}</Tag>
                        )}
                        {!hasModel && <Tag>{t('请先维护系统模型与接口')}</Tag>}
                      </Space>
                      <div
                        style={{
                          marginBottom: 10,
                          color: 'var(--tm-text-secondary)',
                          fontSize: 12,
                        }}
                      >
                        {t(
                          'AI 生成与手工新建的用例默认均为草稿，需要确认后才可执行；同一用例可被多个测试计划复用。',
                        )}
                      </div>
                      <Table<TestCase>
                        rowKey="id"
                        size="small"
                        loading={planCasesQuery.isLoading}
                        dataSource={planCases}
                        pagination={{ pageSize: 10 }}
                        columns={[
                          {
                            title: t('类型'),
                            dataIndex: 'type',
                            width: 100,
                            render: (value: string) => {
                              const meta = enumTagMeta('caseType', value, t);
                              return <Tag color={meta.color}>{meta.label}</Tag>;
                            },
                          },
                          {
                            title: t('用例'),
                            render: (_, record) => (
                              <div>
                                <div>{record.name}</div>
                                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                                  {`${
                                    record.type === 'api'
                                      ? `${record.method} ${record.path}`
                                      : record.path || '/'
                                  } · ${enumLabel('scenario', record.scenario, t)} · v${record.version}`}
                                </div>
                              </div>
                            ),
                          },
                          {
                            title: t('状态'),
                            dataIndex: 'status',
                            width: 100,
                            render: (value: string) => {
                              const meta = enumTagMeta('caseStatus', value, t);
                              return <Tag color={meta.color}>{meta.label}</Tag>;
                            },
                          },
                          {
                            title: t('来源'),
                            dataIndex: 'source',
                            width: 90,
                            render: (value: string) => (value === 'human' ? t('手工') : 'AI'),
                          },
                          {
                            title: t('操作'),
                            width: 110,
                            render: (_, record) =>
                              canEdit ? (
                                <Popconfirm
                                  title={t('确定从该计划中移除这条用例？')}
                                  onConfirm={() =>
                                    removeCaseMutation.mutate({
                                      planId: detailPlan.id,
                                      caseId: record.id,
                                    })
                                  }
                                >
                                  <Button type="link" danger size="small">
                                    {t('移除')}
                                  </Button>
                                </Popconfirm>
                              ) : (
                                '-'
                              ),
                          },
                        ]}
                      />
                    </div>
                  ),
                },
                {
                  key: 'runs',
                  label: t('执行记录'),
                  children: (
                    <div>
                      <Space wrap style={{ marginBottom: 12 }}>
                        <Button
                          type="primary"
                          disabled={!canEdit}
                          onClick={() => openRun(detailPlan)}
                        >
                          {t('执行测试计划')}
                        </Button>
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
                        columns={[
                          {
                            title: t('执行名称'),
                            dataIndex: 'name',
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
        title={t('执行测试计划 — {name}', { name: runningPlan?.name ?? '' })}
        open={Boolean(runningPlan)}
        onCancel={() => setRunningPlan(null)}
        onOk={() => runForm.submit()}
        okButtonProps={{ disabled: (runningPlan?.approvedCaseCount ?? 0) === 0 }}
        confirmLoading={runPlanMutation.isPending}
        destroyOnHidden
      >
        {(runningPlan?.approvedCaseCount ?? 0) === 0 ? (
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
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t('本次将执行 {count} 条已确认用例', {
              count: runningPlan?.approvedCaseCount ?? 0,
            })}
            description={t('执行时会记录用例版本快照，并按计划通过标准自动判定是否达标。')}
          />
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
        </Form>
      </Modal>

      <Modal
        title={t('计划执行报告 — {name}', { name: report?.run.name ?? '' })}
        open={Boolean(reportRunId)}
        onCancel={() => setReportRunId(null)}
        footer={<Button onClick={() => setReportRunId(null)}>{t('关闭')}</Button>}
        width={1040}
        destroyOnHidden
      >
        {renderRunReport()}
      </Modal>
    </div>
  );
}

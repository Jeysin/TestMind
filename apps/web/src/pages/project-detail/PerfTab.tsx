import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Popconfirm,
  Row,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { GenerationLanguageSelect } from '@/components/GenerationLanguageSelect';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel } from '@/i18n/enums';
import {
  environmentsApi,
  type PerfBaseline,
  type PerfBaselineMetricComparison,
  type PerfInterpretation,
  type PerfRun,
  type PerfScenario,
  type PerfStage,
  type PerfTemplateInfo,
  type PerfThresholdResult,
  type PerfTimePoint,
  perfApi,
  systemModelApi,
} from '@/services/api';

const SCENARIO_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿（待确认）', color: 'blue' },
  approved: { label: '已确认', color: 'green' },
  archived: { label: '已归档', color: 'default' },
};

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '阈值未达标', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
  error: { label: '执行错误', color: 'volcano' },
};

const BASELINE_STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待确认', color: 'gold' },
  active: { label: '已激活', color: 'green' },
  archived: { label: '已归档', color: 'default' },
};

const COMPARISON_STATUS_META: Record<string, { label: string; color: string }> = {
  no_baseline: { label: '无基线', color: 'default' },
  stable: { label: '持平', color: 'blue' },
  improved: { label: '改善', color: 'green' },
  degraded: { label: '退化', color: 'red' },
};

const VERDICT_META: Record<string, { label: string; color: string }> = {
  degraded: { label: '性能退化', color: 'red' },
  stable: { label: '整体持平', color: 'blue' },
  improved: { label: '性能改善', color: 'green' },
  threshold_failed: { label: '阈值未达标', color: 'orange' },
  no_baseline: { label: '无基线', color: 'default' },
};

const TEMPLATE_LABELS: Record<string, string> = {
  smoke: '冒烟',
  ramp: '阶梯加压',
  peak: '峰值',
  soak: '稳定性',
};

function formatPercent(value: number): string {
  return `${((Number(value) || 0) * 100).toFixed(2)}%`;
}

function formatMetric(value: number, unit: string): string {
  const numeric = Number(value) || 0;
  if (unit === '%') return `${(numeric * 100).toFixed(2)}%`;
  if (unit === 'ms') return `${numeric >= 100 ? Math.round(numeric) : numeric.toFixed(1)}ms`;
  return numeric >= 100 ? String(Math.round(numeric)) : numeric.toFixed(1);
}

function MetricChart({
  title,
  points,
  dataKey,
  color,
  unit,
}: {
  title: string;
  points: PerfTimePoint[];
  dataKey: 'rps' | 'p95Ms' | 'errorRate' | 'vus';
  color: string;
  unit: string;
}) {
  const { t } = useI18n();
  if (!points || points.length === 0) {
    return (
      <Card size="small" title={title}>
        <div
          style={{
            height: 120,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--tm-text-tertiary)',
          }}
        >
          {t('暂无趋势数据')}
        </div>
      </Card>
    );
  }
  const values = points.map((point) => Number(point[dataKey] ?? 0));
  const max = Math.max(...values, 1e-9);
  const width = 460;
  const height = 140;
  const padLeft = 46;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 22;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const step = points.length > 1 ? plotW / (points.length - 1) : 0;
  const coords = values.map(
    (value, index) => [padLeft + index * step, padTop + plotH - (value / max) * plotH] as const,
  );
  const polyline = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const last = values[values.length - 1];
  return (
    <Card
      size="small"
      title={title}
      extra={
        <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {t('最新 {value}', { value: formatMetric(last, unit) })}
        </span>
      }
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 150 }}
        role="img"
        aria-label={title}
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + plotH - ratio * plotH;
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="var(--tm-border-subtle)"
              />
              <text
                x={padLeft - 6}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill="var(--tm-text-tertiary)"
              >
                {formatMetric(max * ratio, unit)}
              </text>
            </g>
          );
        })}
        {points.length > 1 ? (
          <polyline fill="none" stroke={color} strokeWidth="2" points={polyline} />
        ) : (
          <circle cx={coords[0][0]} cy={coords[0][1]} r="3" fill={color} />
        )}
        <text x={padLeft} y={height - 4} fontSize="10" fill="var(--tm-text-tertiary)">
          0s
        </text>
        <text
          x={width - padRight}
          y={height - 4}
          textAnchor="end"
          fontSize="10"
          fill="var(--tm-text-tertiary)"
        >
          {points[points.length - 1].second}s
        </text>
      </svg>
    </Card>
  );
}

interface GenerateFormValues {
  name?: string;
  description?: string;
  template: string;
  targetEndpoints?: string[];
  prompt?: string;
}

interface ScenarioFormValues {
  name: string;
  description?: string;
  template: string;
  targetEndpoints?: string[];
  stagesText: string;
  p95Ms?: number | null;
  p99Ms?: number | null;
  errorRate?: number | null;
  rpsMin?: number | null;
  script?: string;
  regenerateScript?: boolean;
}

interface RunFormValues {
  environmentId?: string;
}

export function PerfTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [generateLocale, setGenerateLocale] = useState<'zh-CN' | 'en-US' | ''>('');
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canDelete = role === 'owner' || role === 'admin';
  const [activeTab, setActiveTab] = useState('scenarios');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [scenarioModalOpen, setScenarioModalOpen] = useState(false);
  const [editingScenario, setEditingScenario] = useState<PerfScenario | null>(null);
  const [runTarget, setRunTarget] = useState<PerfScenario | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [scriptOpen, setScriptOpen] = useState(false);
  const [generateForm] = Form.useForm<GenerateFormValues>();
  const [scenarioForm] = Form.useForm<ScenarioFormValues>();
  const [runForm] = Form.useForm<RunFormValues>();

  const templatesQuery = useQuery({
    queryKey: ['project', projectId, 'perf', 'templates'],
    queryFn: () => perfApi.templates(projectId),
  });
  const scenariosQuery = useQuery({
    queryKey: ['project', projectId, 'perf', 'scenarios'],
    queryFn: () => perfApi.listScenarios(projectId),
  });
  const runsQuery = useQuery({
    queryKey: ['project', projectId, 'perf', 'runs'],
    queryFn: () => perfApi.listRuns(projectId, { pageSize: 50 }),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'queued' || item.status === 'running')
        ? 1500
        : false;
    },
  });
  const baselinesQuery = useQuery({
    queryKey: ['project', projectId, 'perf', 'baselines'],
    queryFn: () => perfApi.listBaselines(projectId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const systemModelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const runDetailQuery = useQuery({
    queryKey: ['project', projectId, 'perf', 'runs', 'detail', selectedRunId],
    queryFn: () => perfApi.getRun(projectId, selectedRunId as string),
    enabled: Boolean(selectedRunId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'running' ? 1500 : false;
    },
  });

  const refreshPerf = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'perf'] });
  };

  const generateMutation = useMutation({
    mutationFn: (values: GenerateFormValues) =>
      perfApi.generateScenario(projectId, {
        ...(values.name?.trim() ? { name: values.name.trim() } : {}),
        ...(values.description ? { description: values.description } : {}),
        template: values.template,
        ...(values.targetEndpoints?.length ? { targetEndpoints: values.targetEndpoints } : {}),
        ...(values.prompt ? { prompt: values.prompt } : {}),
        ...(generateLocale ? { locale: generateLocale } : {}),
      }),
    onSuccess: (scenario) => {
      message.success(
        t('已生成性能场景草稿（v{version}），请确认后运行', { version: scenario.version }),
      );
      setGenerateOpen(false);
      setGenerateLocale('');
      generateForm.resetFields();
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const saveScenarioMutation = useMutation({
    mutationFn: (values: ScenarioFormValues) => {
      let stages: PerfStage[];
      try {
        const parsed = JSON.parse(values.stagesText || '[]') as unknown;
        if (!Array.isArray(parsed)) throw new Error('stages must be an array');
        stages = parsed.map((item) => {
          const record = item as Record<string, unknown>;
          const duration = String(record.duration ?? '');
          const target = Number(record.target);
          if (!duration || !Number.isFinite(target)) {
            throw new Error('invalid stage');
          }
          return { duration, target };
        });
      } catch {
        throw new Error(t('负载阶段必须是 JSON 数组，例如 [{"duration":"10s","target":5}]'));
      }
      const thresholds: Record<string, number> = {};
      if (values.p95Ms !== null && values.p95Ms !== undefined) thresholds.p95Ms = values.p95Ms;
      if (values.p99Ms !== null && values.p99Ms !== undefined) thresholds.p99Ms = values.p99Ms;
      if (values.errorRate !== null && values.errorRate !== undefined) {
        thresholds.errorRate = values.errorRate;
      }
      if (values.rpsMin !== null && values.rpsMin !== undefined) thresholds.rpsMin = values.rpsMin;
      const body = {
        name: values.name,
        description: values.description ?? '',
        template: values.template,
        targetEndpoints: values.targetEndpoints ?? [],
        stages,
        thresholds,
        ...(values.script?.trim() ? { script: values.script } : {}),
        ...(values.regenerateScript ? { regenerateScript: true } : {}),
      };
      return editingScenario
        ? perfApi.updateScenario(projectId, editingScenario.id, body)
        : perfApi.createScenario(projectId, body);
    },
    onSuccess: (scenario) => {
      message.success(t('性能场景已保存（v{version}，状态：草稿）', { version: scenario.version }));
      setScenarioModalOpen(false);
      setEditingScenario(null);
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const approveMutation = useMutation({
    mutationFn: (scenarioId: string) => perfApi.approveScenario(projectId, scenarioId),
    onSuccess: () => {
      message.success(t('场景已确认，可以运行'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const archiveScenarioMutation = useMutation({
    mutationFn: (scenarioId: string) => perfApi.archiveScenario(projectId, scenarioId),
    onSuccess: () => {
      message.success(t('场景已归档'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteScenarioMutation = useMutation({
    mutationFn: (scenarioId: string) => perfApi.deleteScenario(projectId, scenarioId),
    onSuccess: () => {
      message.success(t('场景已删除'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runMutation = useMutation({
    mutationFn: (values: RunFormValues) => {
      if (!runTarget) throw new Error('No scenario selected');
      return perfApi.runScenario(projectId, runTarget.id, {
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
      });
    },
    onSuccess: (run) => {
      message.success(t('已创建性能运行'));
      setRunTarget(null);
      setActiveTab('runs');
      refreshPerf();
      setSelectedRunId(run.id);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const cancelRunMutation = useMutation({
    mutationFn: (runId: string) => perfApi.cancelRun(projectId, runId),
    onSuccess: () => {
      message.success(t('已请求取消性能运行'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const retryRunMutation = useMutation({
    mutationFn: (runId: string) => perfApi.retryRun(projectId, runId),
    onSuccess: (run) => {
      message.success(t('已创建重试运行：{name}', { name: run.name }));
      refreshPerf();
      setSelectedRunId(run.id);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const interpretMutation = useMutation({
    mutationFn: (runId: string) => perfApi.interpretRun(projectId, runId),
    onSuccess: () => {
      message.success(t('AI 解读已更新'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const createBaselineMutation = useMutation({
    mutationFn: (runId: string) => perfApi.createBaseline(projectId, runId, {}),
    onSuccess: () => {
      message.success(t('已创建待确认基线，请在「基线管理」中确认启用'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const activateBaselineMutation = useMutation({
    mutationFn: (baselineId: string) => perfApi.activateBaseline(projectId, baselineId),
    onSuccess: () => {
      message.success(t('基线已激活，后续运行将与该基线对比'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const archiveBaselineMutation = useMutation({
    mutationFn: (baselineId: string) => perfApi.archiveBaseline(projectId, baselineId),
    onSuccess: () => {
      message.success(t('基线已归档'));
      refreshPerf();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const templates: PerfTemplateInfo[] = templatesQuery.data?.items ?? [];
  const scenarios = scenariosQuery.data?.items ?? [];
  const runs = runsQuery.data?.items ?? [];
  const baselines = baselinesQuery.data?.items ?? [];
  const environments = environmentsQuery.data?.items ?? [];
  const endpointOptions = (systemModelQuery.data?.model?.endpoints ?? []).map((endpoint) => ({
    value: `${endpoint.method} ${endpoint.path}`,
    label: `${endpoint.method} ${endpoint.path}`,
  }));

  const openGenerate = () => {
    generateForm.setFieldsValue({
      name: '',
      description: '',
      template: 'ramp',
      targetEndpoints: [],
      prompt: '',
    });
    setGenerateOpen(true);
  };

  const openCreateScenario = () => {
    setEditingScenario(null);
    const ramp = templates.find((item) => item.key === 'ramp');
    scenarioForm.setFieldsValue({
      name: '',
      description: '',
      template: 'ramp',
      targetEndpoints: [],
      stagesText: JSON.stringify(ramp?.stages ?? [{ duration: '10s', target: 5 }], null, 2),
      p95Ms: 500,
      p99Ms: 1000,
      errorRate: 0.01,
      rpsMin: null,
      script: '',
      regenerateScript: false,
    });
    setScenarioModalOpen(true);
  };

  const openEditScenario = (scenario: PerfScenario) => {
    setEditingScenario(scenario);
    scenarioForm.setFieldsValue({
      name: scenario.name,
      description: scenario.description,
      template: scenario.template,
      targetEndpoints: scenario.targetEndpoints,
      stagesText: JSON.stringify(scenario.loadProfile?.stages ?? [], null, 2),
      p95Ms: scenario.thresholds?.p95Ms ?? null,
      p99Ms: scenario.thresholds?.p99Ms ?? null,
      errorRate: scenario.thresholds?.errorRate ?? null,
      rpsMin: scenario.thresholds?.rpsMin ?? null,
      script: scenario.script,
      regenerateScript: false,
    });
    setScenarioModalOpen(true);
  };

  const openRun = (scenario: PerfScenario) => {
    setRunTarget(scenario);
    runForm.setFieldsValue({ environmentId: environments[0]?.id });
  };

  const runDetail = runDetailQuery.data;
  const interpretation = (runDetail?.aiInterpretation ?? {}) as Partial<PerfInterpretation>;
  const hasInterpretation = Boolean(interpretation.summary);
  const baselineComparison = runDetail?.baselineComparison;
  const metrics = runDetail?.metrics;
  const terminalRun =
    runDetail && ['succeeded', 'failed', 'cancelled', 'error'].includes(runDetail.status);

  return (
    <div>
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'scenarios',
            label: t('性能场景（{count}）', { count: scenarios.length }),
            children: (
              <div>
                <Space wrap style={{ marginBottom: 16 }}>
                  <Button type="primary" disabled={!canEdit} onClick={openGenerate}>
                    {t('AI 生成性能场景')}
                  </Button>
                  <Button disabled={!canEdit} onClick={openCreateScenario}>
                    {t('新建性能场景')}
                  </Button>
                  <Button onClick={() => refreshPerf()}>{t('刷新')}</Button>
                  <span style={{ color: 'var(--tm-text-tertiary)' }}>
                    {t(
                      '场景生成后为草稿，确认（approve）后才能运行；编辑内容会生成新版本并需重新确认',
                    )}
                  </span>
                </Space>
                <Table<PerfScenario>
                  rowKey="id"
                  loading={scenariosQuery.isLoading}
                  dataSource={scenarios}
                  pagination={{ pageSize: 20 }}
                  scroll={{ x: 1500 }}
                  columns={[
                    {
                      title: t('场景'),
                      render: (_, record) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{record.name}</div>
                          <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                            {record.rationale}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: t('模板'),
                      dataIndex: 'template',
                      width: 100,
                      render: (value: string) => (
                        <Tag color="purple">{t(TEMPLATE_LABELS[value] ?? value)}</Tag>
                      ),
                    },
                    {
                      title: t('状态'),
                      dataIndex: 'status',
                      width: 130,
                      render: (value: string) => {
                        const meta = SCENARIO_STATUS_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                      },
                    },
                    {
                      title: t('版本'),
                      dataIndex: 'version',
                      width: 70,
                      render: (value: number) => <Tag>v{value}</Tag>,
                    },
                    {
                      title: t('目标接口'),
                      width: 220,
                      render: (_, record) => (
                        <Space wrap size={2}>
                          {(record.targetEndpoints ?? []).map((ref) => (
                            <Tag key={ref} color="blue">
                              {ref}
                            </Tag>
                          ))}
                        </Space>
                      ),
                    },
                    {
                      title: t('负载模型'),
                      width: 170,
                      render: (_, record) => (
                        <div style={{ fontSize: 12 }}>
                          <div>
                            {t('最大 {vus} VU · {duration}s', {
                              vus: record.loadProfile?.maxVus ?? 0,
                              duration: record.loadProfile?.totalDurationSec ?? 0,
                            })}
                          </div>
                          <div style={{ color: 'var(--tm-text-tertiary)' }}>
                            {t('{count} 个阶段', {
                              count: record.loadProfile?.stages?.length ?? 0,
                            })}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: t('阈值'),
                      width: 190,
                      render: (_, record) => (
                        <div style={{ fontSize: 12 }}>
                          {record.thresholds?.p95Ms !== undefined && (
                            <Tag>P95&lt;{record.thresholds.p95Ms}ms</Tag>
                          )}
                          {record.thresholds?.errorRate !== undefined && (
                            <Tag>
                              {t('错误率<{rate}', {
                                rate: formatPercent(record.thresholds.errorRate),
                              })}
                            </Tag>
                          )}
                          {record.thresholds?.rpsMin !== undefined && (
                            <Tag>RPS&gt;{record.thresholds.rpsMin}</Tag>
                          )}
                        </div>
                      ),
                    },
                    {
                      title: t('来源'),
                      dataIndex: 'source',
                      width: 90,
                      render: (value: string) => (
                        <Tag color={value === 'ai' ? 'geekblue' : 'default'}>
                          {enumLabel('perfSource', value, t)}
                        </Tag>
                      ),
                    },
                    {
                      title: t('操作'),
                      width: 280,
                      fixed: 'right',
                      render: (_, record) => (
                        <Space size={0} wrap>
                          {canEdit && record.status === 'draft' && (
                            <Button
                              type="link"
                              size="small"
                              loading={approveMutation.isPending}
                              onClick={() => approveMutation.mutate(record.id)}
                            >
                              {t('确认场景')}
                            </Button>
                          )}
                          {canEdit && record.status === 'approved' && (
                            <Button type="link" size="small" onClick={() => openRun(record)}>
                              {t('运行')}
                            </Button>
                          )}
                          <Button type="link" size="small" onClick={() => openEditScenario(record)}>
                            {t('查看/编辑')}
                          </Button>
                          {canEdit && record.status !== 'archived' && (
                            <Button
                              type="link"
                              size="small"
                              onClick={() => archiveScenarioMutation.mutate(record.id)}
                            >
                              {t('归档')}
                            </Button>
                          )}
                          {canDelete && (
                            <Popconfirm
                              title={t('确定删除该性能场景？')}
                              onConfirm={() => deleteScenarioMutation.mutate(record.id)}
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
              </div>
            ),
          },
          {
            key: 'runs',
            label: t('性能运行（{count}）', { count: runs.length }),
            children: (
              <div>
                <Space wrap style={{ marginBottom: 16 }}>
                  <Button onClick={() => refreshPerf()}>{t('刷新')}</Button>
                  <span style={{ color: 'var(--tm-text-tertiary)' }}>
                    {t('运行由独立 perf 队列 Worker 执行 k6 子进程；阈值不达标会标记为失败')}
                  </span>
                </Space>
                <Table<PerfRun>
                  rowKey="id"
                  loading={runsQuery.isLoading}
                  dataSource={runs}
                  pagination={{ pageSize: 20 }}
                  scroll={{ x: 1500 }}
                  columns={[
                    {
                      title: t('运行'),
                      render: (_, record) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{record.name}</div>
                          <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                            {record.scenarioName} · v{record.scenarioVersion} ·{' '}
                            {record.environmentName ?? '-'}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: t('状态'),
                      dataIndex: 'status',
                      width: 120,
                      render: (value: string) => {
                        const meta = RUN_STATUS_META[value] ?? { label: value, color: 'default' };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                      },
                    },
                    {
                      title: t('阈值'),
                      width: 90,
                      render: (_, record) =>
                        record.passedThresholds === null ? (
                          '-'
                        ) : record.passedThresholds ? (
                          <Tag color="green">{t('达标')}</Tag>
                        ) : (
                          <Tag color="red">{t('未达标')}</Tag>
                        ),
                    },
                    {
                      title: 'P95 / P99',
                      width: 130,
                      render: (_, record) =>
                        record.metrics?.totalRequests
                          ? `${record.metrics.p95Ms}ms / ${record.metrics.p99Ms}ms`
                          : '-',
                    },
                    {
                      title: 'RPS',
                      width: 80,
                      render: (_, record) =>
                        record.metrics?.totalRequests ? record.metrics.rps : '-',
                    },
                    {
                      title: t('错误率'),
                      width: 90,
                      render: (_, record) =>
                        record.metrics?.totalRequests
                          ? formatPercent(record.metrics.errorRate)
                          : '-',
                    },
                    {
                      title: t('基线对比'),
                      width: 110,
                      render: (_, record) => {
                        const status = record.baselineComparison?.status ?? 'no_baseline';
                        const meta = COMPARISON_STATUS_META[status] ?? {
                          label: status,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                      },
                    },
                    {
                      title: t('时间'),
                      dataIndex: 'createdAt',
                      width: 170,
                      render: (value: string) => formatDateTime(value),
                    },
                    {
                      title: t('操作'),
                      width: 250,
                      fixed: 'right',
                      render: (_, record) => (
                        <Space size={0} wrap>
                          <Button
                            type="link"
                            size="small"
                            onClick={() => setSelectedRunId(record.id)}
                          >
                            {t('查看报告')}
                          </Button>
                          {canEdit && ['queued', 'running'].includes(record.status) && (
                            <Button
                              type="link"
                              danger
                              size="small"
                              onClick={() => cancelRunMutation.mutate(record.id)}
                            >
                              {t('取消')}
                            </Button>
                          )}
                          {canEdit && terminalRun && record.status !== 'succeeded' && (
                            <Button
                              type="link"
                              size="small"
                              onClick={() => retryRunMutation.mutate(record.id)}
                            >
                              {t('重试')}
                            </Button>
                          )}
                          {canEdit &&
                            record.status === 'succeeded' &&
                            record.passedThresholds === true && (
                              <Button
                                type="link"
                                size="small"
                                onClick={() => createBaselineMutation.mutate(record.id)}
                              >
                                {t('设为基线')}
                              </Button>
                            )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'baselines',
            label: t('基线管理（{count}）', { count: baselines.length }),
            children: (
              <div>
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message={t(
                    '基线绑定场景版本与环境；新建基线为「待确认」状态，需点击「确认启用基线」后生效；启用新基线会自动归档同场景同环境的旧基线。',
                  )}
                />
                <Table<PerfBaseline>
                  rowKey="id"
                  loading={baselinesQuery.isLoading}
                  dataSource={baselines}
                  pagination={false}
                  scroll={{ x: 1300 }}
                  columns={[
                    {
                      title: t('基线'),
                      render: (_, record) => (
                        <div>
                          <div style={{ fontWeight: 600 }}>{record.name}</div>
                          <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                            {record.scenarioName ?? record.scenarioId} · v{record.scenarioVersion} ·{' '}
                            {record.environmentName ?? '-'}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: t('状态'),
                      dataIndex: 'status',
                      width: 100,
                      render: (value: string) => {
                        const meta = BASELINE_STATUS_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                      },
                    },
                    {
                      title: 'P95 / P99',
                      width: 140,
                      render: (_, record) =>
                        `${record.metrics?.p95Ms ?? '-'}ms / ${record.metrics?.p99Ms ?? '-'}ms`,
                    },
                    {
                      title: 'RPS',
                      width: 80,
                      render: (_, record) => record.metrics?.rps ?? '-',
                    },
                    {
                      title: t('错误率'),
                      width: 90,
                      render: (_, record) => formatPercent(record.metrics?.errorRate ?? 0),
                    },
                    {
                      title: t('来源运行'),
                      width: 140,
                      render: (_, record) =>
                        record.runId ? (
                          <Button
                            type="link"
                            size="small"
                            onClick={() => {
                              setActiveTab('runs');
                              setSelectedRunId(record.runId as string);
                            }}
                          >
                            {String(record.runId).slice(0, 8)}
                          </Button>
                        ) : (
                          '-'
                        ),
                    },
                    {
                      title: t('创建 / 激活时间'),
                      width: 190,
                      render: (_, record) => (
                        <div style={{ fontSize: 12 }}>
                          <div>{formatDateTime(record.createdAt)}</div>
                          <div style={{ color: 'var(--tm-text-tertiary)' }}>
                            {formatDateTime(record.activatedAt)}
                          </div>
                        </div>
                      ),
                    },
                    {
                      title: t('操作'),
                      width: 200,
                      fixed: 'right',
                      render: (_, record) => (
                        <Space size={0}>
                          {canEdit && record.status !== 'active' && (
                            <Popconfirm
                              title={t('确认启用该基线？启用后将替代当前激活基线')}
                              onConfirm={() => activateBaselineMutation.mutate(record.id)}
                            >
                              <Button type="link" size="small">
                                {t('确认启用基线')}
                              </Button>
                            </Popconfirm>
                          )}
                          {canEdit && record.status !== 'archived' && (
                            <Button
                              type="link"
                              size="small"
                              onClick={() => archiveBaselineMutation.mutate(record.id)}
                            >
                              {t('归档')}
                            </Button>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />

      <Modal
        title={t('AI 生成性能场景')}
        open={generateOpen}
        onCancel={() => {
          setGenerateOpen(false);
          setGenerateLocale('');
        }}
        onOk={() => generateForm.submit()}
        confirmLoading={generateMutation.isPending}
        width={720}
        destroyOnHidden
      >
        <Form
          form={generateForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => generateMutation.mutate(values)}
        >
          <GenerationLanguageSelect
            projectId={projectId}
            value={generateLocale}
            onChange={setGenerateLocale}
          />
          <Form.Item label={t('场景名称（可选）')} name="name">
            <Input maxLength={200} placeholder={t('留空由 AI/模板生成')} />
          </Form.Item>
          <Form.Item label={t('描述（可选）')} name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label={t('负载模板')} name="template" rules={[{ required: true }]}>
            <Select
              options={templates.map((item) => ({
                value: item.key,
                label: `${item.label}（${item.description}）`,
              }))}
            />
          </Form.Item>
          <Form.Item label={t('目标接口（可选，留空自动选择）')} name="targetEndpoints">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t('选择要压测的接口，如 GET /health')}
              options={endpointOptions}
            />
          </Form.Item>
          <Form.Item
            label={t('提示词（可选）')}
            name="prompt"
            extra={t(
              '不填写时使用系统内置提示词；填写后会在内置提示词基础上进一步引导 AI，不会改变生成结构。',
            )}
          >
            <Input.TextArea
              rows={2}
              placeholder={t('例如：重点关注登录与查询接口，P95 控制在 300ms 内')}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={
          editingScenario
            ? t('编辑性能场景（当前 v{version}）', { version: editingScenario.version })
            : t('新建性能场景')
        }
        open={scenarioModalOpen}
        onClose={() => setScenarioModalOpen(false)}
        width={960}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setScenarioModalOpen(false)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={saveScenarioMutation.isPending}
              disabled={!canEdit}
              onClick={() => scenarioForm.submit()}
            >
              {t('保存')}
            </Button>
          </div>
        }
      >
        <Form
          form={scenarioForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveScenarioMutation.mutate(values)}
        >
          <Tabs
            items={[
              {
                key: 'basic',
                label: t('基本信息'),
                forceRender: true,
                children: (
                  <div>
                    <Form.Item
                      label={t('场景名称')}
                      name="name"
                      rules={[{ required: true, message: t('请输入场景名称') }]}
                    >
                      <Input maxLength={200} />
                    </Form.Item>
                    <Form.Item label={t('描述')} name="description">
                      <Input.TextArea rows={3} />
                    </Form.Item>
                    <Form.Item label={t('负载模板')} name="template" rules={[{ required: true }]}>
                      <Select
                        style={{ width: 260 }}
                        options={Object.entries(TEMPLATE_LABELS).map(([value, label]) => ({
                          value,
                          label: t(label),
                        }))}
                      />
                    </Form.Item>
                    <Form.Item label={t('目标接口')} name="targetEndpoints">
                      <Select
                        mode="multiple"
                        allowClear
                        showSearch
                        optionFilterProp="label"
                        style={{ width: '100%' }}
                        options={endpointOptions}
                      />
                    </Form.Item>
                  </div>
                ),
              },
              {
                key: 'load',
                label: t('负载与阈值'),
                forceRender: true,
                children: (
                  <div>
                    <Form.Item
                      label={t('负载阶段（JSON 数组，如 [{"duration":"10s","target":5}]）')}
                      name="stagesText"
                      rules={[{ required: true, message: t('请输入负载阶段') }]}
                    >
                      <Input.TextArea rows={10} />
                    </Form.Item>
                    <Space size={16} wrap>
                      <Form.Item label={t('P95 阈值 (ms)')} name="p95Ms">
                        <InputNumber min={1} style={{ width: 140 }} />
                      </Form.Item>
                      <Form.Item label={t('P99 阈值 (ms)')} name="p99Ms">
                        <InputNumber min={1} style={{ width: 140 }} />
                      </Form.Item>
                      <Form.Item label={t('错误率阈值 (0-1)')} name="errorRate">
                        <InputNumber min={0} max={0.99} step={0.01} style={{ width: 160 }} />
                      </Form.Item>
                      <Form.Item label={t('最小 RPS（可选）')} name="rpsMin">
                        <InputNumber min={0} style={{ width: 150 }} />
                      </Form.Item>
                    </Space>
                  </div>
                ),
              },
              {
                key: 'script',
                label: t('k6 脚本'),
                forceRender: true,
                children: (
                  <div>
                    <Form.Item
                      label={t('k6 脚本（可查看/编辑；勾选下方选项可自动重新生成）')}
                      name="script"
                    >
                      <Input.TextArea
                        rows={20}
                        style={{
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                          fontSize: 12,
                          lineHeight: 1.6,
                        }}
                      />
                    </Form.Item>
                    <Form.Item name="regenerateScript" valuePropName="checked">
                      <Checkbox>
                        {t('保存时按负载模型与阈值重新生成 k6 脚本（忽略上方脚本内容）')}
                      </Checkbox>
                    </Form.Item>
                  </div>
                ),
              },
            ]}
          />
        </Form>
      </Drawer>

      <Modal
        title={t('运行性能场景 — {name}', { name: runTarget?.name ?? '' })}
        open={Boolean(runTarget)}
        onCancel={() => setRunTarget(null)}
        onOk={() => runForm.submit()}
        confirmLoading={runMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={runForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => runMutation.mutate(values)}
        >
          <Form.Item label={t('运行环境')} name="environmentId" rules={[{ required: true }]}>
            <Select
              placeholder={t('选择目标环境')}
              options={environments.map((env) => ({
                value: env.id,
                label: t('{name} · {url}', {
                  name: env.name,
                  url: env.baseUrl || t('未配置 baseUrl'),
                }),
              }))}
            />
          </Form.Item>
          <Alert
            type="info"
            showIcon
            message={t('将使用独立 perf 队列由 k6 子进程执行压测；请勿对生产环境进行高并发压测。')}
          />
        </Form>
      </Modal>

      <Drawer
        title={runDetail ? t('性能运行报告 — {name}', { name: runDetail.name }) : t('性能运行报告')}
        open={Boolean(selectedRunId)}
        onClose={() => setSelectedRunId(null)}
        width={1080}
        destroyOnHidden
      >
        {runDetailQuery.isLoading || !runDetail ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color={(RUN_STATUS_META[runDetail.status] ?? { color: 'default' }).color}>
                {t((RUN_STATUS_META[runDetail.status] ?? { label: runDetail.status }).label)}
              </Tag>
              <Tag>
                {runDetail.scenarioName} · v{runDetail.scenarioVersion}
              </Tag>
              <Tag>{runDetail.environmentName ?? '-'}</Tag>
              {runDetail.passedThresholds !== null && (
                <Tag color={runDetail.passedThresholds ? 'green' : 'red'}>
                  {t(runDetail.passedThresholds ? '阈值达标' : '阈值未达标')}
                </Tag>
              )}
              {baselineComparison && (
                <Tag
                  color={
                    (COMPARISON_STATUS_META[baselineComparison.status] ?? { color: 'default' })
                      .color
                  }
                >
                  {t('基线对比：{status}', {
                    status: t(
                      (
                        COMPARISON_STATUS_META[baselineComparison.status] ?? {
                          label: baselineComparison.status,
                        }
                      ).label,
                    ),
                  })}
                </Tag>
              )}
            </Space>
            <Space wrap style={{ marginBottom: 12 }}>
              {canEdit && ['queued', 'running'].includes(runDetail.status) && (
                <Button
                  danger
                  loading={cancelRunMutation.isPending}
                  onClick={() => cancelRunMutation.mutate(runDetail.id)}
                >
                  {t('取消运行')}
                </Button>
              )}
              {canEdit && terminalRun && runDetail.status !== 'succeeded' && (
                <Button
                  loading={retryRunMutation.isPending}
                  onClick={() => retryRunMutation.mutate(runDetail.id)}
                >
                  {t('重试')}
                </Button>
              )}
              {canEdit &&
                runDetail.status === 'succeeded' &&
                runDetail.passedThresholds === true && (
                  <Button
                    type="primary"
                    loading={createBaselineMutation.isPending}
                    onClick={() => createBaselineMutation.mutate(runDetail.id)}
                  >
                    {t('设为基线（待确认）')}
                  </Button>
                )}
              {canEdit && ['succeeded', 'failed'].includes(runDetail.status) && (
                <Button
                  loading={interpretMutation.isPending}
                  onClick={() => interpretMutation.mutate(runDetail.id)}
                >
                  {t('重新生成解读')}
                </Button>
              )}
              <Button onClick={() => setScriptOpen(true)}>{t('查看执行脚本')}</Button>
            </Space>

            {runDetail.error && (
              <Alert type="error" showIcon message={runDetail.error} style={{ marginBottom: 12 }} />
            )}

            <Row gutter={[16, 12]} style={{ marginBottom: 12 }}>
              <Col span={6}>
                <Statistic title={t('P95 耗时')} value={metrics?.p95Ms ?? 0} suffix="ms" />
              </Col>
              <Col span={6}>
                <Statistic title={t('P99 耗时')} value={metrics?.p99Ms ?? 0} suffix="ms" />
              </Col>
              <Col span={6}>
                <Statistic title={t('平均耗时')} value={metrics?.avgMs ?? 0} suffix="ms" />
              </Col>
              <Col span={6}>
                <Statistic title="RPS" value={metrics?.rps ?? 0} />
              </Col>
              <Col span={6}>
                <Statistic title={t('错误率')} value={formatPercent(metrics?.errorRate ?? 0)} />
              </Col>
              <Col span={6}>
                <Statistic title={t('总请求数')} value={metrics?.totalRequests ?? 0} />
              </Col>
              <Col span={6}>
                <Statistic title={t('最大并发 VU')} value={metrics?.maxVus ?? 0} />
              </Col>
              <Col span={6}>
                <Statistic title={t('执行耗时')} value={metrics?.durationMs ?? 0} suffix="ms" />
              </Col>
            </Row>

            <Card size="small" title={t('基线对比')} style={{ marginBottom: 12 }}>
              {baselineComparison?.available ? (
                <>
                  {baselineComparison.versionMatch === false && (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 8 }}
                      message={t(
                        '当前运行场景版本 v{current} 与基线场景版本 v{baseline} 不一致，对比仅供参考',
                        {
                          current: runDetail.scenarioVersion,
                          baseline: baselineComparison.baselineScenarioVersion,
                        },
                      )}
                    />
                  )}
                  <Table<PerfBaselineMetricComparison>
                    rowKey="metric"
                    size="small"
                    pagination={false}
                    dataSource={baselineComparison.metrics ?? []}
                    columns={[
                      { title: t('指标'), dataIndex: 'label' },
                      { title: t('基线值'), dataIndex: 'baseline' },
                      { title: t('当前值'), dataIndex: 'current' },
                      {
                        title: t('变化'),
                        dataIndex: 'deltaPct',
                        render: (value: number | null) =>
                          value === null ? '-' : `${value > 0 ? '+' : ''}${value}%`,
                      },
                      {
                        title: t('结论'),
                        dataIndex: 'status',
                        render: (value: string) => {
                          const meta = COMPARISON_STATUS_META[value] ?? {
                            label: value,
                            color: 'default',
                          };
                          return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                        },
                      },
                    ]}
                  />
                </>
              ) : (
                <Typography.Text type="secondary">
                  {t(
                    '尚未配置激活基线；可将达标运行设为基线，并在「基线管理」确认启用后进行对比。',
                  )}
                </Typography.Text>
              )}
            </Card>

            <Card size="small" title={t('阈值结果')} style={{ marginBottom: 12 }}>
              <Table<PerfThresholdResult>
                rowKey={(record) => `${record.metric}-${record.expression}`}
                size="small"
                pagination={false}
                dataSource={runDetail.thresholdResults ?? []}
                columns={[
                  { title: t('指标'), dataIndex: 'metric', width: 180 },
                  { title: t('阈值表达式'), dataIndex: 'expression' },
                  {
                    title: t('结果'),
                    dataIndex: 'passed',
                    width: 90,
                    render: (value: boolean) => (
                      <Tag color={value ? 'green' : 'red'}>{t(value ? '达标' : '未达标')}</Tag>
                    ),
                  },
                ]}
              />
            </Card>

            <Card size="small" title={t('指标趋势')} style={{ marginBottom: 12 }}>
              <Row gutter={[12, 12]}>
                <Col span={12}>
                  <MetricChart
                    title={t('RPS（每秒请求数）')}
                    points={runDetail.timeSeries ?? []}
                    dataKey="rps"
                    color="#1677ff"
                    unit=""
                  />
                </Col>
                <Col span={12}>
                  <MetricChart
                    title={t('P95 耗时')}
                    points={runDetail.timeSeries ?? []}
                    dataKey="p95Ms"
                    color="#fa8c16"
                    unit="ms"
                  />
                </Col>
                <Col span={12}>
                  <MetricChart
                    title={t('错误率')}
                    points={runDetail.timeSeries ?? []}
                    dataKey="errorRate"
                    color="#f5222d"
                    unit="%"
                  />
                </Col>
                <Col span={12}>
                  <MetricChart
                    title={t('并发 VU')}
                    points={runDetail.timeSeries ?? []}
                    dataKey="vus"
                    color="#52c41a"
                    unit=""
                  />
                </Col>
              </Row>
            </Card>

            <Card size="small" title={t('AI 解读')} style={{ marginBottom: 12 }}>
              {hasInterpretation ? (
                <div>
                  <Space wrap style={{ marginBottom: 8 }}>
                    <Tag
                      color={
                        (VERDICT_META[interpretation.verdict ?? ''] ?? { color: 'default' }).color
                      }
                    >
                      {t(
                        (
                          VERDICT_META[interpretation.verdict ?? ''] ?? {
                            label: interpretation.verdict,
                          }
                        ).label,
                      )}
                    </Tag>
                    <Tag>
                      {t('置信度 {confidence}%', {
                        confidence: Math.round((interpretation.confidence ?? 0) * 100),
                      })}
                    </Tag>
                    <span style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                      {t('来源：{provider}/{model} · {promptVersion} · {time}', {
                        provider: interpretation.provider,
                        model: interpretation.model,
                        promptVersion: interpretation.promptVersion,
                        time: formatDateTime(interpretation.generatedAt),
                      })}
                    </span>
                  </Space>
                  <Typography.Paragraph>{interpretation.summary}</Typography.Paragraph>
                  {interpretation.degradation?.detected && (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 8 }}
                      message={t('检测到退化或阈值未达标')}
                      description={interpretation.degradation.details}
                    />
                  )}
                  {(interpretation.bottlenecks ?? []).length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <Typography.Text strong>
                        {t('疑似瓶颈（假设，需结合服务端监控确认）')}
                      </Typography.Text>
                      {interpretation.bottlenecks?.map((item) => (
                        <div
                          key={`${item.suspected}-${(item.evidence ?? []).join('|')}`}
                          style={{ marginTop: 6 }}
                        >
                          <div>
                            {item.suspected}{' '}
                            <Tag>
                              {t('置信度 {confidence}%', {
                                confidence: Math.round((item.confidence ?? 0) * 100),
                              })}
                            </Tag>
                          </div>
                          <Space wrap size={4} style={{ marginTop: 4 }}>
                            {(item.evidence ?? []).map((evidence) => (
                              <Tag key={evidence} color="geekblue">
                                {t('证据：{evidence}', { evidence })}
                              </Tag>
                            ))}
                          </Space>
                        </div>
                      ))}
                    </div>
                  )}
                  {(interpretation.suggestions ?? []).length > 0 && (
                    <div>
                      <Typography.Text strong>{t('改进建议')}</Typography.Text>
                      {interpretation.suggestions?.map((item) => (
                        <div
                          key={`${item.action}-${(item.evidence ?? []).join('|')}`}
                          style={{ marginTop: 6 }}
                        >
                          <div>
                            {item.action}{' '}
                            <Tag>
                              {t('置信度 {confidence}%', {
                                confidence: Math.round((item.confidence ?? 0) * 100),
                              })}
                            </Tag>
                          </div>
                          <Space wrap size={4} style={{ marginTop: 4 }}>
                            {(item.evidence ?? []).map((evidence) => (
                              <Tag key={evidence} color="geekblue">
                                {t('证据：{evidence}', { evidence })}
                              </Tag>
                            ))}
                          </Space>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <Typography.Text type="secondary">
                  {t(
                    '运行完成后自动生成 AI 解读（附证据指标与置信度）；也可点击「重新生成解读」。',
                  )}
                </Typography.Text>
              )}
            </Card>

            {runDetail.artifacts && Object.keys(runDetail.artifacts).length > 0 && (
              <Card size="small" title={t('产物（RustFS）')}>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--tm-text-secondary)',
                    wordBreak: 'break-all',
                  }}
                >
                  {Object.entries(runDetail.artifacts).map(([key, value]) => (
                    <div key={key}>
                      {key}: {String(value)}
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>
        )}
      </Drawer>

      <Modal
        title={t('执行脚本快照（k6）')}
        open={scriptOpen}
        onCancel={() => setScriptOpen(false)}
        footer={<Button onClick={() => setScriptOpen(false)}>{t('关闭')}</Button>}
        width={860}
        destroyOnHidden
      >
        <pre
          style={{
            margin: 0,
            padding: 12,
            maxHeight: 480,
            overflow: 'auto',
            background: '#f6f8fa',
            fontSize: 12,
          }}
        >
          {runDetail?.scriptSnapshot ?? ''}
        </pre>
      </Modal>
    </div>
  );
}

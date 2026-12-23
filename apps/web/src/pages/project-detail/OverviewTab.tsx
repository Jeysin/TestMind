import {
  ApiOutlined,
  BugOutlined,
  ExperimentOutlined,
  FileDoneOutlined,
  RobotOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Form,
  Input,
  Modal,
  message,
  Progress,
  Row,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { detectRepoMode, GitRepoFields, type RepoAddressMode } from '@/components/GitRepoFields';
import { ProjectOnboardingGuide } from '@/components/OnboardingGuide';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import {
  type GenerationTask,
  generationApi,
  modelsApi,
  type ProjectOverview,
  projectsApi,
} from '@/services/api';
import { ChangesPanel } from './ChangesTab';
import styles from './detail.module.css';
import { EnvironmentSecretsTab } from './EnvironmentSecretsTab';
import { MembersTab } from './MembersTab';
import { SystemModelActions } from './SystemModelActions';
import { useGenerationTasks } from './use-generation';

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const TASK_STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '等待中', color: 'default' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const PROVIDER_LABELS: Record<string, string> = {
  'openai-compatible': 'OpenAI-compatible',
  anthropic: 'Anthropic',
  deepseek: 'OpenAI-compatible',
  qwen: 'OpenAI-compatible',
};

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

type KpiTone = 'blue' | 'violet' | 'rose' | 'cyan' | 'amber' | 'green';

const KPI_TONE_CLASS: Record<KpiTone, string> = {
  blue: styles.kpiBlue,
  violet: styles.kpiViolet,
  rose: styles.kpiRose,
  cyan: styles.kpiCyan,
  amber: styles.kpiAmber,
  green: styles.kpiGreen,
};

function KpiCard({
  title,
  value,
  suffix,
  extra,
  onClick,
  hint,
  icon,
  tone = 'blue',
}: {
  title: string;
  value: number | string;
  suffix?: string;
  extra?: React.ReactNode;
  onClick?: () => void;
  hint?: string;
  icon?: React.ReactNode;
  tone?: KpiTone;
}) {
  return (
    <Card
      size="small"
      hoverable={Boolean(onClick)}
      className={`${styles.kpiCard} ${KPI_TONE_CLASS[tone]}${onClick ? ' tm-clickable-card' : ''}`}
      onClick={onClick}
    >
      <div className={styles.kpiInner}>
        <div className={styles.kpiHead}>
          <span className={styles.kpiIcon}>{icon}</span>
          <span className={styles.kpiTitle} title={title}>
            {title}
          </span>
        </div>
        <div className={styles.kpiValueRow}>
          <span className={styles.kpiValue}>{value}</span>
          {suffix && <span className={styles.kpiSuffix}>{suffix}</span>}
        </div>
        {hint && <div className={styles.kpiHint}>{hint}</div>}
        {extra && <div style={{ marginTop: 4 }}>{extra}</div>}
      </div>
    </Card>
  );
}

function OverviewStatGrid({
  items,
}: {
  items: Array<{ label: string; value: number; color?: string }>;
}) {
  return (
    <div className={styles.overviewStats}>
      {items.map((item) => (
        <div key={item.label} className={styles.overviewStat}>
          <div className={styles.overviewStatLabel} title={item.label}>
            {item.label}
          </div>
          <div
            className={styles.overviewStatValue}
            style={item.color ? { color: item.color } : undefined}
          >
            {item.value}
          </div>
        </div>
      ))}
    </div>
  );
}

export function OverviewTab({
  projectId,
  role,
  overview,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  overview: ProjectOverview;
  onNavigateTab: (key: string) => void;
}) {
  const queryClient = useQueryClient();
  const canManage = role === 'owner' || role === 'admin';
  const [editOpen, setEditOpen] = useState(false);
  const [editRepoMode, setEditRepoMode] = useState<RepoAddressMode>('https');
  const [form] = Form.useForm<{
    name: string;
    description?: string;
    repoUrl?: string;
    repoBranch?: string;
  }>();

  const project = overview.project;
  const counts = overview.counts;
  const sync = overview.sync;

  const modelsQuery = useQuery({
    queryKey: ['model-configs'],
    queryFn: () => modelsApi.list(),
  });
  const enabledModels = (modelsQuery.data?.items ?? []).filter((item) => item.enabled);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const updateProjectMutation = useMutation({
    mutationFn: (values: {
      name?: string;
      description?: string;
      repoUrl?: string;
      repoBranch?: string;
      modelConfigId?: string | null;
    }) => projectsApi.update(projectId, values),
    onSuccess: () => {
      message.success('项目信息已更新');
      setEditOpen(false);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const modelMutation = useMutation({
    mutationFn: (modelConfigId: string | null) => projectsApi.update(projectId, { modelConfigId }),
    onSuccess: () => {
      message.success('项目关联模型已更新');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const { tasks, hasActiveTask, isLoading: tasksLoading } = useGenerationTasks(projectId);
  const cancelTaskMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.cancelTask(projectId, taskId),
    onSuccess: () => {
      message.success('已取消生成任务');
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const retryTaskMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.retryTask(projectId, taskId),
    onSuccess: () => {
      message.success('已重新提交生成任务');
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const associatedModel = overview.modelConfig;
  const effectiveModel = associatedModel;
  const systemModel = overview.systemModel;

  return (
    <div>
      <ProjectOnboardingGuide overview={overview} onNavigateTab={onNavigateTab} />
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="接口与业务流"
            value={counts.endpoints}
            suffix="接口"
            icon={<ApiOutlined />}
            tone="blue"
            hint={`${counts.flows} 条业务流 · ${counts.highRiskEndpoints} 个高风险接口`}
            onClick={() => onNavigateTab('endpoints')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="测试报告"
            value={counts.runs}
            suffix="份"
            icon={<FileDoneOutlined />}
            tone="violet"
            hint={`成功 ${counts.runsSucceeded} · 失败 ${counts.runsFailed} · 进行中 ${counts.runsRunning}`}
            onClick={() => onNavigateTab('runs')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="未关闭缺陷"
            value={counts.openDefects}
            suffix={`/ ${counts.defects}`}
            icon={<BugOutlined />}
            tone="rose"
            hint={`高优先级未关闭 ${counts.openHighDefects}`}
            onClick={() => onNavigateTab('defects')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="测试用例"
            value={counts.testCases}
            suffix="条"
            icon={<ExperimentOutlined />}
            tone="cyan"
            hint={`接口 ${Math.max(0, counts.testCases - counts.uiCases)} · UI ${counts.uiCases} · 套件 ${counts.suites}`}
            onClick={() => onNavigateTab('test-cases')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="性能 / UI 资产"
            value={`${counts.perfScenarios} / ${counts.uiCases}`}
            icon={<ThunderboltOutlined />}
            tone="amber"
            hint={`性能场景 ${counts.perfScenarios} · UI 用例 ${counts.uiCases}`}
            onClick={() => onNavigateTab('perf')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title="任务列表"
            value={counts.runningTasks}
            suffix="进行中"
            icon={<RobotOutlined />}
            tone="green"
            hint={`累计 ${counts.generationTasks} 个任务`}
            onClick={() =>
              document.getElementById('overview-generation-tasks')?.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
              })
            }
          />
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={24} xl={16}>
          <Card
            title="项目信息"
            extra={
              <Button
                type="primary"
                disabled={!canManage}
                onClick={() => {
                  setEditRepoMode(detectRepoMode(project.repoUrl));
                  form.setFieldsValue({
                    name: project.name,
                    description: project.description,
                    repoUrl: project.repoUrl ?? '',
                    repoBranch: project.repoBranch ?? '',
                  });
                  setEditOpen(true);
                }}
              >
                编辑项目
              </Button>
            }
          >
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="项目名称">{project.name}</Descriptions.Item>
              <Descriptions.Item label="同步状态">
                <Space wrap size={6}>
                  <ProjectSyncTag status={sync.status} sync={sync} />
                  {sync.latestEventAt && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      最近事件：{sync.latestEventTitle}（{formatTime(sync.latestEventAt)}）
                    </Typography.Text>
                  )}
                  {sync.pendingProposals > 0 && (
                    <Tag color="gold">待处理建议 {sync.pendingProposals}</Tag>
                  )}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="描述" span={2}>
                {project.description || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="Git 仓库" span={2}>
                {project.repoUrl ? (
                  <Space wrap>
                    <Typography.Text copyable style={{ wordBreak: 'break-all' }}>
                      {project.repoUrl}
                    </Typography.Text>
                    <Tag color="blue">分支：{project.repoBranch || '默认分支'}</Tag>
                  </Space>
                ) : (
                  <Typography.Text type="secondary">
                    未配置（可在「编辑项目」中填写远程仓库地址与分支，接口列表将直接使用该配置扫描）
                  </Typography.Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">
                {formatTime(project.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label="更新时间">
                {formatTime(project.updatedAt)}
              </Descriptions.Item>
              <Descriptions.Item label="我的角色">
                {(
                  { owner: '所有者', admin: '管理员', member: '成员', viewer: '查看者' } as Record<
                    string,
                    string
                  >
                )[role] ?? role}
              </Descriptions.Item>
              <Descriptions.Item label="成员 / 环境 / 密钥">
                {counts.members} 位成员 · {counts.environments} 个环境 · {counts.secrets} 个密钥
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card
            id="overview-model-config"
            title="关联模型"
            extra={
              <Button
                type="link"
                size="small"
                onClick={() => history.push('/settings?section=models')}
              >
                前往设置管理模型
              </Button>
            }
          >
            {enabledModels.length === 0 ? (
              <Alert
                type="info"
                showIcon
                message="尚未配置可用的模型"
                description="请在「设置 → 模型配置」中添加 API 模型；未配置时 AI 生成与自愈将回退到确定性 fixture / 规则层。"
              />
            ) : (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                <div>
                  <Typography.Text type="secondary">项目使用的模型</Typography.Text>
                  <Select
                    style={{ width: '100%', marginTop: 6 }}
                    allowClear
                    disabled={!canManage}
                    loading={modelMutation.isPending}
                    placeholder="选择已配置的模型（未关联时 AI 功能回退 fixture / 规则层）"
                    value={associatedModel?.id}
                    onChange={(value) => modelMutation.mutate(value ?? null)}
                    options={enabledModels.map((item) => ({
                      value: item.id,
                      label: `${item.name} · ${PROVIDER_LABELS[item.provider] ?? item.provider}/${item.model}${item.isDefault ? '（全局推荐）' : ''}`,
                    }))}
                  />
                </div>
                {effectiveModel ? (
                  <Descriptions size="small" column={1} bordered>
                    <Descriptions.Item label="当前关联">{effectiveModel.name}</Descriptions.Item>
                    <Descriptions.Item label="Provider / 模型">
                      {PROVIDER_LABELS[effectiveModel.provider] ?? effectiveModel.provider} /{' '}
                      {effectiveModel.model}
                    </Descriptions.Item>
                    <Descriptions.Item label="Base URL">
                      {effectiveModel.baseUrl ?? '-'}
                    </Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Alert
                    type="warning"
                    showIcon
                    message="未关联模型"
                    description="当前项目将使用确定性 fixture 与规则层完成生成和自愈；选择上方模型后即可启用 AI 能力。"
                  />
                )}
                {!canManage && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    仅项目 Owner / Admin 可调整项目关联模型
                  </Typography.Text>
                )}
              </Space>
            )}
          </Card>
        </Col>
      </Row>

      <Card title="团队与资源" style={{ marginBottom: 16 }}>
        <Tabs
          items={[
            {
              key: 'members',
              label: `项目成员（${counts.members}）`,
              children: <MembersTab projectId={projectId} role={role} />,
            },
            {
              key: 'environments',
              label: `环境与密钥（${counts.environments} / ${counts.secrets}）`,
              children: <EnvironmentSecretsTab projectId={projectId} role={role} />,
            },
          ]}
        />
      </Card>

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={24} xl={8}>
          <Card
            title="接口概览"
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('endpoints')}>
                查看接口列表
              </Button>
            }
          >
            {systemModel ? (
              <>
                <OverviewStatGrid
                  items={[
                    { label: '接口数', value: counts.endpoints },
                    { label: '业务流', value: counts.flows },
                    {
                      label: '高风险接口',
                      value: counts.highRiskEndpoints,
                      color: counts.highRiskEndpoints > 0 ? 'var(--tm-danger)' : undefined,
                    },
                  ]}
                />
                <div style={{ marginBottom: 8 }}>
                  <Tag>{systemModel.title}</Tag>
                  <Tag>v{systemModel.version}</Tag>
                  <Tag color="blue">{systemModel.sourceType}</Tag>
                </div>
                <Typography.Paragraph
                  type="secondary"
                  style={{ fontSize: 12, marginBottom: 8 }}
                  ellipsis={{ rows: 2 }}
                >
                  {systemModel.summary}
                </Typography.Paragraph>
                <Space wrap>
                  <Button size="small" onClick={() => onNavigateTab('endpoints')}>
                    接口列表
                  </Button>
                  <Button size="small" onClick={() => onNavigateTab('flows')}>
                    业务流
                  </Button>
                </Space>
              </>
            ) : (
              <Empty description="尚未接入系统">
                <Space wrap>
                  <SystemModelActions projectId={projectId} role={role} size="small" />
                </Space>
              </Empty>
            )}
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card
            title="报告概览"
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('runs')}>
                查看测试报告
              </Button>
            }
          >
            <OverviewStatGrid
              items={[
                { label: '报告数', value: counts.runs },
                { label: '成功', value: counts.runsSucceeded, color: 'var(--tm-success)' },
                { label: '失败', value: counts.runsFailed, color: 'var(--tm-danger)' },
              ]}
            />
            {overview.recentRuns.length === 0 ? (
              <Typography.Text type="secondary">暂无运行报告</Typography.Text>
            ) : (
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                {overview.recentRuns.map((run) => {
                  const meta = RUN_STATUS_META[run.status] ?? {
                    label: run.status,
                    color: 'default',
                  };
                  return (
                    <div
                      key={run.id}
                      style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
                    >
                      <Typography.Text ellipsis style={{ maxWidth: 220 }}>
                        {run.name}
                      </Typography.Text>
                      <Space size={6}>
                        <Tag color={meta.color}>{meta.label}</Tag>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {formatTime(run.createdAt)}
                        </Typography.Text>
                      </Space>
                    </div>
                  );
                })}
              </Space>
            )}
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card
            title="缺陷概览"
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('defects')}>
                查看缺陷管理
              </Button>
            }
          >
            <OverviewStatGrid
              items={[
                {
                  label: '未关闭',
                  value: counts.openDefects,
                  color: counts.openDefects > 0 ? 'var(--tm-danger)' : undefined,
                },
                { label: '缺陷总数', value: counts.defects },
                {
                  label: '高优先级未关闭',
                  value: counts.openHighDefects,
                  color: counts.openHighDefects > 0 ? 'var(--tm-warning)' : undefined,
                },
              ]}
            />
            <Typography.Paragraph
              type="secondary"
              style={{ fontSize: 12, lineHeight: 1.65, marginBottom: 0 }}
            >
              缺陷在「缺陷管理」中流转；运行失败结果可直接创建缺陷并回溯证据。
            </Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      <Card
        id="overview-generation-tasks"
        title="任务列表"
        style={{ marginBottom: 16 }}
        extra={
          <Space>
            <Button size="small" onClick={() => history.push(`/tasks?projectId=${projectId}`)}>
              查看全部任务
            </Button>
            <Button size="small" onClick={() => onNavigateTab('test-plans')}>
              生成测试计划
            </Button>
            <Button size="small" onClick={() => onNavigateTab('endpoints')}>
              生成接口用例
            </Button>
          </Space>
        }
      >
        {tasks.length === 0 ? (
          <Empty description="暂无任务，可在「测试计划」或「接口列表」中发起 AI 生成" />
        ) : (
          <Table<GenerationTask>
            rowKey="id"
            size="small"
            loading={tasksLoading}
            dataSource={tasks}
            pagination={{ pageSize: 5 }}
            columns={[
              {
                title: '类型',
                dataIndex: 'type',
                width: 110,
                render: (value: string) =>
                  (
                    ({
                      test_plan: '测试计划',
                      api_cases: '接口用例',
                      test_suites: '测试套件',
                      test_data_sets: '测试数据',
                      business_flows: '业务流',
                      endpoint_schemas: '接口模型补全',
                    }) as Record<string, string>
                  )[value] ?? value,
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 100,
                render: (value: string) => {
                  const meta = TASK_STATUS_META[value] ?? { label: value, color: 'default' };
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                },
              },
              {
                title: '进度',
                dataIndex: 'progress',
                width: 160,
                render: (value: number, record) => (
                  <Progress
                    percent={value}
                    size="small"
                    status={record.status === 'failed' ? 'exception' : undefined}
                  />
                ),
              },
              { title: '阶段', dataIndex: 'stage', width: 180 },
              {
                title: '结果 / 错误',
                render: (_, record) => {
                  if (record.error) {
                    return <span style={{ color: 'var(--tm-danger)' }}>{record.error}</span>;
                  }
                  const result = record.result ?? {};
                  if (record.type === 'test_plan' && result.planId) {
                    return `计划已生成（${result.riskLevel}）`;
                  }
                  if (record.type === 'api_cases' && record.status === 'succeeded') {
                    return `生成 ${result.generatedCount ?? 0} / 采纳候选 ${result.savedCount ?? 0} / 拒绝 ${result.rejectedCount ?? 0}`;
                  }
                  if (record.type === 'test_suites' && record.status === 'succeeded') {
                    return `生成并保存 ${result.savedCount ?? 0} 个套件`;
                  }
                  if (record.type === 'test_data_sets' && record.status === 'succeeded') {
                    return `生成并保存 ${result.savedCount ?? 0} 个数据集`;
                  }
                  if (record.type === 'business_flows' && record.status === 'succeeded') {
                    return `分析并生成 ${result.savedCount ?? 0} 条业务流（模型 v${result.modelVersion ?? '-'}）`;
                  }
                  if (record.type === 'endpoint_schemas' && record.status === 'succeeded') {
                    const updated = Number(result.updatedCount ?? 0);
                    const remaining = Number(result.remainingCount ?? 0);
                    return updated > 0
                      ? `补全 ${updated} 个接口的请求参数 / 数据模型（模型 v${result.modelVersion ?? '-'}）${
                          remaining > 0 ? `，仍有 ${remaining} 个待补全` : '，已全部补全'
                        }`
                      : String(result.message ?? '接口模型已完整');
                  }
                  return '-';
                },
              },
              {
                title: '创建时间',
                dataIndex: 'createdAt',
                width: 170,
                render: (value: string) => formatTime(value),
              },
              {
                title: '操作',
                width: 120,
                render: (_, record) => (
                  <Space>
                    {['pending', 'running'].includes(record.status) && (
                      <Button
                        type="link"
                        size="small"
                        danger
                        onClick={() => cancelTaskMutation.mutate(record.id)}
                      >
                        取消
                      </Button>
                    )}
                    {['failed', 'cancelled'].includes(record.status) && (
                      <Button
                        type="link"
                        size="small"
                        onClick={() => retryTaskMutation.mutate(record.id)}
                      >
                        重试
                      </Button>
                    )}
                  </Space>
                ),
              },
            ]}
          />
        )}
        {hasActiveTask && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            生成任务正在后台执行，完成后会自动刷新本页与相关资产。
          </Typography.Text>
        )}
      </Card>

      <Card
        title="变更同步"
        extra={<ProjectSyncTag status={sync.status} sync={sync} />}
        style={{ marginBottom: 8 }}
      >
        <ChangesPanel
          projectId={projectId}
          role={role}
          defaultRepoUrl={project.repoUrl}
          defaultBranch={project.repoBranch}
        />
      </Card>

      <Modal
        title="编辑项目"
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={updateProjectMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => updateProjectMutation.mutate(values)}
        >
          <Form.Item
            label="项目名称"
            name="name"
            rules={[{ required: true, message: '请输入项目名称' }]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
          <GitRepoFields mode={editRepoMode} onModeChange={setEditRepoMode} />
          <Form.Item
            label="Git 分支（可选）"
            name="repoBranch"
            extra="留空时使用仓库默认分支；扫描仓库与变更检测都会直接使用这里配置的地址和分支"
          >
            <Input placeholder="例如：main" maxLength={120} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

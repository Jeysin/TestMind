import {
  ApiOutlined,
  BugOutlined,
  DeleteOutlined,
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
import { DeleteProjectModal } from '@/components/DeleteProjectModal';
import { EllipsisText } from '@/components/EllipsisText';
import { detectRepoMode, GitRepoFields, type RepoAddressMode } from '@/components/GitRepoFields';
import { ProjectOnboardingGuide } from '@/components/OnboardingGuide';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { formatDateTime, LOCALE_LABELS, SUPPORTED_LOCALES, useI18n } from '@/i18n';
import { enumLabel } from '@/i18n/enums';
import {
  endpointCoverageApi,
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
  const { t, instanceDefaultLocale } = useI18n();
  const canManage = role === 'owner' || role === 'admin';
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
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
  const endpointCoverageQuery = useQuery({
    queryKey: ['project', projectId, 'endpoint-coverage'],
    queryFn: () => endpointCoverageApi.get(projectId),
  });
  const endpointCoverage = endpointCoverageQuery.data;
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
      message.success(t('项目信息已更新'));
      setEditOpen(false);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const modelMutation = useMutation({
    mutationFn: (modelConfigId: string | null) => projectsApi.update(projectId, { modelConfigId }),
    onSuccess: () => {
      message.success(t('项目关联模型已更新'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const contentLocaleMutation = useMutation({
    mutationFn: (contentLocale: 'zh-CN' | 'en-US' | null) =>
      projectsApi.update(projectId, { contentLocale }),
    onSuccess: () => {
      message.success(t('项目内容语言已更新，后续生成将使用新语言'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const { tasks, hasActiveTask, isLoading: tasksLoading } = useGenerationTasks(projectId);
  const cancelTaskMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.cancelTask(projectId, taskId),
    onSuccess: () => {
      message.success(t('已取消生成任务'));
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const retryTaskMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.retryTask(projectId, taskId),
    onSuccess: () => {
      message.success(t('已重新提交生成任务'));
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
            title={t('接口与业务流')}
            value={counts.endpoints}
            suffix={t('接口')}
            icon={<ApiOutlined />}
            tone="blue"
            hint={t('{flows} 条业务流 · {risks} 个高风险接口', {
              flows: counts.flows,
              risks: counts.highRiskEndpoints,
            })}
            onClick={() => onNavigateTab('endpoints')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title={t('测试报告')}
            value={counts.runs}
            suffix={t('份')}
            icon={<FileDoneOutlined />}
            tone="violet"
            hint={t('成功 {succeeded} · 失败 {failed} · 进行中 {running}', {
              succeeded: counts.runsSucceeded,
              failed: counts.runsFailed,
              running: counts.runsRunning,
            })}
            onClick={() => onNavigateTab('runs')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title={t('未关闭缺陷')}
            value={counts.openDefects}
            suffix={`/ ${counts.defects}`}
            icon={<BugOutlined />}
            tone="rose"
            hint={t('高优先级未关闭 {count}', { count: counts.openHighDefects })}
            onClick={() => onNavigateTab('defects')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title={t('测试用例')}
            value={counts.testCases}
            suffix={t('条')}
            icon={<ExperimentOutlined />}
            tone="cyan"
            hint={t('接口 {api} · UI {ui} · 套件 {suites}', {
              api: Math.max(0, counts.testCases - counts.uiCases),
              ui: counts.uiCases,
              suites: counts.suites,
            })}
            onClick={() => onNavigateTab('test-cases')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title={t('性能 / UI 资产')}
            value={`${counts.perfScenarios} / ${counts.uiCases}`}
            icon={<ThunderboltOutlined />}
            tone="amber"
            hint={t('性能场景 {perf} · UI 用例 {ui}', {
              perf: counts.perfScenarios,
              ui: counts.uiCases,
            })}
            onClick={() => onNavigateTab('perf')}
          />
        </Col>
        <Col xs={12} md={8} xl={4}>
          <KpiCard
            title={t('任务列表')}
            value={counts.runningTasks}
            suffix={t('进行中')}
            icon={<RobotOutlined />}
            tone="green"
            hint={t('累计 {count} 个任务', { count: counts.generationTasks })}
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
            title={t('项目信息')}
            extra={
              <Space>
                {role === 'owner' && (
                  <Button danger icon={<DeleteOutlined />} onClick={() => setDeleteOpen(true)}>
                    {t('删除项目')}
                  </Button>
                )}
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
                  {t('编辑项目')}
                </Button>
              </Space>
            }
          >
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label={t('项目名称')}>{project.name}</Descriptions.Item>
              <Descriptions.Item label={t('同步状态')}>
                <Space wrap size={6}>
                  <ProjectSyncTag status={sync.status} sync={sync} />
                  {sync.latestEventAt && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('最近事件：{title}（{time}）', {
                        title: sync.latestEventTitle,
                        time: formatDateTime(sync.latestEventAt),
                      })}
                    </Typography.Text>
                  )}
                  {sync.pendingProposals > 0 && (
                    <Tag color="gold">
                      {t('待处理建议 {count}', { count: sync.pendingProposals })}
                    </Tag>
                  )}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={t('描述')} span={2}>
                {project.description || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('Git 仓库')} span={2}>
                {project.repoUrl ? (
                  <Space wrap>
                    <Typography.Text copyable style={{ wordBreak: 'break-all' }}>
                      {project.repoUrl}
                    </Typography.Text>
                    <Tag color="blue">
                      {t('分支：{branch}', { branch: project.repoBranch || t('默认分支') })}
                    </Tag>
                  </Space>
                ) : (
                  <Typography.Text type="secondary">
                    {t(
                      '未配置（可在「编辑项目」中填写远程仓库地址与分支，接口列表将直接使用该配置扫描）',
                    )}
                  </Typography.Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('创建时间')}>
                {formatDateTime(project.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('更新时间')}>
                {formatDateTime(project.updatedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('我的角色')}>
                {t(
                  (
                    {
                      owner: '所有者',
                      admin: '管理员',
                      member: '成员',
                      viewer: '查看者',
                    } as Record<string, string>
                  )[role] ?? role,
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('成员 / 环境 / 密钥')}>
                {t('{count} 位成员', { count: counts.members })} ·{' '}
                {t('{count} 个环境', { count: counts.environments })} ·{' '}
                {t('{count} 个密钥', { count: counts.secrets })}
              </Descriptions.Item>
              <Descriptions.Item label={t('内容语言')} span={2}>
                <Space wrap size={8}>
                  <Select
                    style={{ width: 220 }}
                    disabled={!canManage || contentLocaleMutation.isPending}
                    loading={contentLocaleMutation.isPending}
                    value={project.contentLocale ?? ''}
                    onChange={(value) =>
                      contentLocaleMutation.mutate((value || null) as 'zh-CN' | 'en-US' | null)
                    }
                    options={[
                      {
                        value: '',
                        label: t('跟随实例默认（{locale}）', {
                          locale: LOCALE_LABELS[instanceDefaultLocale],
                        }),
                      },
                      ...SUPPORTED_LOCALES.map((item) => ({
                        value: item,
                        label: LOCALE_LABELS[item],
                      })),
                    ]}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t(
                      'AI 生成产物（业务流、测试计划、用例等）将使用该语言，同一项目成员生成的语言保持一致；修改仅影响后续生成，不改写已有数据。',
                    )}
                    {!canManage ? ` ${t('仅项目 Owner / Admin 可修改')}` : ''}
                  </Typography.Text>
                </Space>
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card
            id="overview-model-config"
            title={t('关联模型')}
            extra={
              <Button
                type="link"
                size="small"
                onClick={() => history.push('/settings?section=models')}
              >
                {t('前往设置管理模型')}
              </Button>
            }
          >
            {enabledModels.length === 0 ? (
              <Alert
                type="info"
                showIcon
                message={t('尚未配置可用的模型')}
                description={t(
                  '请在「设置 → 模型配置」中添加 API 模型；未配置时 AI 生成与自愈将回退到确定性 fixture / 规则层。',
                )}
              />
            ) : (
              <Space direction="vertical" size={10} style={{ width: '100%' }}>
                <div>
                  <Typography.Text type="secondary">{t('项目使用的模型')}</Typography.Text>
                  <Select
                    style={{ width: '100%', marginTop: 6 }}
                    allowClear
                    disabled={!canManage}
                    loading={modelMutation.isPending}
                    placeholder={t('选择已配置的模型（未关联时 AI 功能回退 fixture / 规则层）')}
                    value={associatedModel?.id}
                    onChange={(value) => modelMutation.mutate(value ?? null)}
                    options={enabledModels.map((item) => ({
                      value: item.id,
                      label: `${item.name} · ${PROVIDER_LABELS[item.provider] ?? item.provider}/${item.model}${item.isDefault ? t('（全局推荐）') : ''}`,
                    }))}
                  />
                </div>
                {effectiveModel ? (
                  <Descriptions size="small" column={1} bordered>
                    <Descriptions.Item label={t('当前关联')}>
                      {effectiveModel.name}
                    </Descriptions.Item>
                    <Descriptions.Item label={t('Provider / 模型')}>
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
                    message={t('未关联模型')}
                    description={t(
                      '当前项目将使用确定性 fixture 与规则层完成生成和自愈；选择上方模型后即可启用 AI 能力。',
                    )}
                  />
                )}
                {!canManage && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('仅项目 Owner / Admin 可调整项目关联模型')}
                  </Typography.Text>
                )}
              </Space>
            )}
          </Card>
        </Col>
      </Row>

      <Card title={t('团队与资源')} style={{ marginBottom: 16 }}>
        <Tabs
          items={[
            {
              key: 'members',
              label: t('项目成员（{count}）', { count: counts.members }),
              children: <MembersTab projectId={projectId} role={role} />,
            },
            {
              key: 'environments',
              label: t('环境与密钥（{environments} / {secrets}）', {
                environments: counts.environments,
                secrets: counts.secrets,
              }),
              children: <EnvironmentSecretsTab projectId={projectId} role={role} />,
            },
          ]}
        />
      </Card>

      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={24} xl={8}>
          <Card
            title={t('接口概览')}
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('endpoints')}>
                {t('查看接口列表')}
              </Button>
            }
          >
            {systemModel ? (
              <>
                <OverviewStatGrid
                  items={[
                    { label: t('接口数'), value: counts.endpoints },
                    { label: t('业务流'), value: counts.flows },
                    {
                      label: t('高风险接口'),
                      value: counts.highRiskEndpoints,
                      color: counts.highRiskEndpoints > 0 ? 'var(--tm-danger)' : undefined,
                    },
                  ]}
                />
                {endpointCoverage && endpointCoverage.summary.endpointTotal > 0 && (
                  <div
                    style={{
                      marginBottom: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--tm-surface-subtle)',
                      border: '1px solid var(--tm-border-subtle)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 4,
                      }}
                    >
                      <span style={{ fontWeight: 500 }}>{t('接口用例覆盖')}</span>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {t('已确认覆盖 {covered}/{total} 个接口', {
                          covered: endpointCoverage.summary.endpointApproved,
                          total: endpointCoverage.summary.endpointTotal,
                        })}
                      </Typography.Text>
                    </div>
                    <Progress
                      percent={
                        endpointCoverage.summary.endpointTotal === 0
                          ? 0
                          : Math.round(
                              (endpointCoverage.summary.endpointApproved /
                                endpointCoverage.summary.endpointTotal) *
                                100,
                            )
                      }
                      size="small"
                      strokeColor="var(--tm-success)"
                    />
                    <Space wrap size={4} style={{ marginTop: 6 }}>
                      <Tag color="green">
                        {t('已覆盖 {count}', { count: endpointCoverage.summary.endpointApproved })}
                      </Tag>
                      <Tag color="blue">
                        {t('仅草稿 {count}', { count: endpointCoverage.summary.endpointDraftOnly })}
                      </Tag>
                      <Tag
                        color={
                          endpointCoverage.summary.endpointUncovered > 0 ? 'orange' : 'default'
                        }
                      >
                        {t('未覆盖 {count}', { count: endpointCoverage.summary.endpointUncovered })}
                      </Tag>
                      {endpointCoverage.summary.highRiskUncovered > 0 && (
                        <Tag color="red">
                          {t('高风险未覆盖 {count}', {
                            count: endpointCoverage.summary.highRiskUncovered,
                          })}
                        </Tag>
                      )}
                      <Button
                        type="link"
                        size="small"
                        style={{ paddingInline: 0 }}
                        onClick={() => onNavigateTab('endpoints')}
                      >
                        {t('查看接口覆盖详情')}
                      </Button>
                    </Space>
                  </div>
                )}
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
                    {t('接口列表')}
                  </Button>
                  <Button size="small" onClick={() => onNavigateTab('flows')}>
                    {t('业务流')}
                  </Button>
                </Space>
              </>
            ) : (
              <Empty description={t('尚未接入系统')}>
                <Space wrap>
                  <SystemModelActions projectId={projectId} role={role} size="small" />
                </Space>
              </Empty>
            )}
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card
            title={t('报告概览')}
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('runs')}>
                {t('查看测试报告')}
              </Button>
            }
          >
            <OverviewStatGrid
              items={[
                { label: t('报告数'), value: counts.runs },
                { label: t('成功'), value: counts.runsSucceeded, color: 'var(--tm-success)' },
                { label: t('失败'), value: counts.runsFailed, color: 'var(--tm-danger)' },
              ]}
            />
            {overview.recentRuns.length === 0 ? (
              <Typography.Text type="secondary">{t('暂无运行报告')}</Typography.Text>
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
                        <Tag color={meta.color}>{t(meta.label)}</Tag>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {formatDateTime(run.createdAt)}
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
            title={t('缺陷概览')}
            style={{ height: '100%' }}
            extra={
              <Button type="link" size="small" onClick={() => onNavigateTab('defects')}>
                {t('查看缺陷管理')}
              </Button>
            }
          >
            <OverviewStatGrid
              items={[
                {
                  label: t('未关闭'),
                  value: counts.openDefects,
                  color: counts.openDefects > 0 ? 'var(--tm-danger)' : undefined,
                },
                { label: t('缺陷总数'), value: counts.defects },
                {
                  label: t('高优先级未关闭'),
                  value: counts.openHighDefects,
                  color: counts.openHighDefects > 0 ? 'var(--tm-warning)' : undefined,
                },
              ]}
            />
            <Typography.Paragraph
              type="secondary"
              style={{ fontSize: 12, lineHeight: 1.65, marginBottom: 0 }}
            >
              {t('缺陷在「缺陷管理」中流转；运行失败结果可直接创建缺陷并回溯证据。')}
            </Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      <Card
        id="overview-generation-tasks"
        title={t('任务列表')}
        style={{ marginBottom: 16 }}
        extra={
          <Space>
            <Button size="small" onClick={() => history.push(`/tasks?projectId=${projectId}`)}>
              {t('查看全部任务')}
            </Button>
            <Button size="small" onClick={() => onNavigateTab('test-plans')}>
              {t('生成测试计划')}
            </Button>
            <Button size="small" onClick={() => onNavigateTab('test-cases')}>
              {t('生成接口用例')}
            </Button>
          </Space>
        }
      >
        {tasks.length === 0 ? (
          <Empty description={t('暂无任务，可在「测试计划」或「接口列表」中发起 AI 生成')} />
        ) : (
          <Table<GenerationTask>
            rowKey="id"
            size="small"
            loading={tasksLoading}
            dataSource={tasks}
            pagination={{ pageSize: 5 }}
            scroll={{ x: 1180 }}
            columns={[
              {
                title: t('类型'),
                dataIndex: 'type',
                width: 120,
                render: (value: string) =>
                  t(
                    (
                      {
                        test_plan: '测试计划',
                        api_cases: '接口用例',
                        test_suites: '测试套件',
                        test_data_sets: '测试数据',
                        business_flows: '业务流',
                        endpoint_schemas: '接口模型补全',
                      } as Record<string, string>
                    )[value] ?? value,
                  ),
              },
              {
                title: t('状态'),
                dataIndex: 'status',
                width: 100,
                render: (value: string) => {
                  const meta = TASK_STATUS_META[value] ?? { label: value, color: 'default' };
                  return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                },
              },
              {
                title: t('进度'),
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
              {
                title: t('阶段'),
                dataIndex: 'stage',
                width: 180,
                render: (value: string) => (
                  <EllipsisText title={value || '-'}>{value || '-'}</EllipsisText>
                ),
              },
              {
                title: t('结果 / 错误'),
                width: 320,
                render: (_, record) => {
                  let summary = '-';
                  let danger = false;
                  if (record.error) {
                    danger = true;
                    summary = record.error;
                  } else {
                    const result = record.result ?? {};
                    if (record.type === 'test_plan' && result.planId) {
                      const riskLevel = result.riskLevel ? String(result.riskLevel) : '';
                      summary = t('计划已生成（{riskLevel}）', {
                        riskLevel: riskLevel ? enumLabel('riskLevel', riskLevel, t) : '-',
                      });
                    } else if (record.type === 'api_cases' && record.status === 'succeeded') {
                      summary = t('生成 {generated} / 采纳候选 {saved} / 拒绝 {rejected}', {
                        generated: result.generatedCount ?? 0,
                        saved: result.savedCount ?? 0,
                        rejected: result.rejectedCount ?? 0,
                      });
                    } else if (record.type === 'test_suites' && record.status === 'succeeded') {
                      summary = t('生成并保存 {count} 个套件', {
                        count: result.savedCount ?? 0,
                      });
                    } else if (record.type === 'test_data_sets' && record.status === 'succeeded') {
                      summary = t('生成并保存 {count} 个数据集', {
                        count: result.savedCount ?? 0,
                      });
                    } else if (record.type === 'business_flows' && record.status === 'succeeded') {
                      summary = t('分析并生成 {count} 条业务流（模型 v{version}）', {
                        count: result.savedCount ?? 0,
                        version: result.modelVersion ?? '-',
                      });
                    } else if (
                      record.type === 'endpoint_schemas' &&
                      record.status === 'succeeded'
                    ) {
                      const updated = Number(result.updatedCount ?? 0);
                      const remaining = Number(result.remainingCount ?? 0);
                      if (updated > 0) {
                        summary =
                          remaining > 0
                            ? t(
                                '补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），仍有 {remaining} 个待补全',
                                { updated, remaining, version: result.modelVersion ?? '-' },
                              )
                            : t(
                                '补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），已全部补全',
                                { updated, version: result.modelVersion ?? '-' },
                              );
                      } else {
                        summary = String(result.message ?? t('接口模型已完整'));
                      }
                    } else if (
                      record.type === 'managed_environment' &&
                      record.status === 'succeeded'
                    ) {
                      summary = t('已生成托管环境「{name}」', {
                        name: String(result.environmentName ?? '-'),
                      });
                    }
                  }
                  return (
                    <EllipsisText
                      title={summary}
                      style={{ color: danger ? 'var(--tm-danger)' : undefined }}
                    >
                      {summary}
                    </EllipsisText>
                  );
                },
              },
              {
                title: t('创建时间'),
                dataIndex: 'createdAt',
                width: 170,
                render: (value: string) => formatDateTime(value),
              },
              {
                title: t('操作'),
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
                        {t('取消')}
                      </Button>
                    )}
                    {['failed', 'cancelled'].includes(record.status) && (
                      <Button
                        type="link"
                        size="small"
                        onClick={() => retryTaskMutation.mutate(record.id)}
                      >
                        {t('重试')}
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
            {t('生成任务正在后台执行，完成后会自动刷新本页与相关资产。')}
          </Typography.Text>
        )}
      </Card>

      <Card
        title={t('变更同步')}
        extra={<ProjectSyncTag status={sync.status} sync={sync} />}
        style={{ marginBottom: 8 }}
      >
        <ChangesPanel
          projectId={projectId}
          role={role}
          defaultRepoUrl={project.repoUrl}
          defaultBranch={project.repoBranch}
          onNavigateTab={onNavigateTab}
        />
      </Card>

      <Modal
        title={t('编辑项目')}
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
            label={t('项目名称')}
            name="name"
            rules={[{ required: true, message: t('请输入项目名称') }]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
          <GitRepoFields mode={editRepoMode} onModeChange={setEditRepoMode} />
          <Form.Item
            label={t('Git 分支（可选）')}
            name="repoBranch"
            extra={t('留空时使用仓库默认分支；扫描仓库与变更检测都会直接使用这里配置的地址和分支')}
          >
            <Input placeholder={t('例如：main')} maxLength={120} />
          </Form.Item>
        </Form>
      </Modal>

      <DeleteProjectModal
        open={deleteOpen}
        project={{ id: projectId, name: project.name }}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => history.push('/projects')}
      />
    </div>
  );
}

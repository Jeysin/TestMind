import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel } from '@/i18n/enums';
import {
  type ChangeEvent,
  type ChangeEventChange,
  changesApi,
  endpointCoverageApi,
  environmentsApi,
  type ImpactItemView,
  type UpdateProposal,
} from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';

const EVENT_STATUS_META: Record<string, { label: string; color: string }> = {
  received: { label: '待分析', color: 'blue' },
  analyzing: { label: '分析中', color: 'processing' },
  analyzed: { label: '已分析', color: 'green' },
  applied: { label: '已应用', color: 'purple' },
  failed: { label: '失败', color: 'red' },
};

const SEVERITY_META: Record<string, { label: string; color: string }> = {
  breaking: { label: '破坏性', color: 'red' },
  non_breaking: { label: '非破坏性', color: 'blue' },
  info: { label: '提示', color: 'default' },
};

const IMPACT_CATEGORY_META: Record<string, { label: string; color: string }> = {
  will_fail: { label: '会失败', color: 'red' },
  assertion_update: { label: '断言需更新', color: 'orange' },
  coverage_gap: { label: '可新增覆盖', color: 'green' },
  needs_review: { label: '需人工确认', color: 'gold' },
  unaffected: { label: '不受影响', color: 'default' },
};

const PROPOSAL_STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待处理', color: 'blue' },
  accepted: { label: '已接受', color: 'green' },
  rejected: { label: '已拒绝', color: 'default' },
};

const CHANGE_KIND_LABELS: Record<string, string> = {
  endpoint_removed: '删除接口',
  endpoint_added: '新增接口',
  status_code_changed: '状态码变更',
  security_changed: '鉴权变更',
  parameter_added: '新增参数',
  parameter_removed: '删除参数',
  parameter_required: '参数必填变更',
  parameter_changed: '参数变更',
  request_field_added: '新增请求字段',
  request_field_removed: '删除请求字段',
  request_field_type_changed: '请求字段类型变更',
  request_field_required_added: '请求字段必填变更',
  request_field_required_removed: '请求字段可选变更',
  request_field_enum_changed: '请求字段枚举变更',
  response_field_added: '新增响应字段',
  response_field_removed: '删除响应字段',
  response_field_type_changed: '响应字段类型变更',
  response_field_required_added: '响应字段必返变更',
  response_field_required_removed: '响应字段必返移除',
  response_field_enum_changed: '响应字段枚举变更',
  schema_changed: 'Schema 变更',
  code_file_changed: '文件变更',
  degraded: '降级分析',
};

function formatValue(value: unknown): string {
  if (value === undefined) return '-';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
}

interface OpenApiFormValues {
  content?: string;
  url?: string;
  filename?: string;
  apply?: boolean;
}

interface GitFormValues {
  baseCommit: string;
  headCommit: string;
}

export function ChangesPanel({
  projectId,
  role,
  defaultRepoUrl,
  defaultBranch,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  defaultRepoUrl?: string;
  defaultBranch?: string;
  onNavigateTab?: (key: string) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canManage = role === 'owner' || role === 'admin';
  const [filters, setFilters] = useState<{ status?: string; source?: string }>({});
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [syncMode, setSyncMode] = useState<'openapi' | 'git' | null>(null);
  const [webhookInfo, setWebhookInfo] = useState<{
    secret: string;
    webhookPath: string;
  } | null>(null);
  const [proposalId, setProposalId] = useState<string | null>(null);
  const [runEnvId, setRunEnvId] = useState<string | undefined>();
  const [openapiForm] = Form.useForm<OpenApiFormValues>();
  const [gitForm] = Form.useForm<GitFormValues>();

  const eventsQuery = useQuery({
    queryKey: ['project', projectId, 'change-events', filters],
    queryFn: () => changesApi.listEvents(projectId, { ...filters, pageSize: 50 }),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'received' || item.status === 'analyzing')
        ? 1500
        : false;
    },
  });
  const eventDetailQuery = useQuery({
    queryKey: ['project', projectId, 'change-events', 'detail', selectedEventId],
    queryFn: () => changesApi.getEvent(projectId, selectedEventId as string),
    enabled: Boolean(selectedEventId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'received' || status === 'analyzing' ? 1500 : false;
    },
  });
  const proposalQuery = useQuery({
    queryKey: ['project', projectId, 'update-proposals', 'detail', proposalId],
    queryFn: () => changesApi.getProposal(projectId, proposalId as string),
    enabled: Boolean(proposalId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const endpointCoverageQuery = useQuery({
    queryKey: ['project', projectId, 'endpoint-coverage'],
    queryFn: () => endpointCoverageApi.get(projectId),
  });
  const endpointCoverage = endpointCoverageQuery.data;

  const refreshEvents = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'change-events'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'endpoint-coverage'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  const openapiMutation = useMutation({
    mutationFn: (values: OpenApiFormValues) =>
      changesApi.syncOpenApi(projectId, {
        ...(values.content?.trim() ? { content: values.content } : {}),
        ...(values.url?.trim() ? { url: values.url.trim() } : {}),
        ...(values.filename?.trim() ? { filename: values.filename.trim() } : {}),
        ...(values.apply ? { apply: true } : {}),
      }),
    onSuccess: (event) => {
      message.success(t('分析完成：{title}', { title: event.summary || event.title }));
      setSyncMode(null);
      openapiForm.resetFields();
      refreshEvents();
      setSelectedEventId(event.id);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const gitMutation = useMutation({
    mutationFn: (values: GitFormValues) =>
      changesApi.syncGit(projectId, {
        baseCommit: values.baseCommit,
        headCommit: values.headCommit,
      }),
    onSuccess: (event) => {
      message.success(t('分析完成：{title}', { title: event.summary || event.title }));
      setSyncMode(null);
      gitForm.resetFields();
      refreshEvents();
      setSelectedEventId(event.id);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const webhookMutation = useMutation({
    mutationFn: () => changesApi.rotateWebhookSecret(projectId),
    onSuccess: (data) => {
      setWebhookInfo({ secret: data.secret, webhookPath: data.webhookPath });
      message.success(t('Webhook 密钥已生成，请妥善保存'));
    },
    onError: (error: Error) => message.error(error.message),
  });

  const reanalyzeMutation = useMutation({
    mutationFn: (eventId: string) => changesApi.reanalyze(projectId, eventId),
    onSuccess: () => {
      message.success(t('重新分析完成'));
      refreshEvents();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const applyMutation = useMutation({
    mutationFn: (eventId: string) => changesApi.apply(projectId, eventId),
    onSuccess: (result) => {
      message.success(
        result.alreadyApplied
          ? t('该事件已应用为接口模型 v{version}', { version: result.model.version })
          : t('已应用为接口模型 v{version}', { version: result.model.version }),
      );
      refreshEvents();
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runAffectedMutation = useMutation({
    mutationFn: (eventId: string) =>
      changesApi.runAffected(projectId, eventId, {
        ...(runEnvId ? { environmentId: runEnvId } : {}),
      }),
    onSuccess: (result) => {
      const created = result.runs.filter((item) => item.run).length;
      if (result.runs.length === 0) {
        message.info(t('没有找到包含受影响用例的套件'));
      } else {
        message.success(t('已触发 {count} 个受影响套件运行', { count: created }));
      }
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const acceptProposalMutation = useMutation({
    mutationFn: (id: string) => changesApi.acceptProposal(projectId, id, {}),
    onSuccess: (result) => {
      message.success(
        t('已应用建议：{method} {path} · {name}（v{version}）', {
          method: result.case.method,
          path: result.case.path,
          name: result.case.name,
          version: result.case.version,
        }),
      );
      setProposalId(null);
      refreshEvents();
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const rejectProposalMutation = useMutation({
    mutationFn: (id: string) => changesApi.rejectProposal(projectId, id),
    onSuccess: () => {
      message.success(t('已拒绝更新建议'));
      setProposalId(null);
      refreshEvents();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const events = eventsQuery.data?.items ?? [];
  const detail = eventDetailQuery.data;
  const proposal = proposalQuery.data;
  const environments = environmentsQuery.data?.items ?? [];

  const copyText = async (text: string) => {
    if (await copyToClipboard(text)) {
      message.success(t('已复制'));
    } else {
      message.warning(t('复制失败，请手动复制'));
    }
  };

  const webhookUrl = webhookInfo ? `${window.location.origin}${webhookInfo.webhookPath}` : '';

  return (
    <div>
      <Space wrap style={{ marginBottom: 16 }}>
        <Button type="primary" disabled={!canEdit} onClick={() => setSyncMode('openapi')}>
          {t('同步 OpenAPI 变更')}
        </Button>
        <Tooltip title={defaultRepoUrl ? undefined : t('请先在项目概览中配置 Git 仓库地址与分支')}>
          <Button
            disabled={!canEdit || !defaultRepoUrl}
            onClick={() => {
              gitForm.resetFields();
              setSyncMode('git');
            }}
          >
            {t('检测代码变更')}
          </Button>
        </Tooltip>
        <Button
          disabled={!canManage}
          loading={webhookMutation.isPending}
          onClick={() => webhookMutation.mutate()}
        >
          {t('Webhook 密钥')}
        </Button>
        <Button onClick={() => refreshEvents()}>{t('刷新')}</Button>
        <Select
          allowClear
          placeholder={t('事件状态')}
          style={{ width: 130 }}
          value={filters.status}
          onChange={(value) => setFilters((prev) => ({ ...prev, status: value }))}
          options={Object.entries(EVENT_STATUS_META).map(([value, meta]) => ({
            value,
            label: t(meta.label),
          }))}
        />
        <Select
          allowClear
          placeholder={t('变更来源')}
          style={{ width: 130 }}
          value={filters.source}
          onChange={(value) => setFilters((prev) => ({ ...prev, source: value }))}
          options={[
            { value: 'openapi', label: 'OpenAPI' },
            { value: 'git', label: t('Git 代码') },
          ]}
        />
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('共 {count} 条变更事件', { count: events.length })}
        </span>
      </Space>

      <Table<ChangeEvent>
        rowKey="id"
        loading={eventsQuery.isLoading}
        dataSource={events}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1400 }}
        columns={[
          {
            title: t('变更事件'),
            render: (_, record) => (
              <div>
                <div style={{ fontWeight: 600 }}>{record.title}</div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {record.summary}
                </div>
              </div>
            ),
          },
          {
            title: t('来源'),
            width: 150,
            render: (_, record) => (
              <div>
                <Tag color={record.source === 'git' ? 'purple' : 'blue'}>{record.source}</Tag>
                <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {record.provider} · {record.eventType}
                </span>
              </div>
            ),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => {
              const meta = EVENT_STATUS_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{t(meta.label)}</Tag>;
            },
          },
          {
            title: t('变更'),
            width: 180,
            render: (_, record) => {
              const summary = record.diff?.summary;
              return (
                <div>
                  <div>
                    {t('共 {count} 项', { count: summary?.total ?? 0 })} ·{' '}
                    <Tag color="red">{t('破坏性 {count}', { count: summary?.breaking ?? 0 })}</Tag>
                  </div>
                  {record.diff?.degraded && <Tag color="gold">{t('降级分析')}</Tag>}
                </div>
              );
            },
          },
          {
            title: t('影响用例'),
            width: 220,
            render: (_, record) => {
              const summary = record.impact?.summary;
              return (
                <Space size={4} wrap>
                  <Tag color="red">{t('会失败 {count}', { count: summary?.willFail ?? 0 })}</Tag>
                  <Tag color="orange">
                    {t('断言 {count}', { count: summary?.assertionUpdate ?? 0 })}
                  </Tag>
                  <Tag color="gold">
                    {t('待确认 {count}', { count: summary?.needsReview ?? 0 })}
                  </Tag>
                  <Tag color="green">{t('新增 {count}', { count: summary?.coverageGap ?? 0 })}</Tag>
                </Space>
              );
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
            width: 100,
            fixed: 'right',
            render: (_, record) => (
              <Button type="link" size="small" onClick={() => setSelectedEventId(record.id)}>
                {t('查看详情')}
              </Button>
            ),
          },
        ]}
      />

      <Drawer
        title={detail ? t('变更事件：{title}', { title: detail.title }) : t('变更事件详情')}
        open={Boolean(selectedEventId)}
        onClose={() => setSelectedEventId(null)}
        width={1080}
        destroyOnHidden
      >
        {eventDetailQuery.isLoading || !detail ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color={(EVENT_STATUS_META[detail.status] ?? { color: 'default' }).color}>
                {t((EVENT_STATUS_META[detail.status] ?? { label: detail.status }).label)}
              </Tag>
              <Tag color={detail.source === 'git' ? 'purple' : 'blue'}>
                {detail.source} / {detail.provider}
              </Tag>
              {detail.diff?.engine && (
                <Tag>{t('引擎：{engine}', { engine: detail.diff.engine })}</Tag>
              )}
              {detail.diff?.degraded && <Tag color="gold">{t('降级分析')}</Tag>}
            </Space>

            <Space wrap style={{ marginBottom: 12 }}>
              {canEdit && (
                <Button
                  loading={reanalyzeMutation.isPending}
                  onClick={() => reanalyzeMutation.mutate(detail.id)}
                >
                  {t('重新分析')}
                </Button>
              )}
              {canEdit &&
                detail.source === 'openapi' &&
                detail.status === 'analyzed' &&
                !detail.appliedModelId && (
                  <Button
                    type="primary"
                    loading={applyMutation.isPending}
                    onClick={() => applyMutation.mutate(detail.id)}
                  >
                    {t('应用为新接口模型版本')}
                  </Button>
                )}
              {canEdit && (
                <Space.Compact>
                  <Select
                    allowClear
                    placeholder={t('选择环境')}
                    style={{ width: 180 }}
                    value={runEnvId}
                    onChange={setRunEnvId}
                    options={environments.map((env) => ({
                      value: env.id,
                      label: `${env.name} · ${env.baseUrl || t('未配置 baseUrl')}`,
                    }))}
                  />
                  <Button
                    loading={runAffectedMutation.isPending}
                    onClick={() => runAffectedMutation.mutate(detail.id)}
                  >
                    {t('重跑受影响套件')}
                  </Button>
                </Space.Compact>
              )}
            </Space>

            {detail.error && (
              <Alert type="error" showIcon message={detail.error} style={{ marginBottom: 12 }} />
            )}
            {detail.diff?.degraded && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('已降级为文件级影响分析（置信度 {percent}%）', {
                  percent: Math.round((detail.diff.confidence ?? 0) * 100),
                })}
                description={
                  <div>
                    <div>{detail.diff.degradedReason ?? t('变更无法解析，需人工确认影响范围')}</div>
                    {detail.diff.aiAnalysis?.summary && (
                      <div style={{ marginTop: 4 }}>
                        {t('AI 语义分析（{provider}/{model}）：{summary}', {
                          provider: detail.diff.aiAnalysis.provider,
                          model: detail.diff.aiAnalysis.model,
                          summary: detail.diff.aiAnalysis.summary,
                        })}
                      </div>
                    )}
                  </div>
                }
              />
            )}
            {detail.diff?.fallbackReason && (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                message={detail.diff.fallbackReason}
              />
            )}

            <Descriptions size="small" bordered column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('事件 ID')} span={2}>
                {detail.id}
              </Descriptions.Item>
              <Descriptions.Item label={t('摘要')} span={2}>
                {detail.summary || '-'}
              </Descriptions.Item>
              {detail.source === 'git' && (
                <>
                  <Descriptions.Item label={t('仓库')}>
                    {detail.repository || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('分支')}>{detail.branch || '-'}</Descriptions.Item>
                  <Descriptions.Item label={t('提交范围')}>
                    {detail.baseCommit?.slice(0, 8) || '-'} →{' '}
                    {detail.headCommit?.slice(0, 8) || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('投递 ID')}>
                    {detail.deliveryId || '-'}
                  </Descriptions.Item>
                </>
              )}
              <Descriptions.Item label={t('创建时间')}>
                {formatDateTime(detail.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('分析时间')}>
                {formatDateTime(detail.analyzedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('应用状态')} span={2}>
                {detail.appliedModelId ? (
                  <Tag color="purple">
                    {t('已应用为接口模型（{id}）', { id: detail.appliedModelId })}
                  </Tag>
                ) : (
                  t('未应用')
                )}
              </Descriptions.Item>
            </Descriptions>

            <Card
              size="small"
              title={t('变更清单（共 {total} 项，破坏性 {breaking} 项）', {
                total: detail.diff?.summary?.total ?? 0,
                breaking: detail.diff?.summary?.breaking ?? 0,
              })}
              style={{ marginBottom: 12 }}
            >
              <Table<ChangeEventChange>
                rowKey="id"
                size="small"
                pagination={{ pageSize: 10 }}
                dataSource={detail.diff?.changes ?? []}
                columns={[
                  {
                    title: t('级别'),
                    dataIndex: 'severity',
                    width: 90,
                    render: (value: string) => {
                      const meta = SEVERITY_META[value] ?? { label: value, color: 'default' };
                      return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                    },
                  },
                  {
                    title: t('类型'),
                    dataIndex: 'kind',
                    width: 130,
                    render: (value: string) => t(CHANGE_KIND_LABELS[value] ?? value),
                  },
                  {
                    title: t('接口'),
                    width: 190,
                    render: (_, record) =>
                      record.method || record.path ? (
                        <span>
                          {record.method && <Tag color="blue">{record.method}</Tag>}
                          {record.path}
                        </span>
                      ) : (
                        '-'
                      ),
                  },
                  {
                    title: t('字段 / 参数'),
                    width: 140,
                    render: (_, record) => {
                      if (record.parameter) {
                        return `${record.parameterIn ?? ''}:${record.parameter}`;
                      }
                      return record.field ?? '-';
                    },
                  },
                  { title: t('说明'), dataIndex: 'description' },
                  {
                    title: t('变更前 → 后'),
                    width: 180,
                    render: (_, record) =>
                      record.before !== undefined || record.after !== undefined
                        ? `${formatValue(record.before)} → ${formatValue(record.after)}`
                        : '-',
                  },
                ]}
              />
            </Card>

            <Card
              size="small"
              title={t('影响分析')}
              style={{ marginBottom: 12 }}
              extra={
                onNavigateTab ? (
                  <Button type="link" size="small" onClick={() => onNavigateTab('endpoints')}>
                    {t('查看接口覆盖状态')}
                  </Button>
                ) : null
              }
            >
              {endpointCoverage && endpointCoverage.summary.endpointTotal > 0 && (
                <Space wrap size={6} style={{ marginBottom: 8 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('当前项目接口覆盖：')}
                  </Typography.Text>
                  <Tag color="green">
                    {t('已覆盖 {count}', { count: endpointCoverage.summary.endpointApproved })}
                  </Tag>
                  <Tag color="blue">
                    {t('仅草稿 {count}', { count: endpointCoverage.summary.endpointDraftOnly })}
                  </Tag>
                  <Tag
                    color={endpointCoverage.summary.endpointUncovered > 0 ? 'orange' : 'default'}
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
                </Space>
              )}
              <Space wrap size={20} style={{ marginBottom: 8 }}>
                <Statistic
                  title={t('受影响用例')}
                  value={detail.impact?.summary?.affectedCases ?? 0}
                />
                <Statistic title={t('会失败')} value={detail.impact?.summary?.willFail ?? 0} />
                <Statistic
                  title={t('断言需更新')}
                  value={detail.impact?.summary?.assertionUpdate ?? 0}
                />
                <Statistic
                  title={t('需人工确认')}
                  value={detail.impact?.summary?.needsReview ?? 0}
                />
                <Statistic
                  title={t('可新增覆盖')}
                  value={detail.impact?.summary?.coverageGap ?? 0}
                />
                <Statistic title={t('不受影响')} value={detail.impact?.summary?.unaffected ?? 0} />
              </Space>
              {(detail.impact?.summary?.flowsAffected?.length ?? 0) > 0 && (
                <div style={{ marginBottom: 6 }}>
                  <Typography.Text type="secondary">{t('受影响业务流：')}</Typography.Text>
                  <Space wrap size={4}>
                    {detail.impact.summary.flowsAffected.map((flow) => (
                      <Tag key={flow} color="blue">
                        {flow}
                      </Tag>
                    ))}
                  </Space>
                </div>
              )}
              <Table<ImpactItemView>
                rowKey={(record) =>
                  `${record.caseId ?? 'gap'}-${record.method}-${record.path}-${record.category}`
                }
                size="small"
                pagination={{ pageSize: 10 }}
                dataSource={detail.impact?.items ?? []}
                columns={[
                  {
                    title: t('分类'),
                    dataIndex: 'category',
                    width: 110,
                    render: (value: string) => {
                      const meta = IMPACT_CATEGORY_META[value] ?? {
                        label: value,
                        color: 'default',
                      };
                      return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                    },
                  },
                  {
                    title: t('用例'),
                    render: (_, record) => (
                      <div>
                        <div>
                          {record.method && <Tag color="blue">{record.method}</Tag>}
                          {record.path}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                          {record.caseName}
                          {record.caseVersion != null ? ` · v${record.caseVersion}` : ''}
                          {record.scenario ? ` · ${enumLabel('scenario', record.scenario, t)}` : ''}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: t('置信度'),
                    dataIndex: 'confidence',
                    width: 80,
                    render: (value: number) => `${Math.round((value ?? 0) * 100)}%`,
                  },
                  {
                    title: t('理由'),
                    render: (_, record) => (
                      <div style={{ fontSize: 12 }}>{record.reasons.join(t('；'))}</div>
                    ),
                  },
                  {
                    title: t('追踪'),
                    width: 180,
                    render: (_, record) => (
                      <Space wrap size={2}>
                        {record.flows.length === 0 ? (
                          <span style={{ color: 'var(--tm-text-tertiary)' }}>-</span>
                        ) : (
                          record.flows.map((flow) => (
                            <Tag key={flow} color="blue">
                              {flow}
                            </Tag>
                          ))
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            </Card>

            <Card
              size="small"
              title={t('更新建议（{count}）', { count: detail.proposals?.length ?? 0 })}
            >
              <Table<UpdateProposal>
                rowKey="id"
                size="small"
                pagination={{ pageSize: 10 }}
                dataSource={detail.proposals ?? []}
                columns={[
                  {
                    title: t('类型'),
                    dataIndex: 'type',
                    width: 100,
                    render: (value: string) => (
                      <Tag color={value === 'new_case' ? 'green' : 'blue'}>
                        {value === 'new_case' ? t('新增用例') : t('更新用例')}
                      </Tag>
                    ),
                  },
                  {
                    title: t('建议'),
                    render: (_, record) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{record.title}</div>
                        <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                          {record.rationale}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                          {t('来源：{provider}/{model} · {promptVersion}', {
                            provider: record.provider,
                            model: record.model,
                            promptVersion: record.promptVersion,
                          })}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: t('状态'),
                    dataIndex: 'status',
                    width: 90,
                    render: (value: string) => {
                      const meta = PROPOSAL_STATUS_META[value] ?? {
                        label: value,
                        color: 'default',
                      };
                      return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                    },
                  },
                  {
                    title: t('置信度'),
                    dataIndex: 'confidence',
                    width: 80,
                    render: (value: number) => `${Math.round((value ?? 0) * 100)}%`,
                  },
                  {
                    title: t('版本'),
                    width: 100,
                    render: (_, record) => (
                      <span style={{ fontSize: 12 }}>
                        {record.currentVersion ? `v${record.currentVersion} → ` : ''}
                        {record.appliedVersion ? `v${record.appliedVersion}` : '-'}
                      </span>
                    ),
                  },
                  {
                    title: t('操作'),
                    width: 210,
                    render: (_, record) => (
                      <Space size={0} wrap>
                        <Button type="link" size="small" onClick={() => setProposalId(record.id)}>
                          {t('查看 Diff')}
                        </Button>
                        {canEdit && record.status === 'pending' && (
                          <>
                            <Button
                              type="link"
                              size="small"
                              loading={acceptProposalMutation.isPending}
                              onClick={() => acceptProposalMutation.mutate(record.id)}
                            >
                              {t('接受')}
                            </Button>
                            <Popconfirm
                              title={t('确定拒绝该更新建议？')}
                              onConfirm={() => rejectProposalMutation.mutate(record.id)}
                            >
                              <Button type="link" danger size="small">
                                {t('拒绝')}
                              </Button>
                            </Popconfirm>
                          </>
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            </Card>
          </div>
        )}
      </Drawer>

      <Modal
        title={t('同步 OpenAPI 变更')}
        open={syncMode === 'openapi'}
        onCancel={() => setSyncMode(null)}
        onOk={() => openapiForm.submit()}
        confirmLoading={openapiMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={openapiForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => openapiMutation.mutate(values)}
        >
          <Form.Item label={t('OpenAPI 内容（粘贴 YAML / JSON）')} name="content">
            <Input.TextArea rows={10} placeholder={t('粘贴新的 OpenAPI 文档内容')} />
          </Form.Item>
          <Form.Item label={t('OpenAPI URL（与内容二选一）')} name="url">
            <Input placeholder="https://example.com/openapi.yaml" />
          </Form.Item>
          <Form.Item label={t('文件名')} name="filename">
            <Input placeholder={t('如 todo-api-v2.yaml')} />
          </Form.Item>
          <Form.Item name="apply" valuePropName="checked">
            <Checkbox>{t('分析完成后同时应用为新接口模型版本')}</Checkbox>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('检测代码变更')}
        open={syncMode === 'git'}
        onCancel={() => setSyncMode(null)}
        onOk={() => gitForm.submit()}
        confirmLoading={gitMutation.isPending}
        width={640}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('使用项目配置的 Git 仓库：{url}', { url: defaultRepoUrl ?? '' })}
          description={t('分支：{branch}（在项目概览中修改）', {
            branch: defaultBranch || t('默认分支'),
          })}
        />
        <Form
          form={gitForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => gitMutation.mutate(values)}
        >
          <Form.Item
            label={t('基准提交（base commit）')}
            name="baseCommit"
            rules={[{ required: true, message: t('请输入基准提交 SHA') }]}
          >
            <Input placeholder="base commit SHA" />
          </Form.Item>
          <Form.Item
            label={t('目标提交（head commit）')}
            name="headCommit"
            rules={[{ required: true, message: t('请输入目标提交 SHA') }]}
          >
            <Input placeholder="head commit SHA" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('Git Webhook 密钥与地址')}
        open={Boolean(webhookInfo)}
        onCancel={() => setWebhookInfo(null)}
        footer={
          <Space>
            <Button loading={webhookMutation.isPending} onClick={() => webhookMutation.mutate()}>
              {t('重新生成密钥')}
            </Button>
            <Button type="primary" onClick={() => setWebhookInfo(null)}>
              {t('关闭')}
            </Button>
          </Space>
        }
        width={720}
        destroyOnHidden
      >
        {webhookInfo && (
          <div>
            <div style={{ marginBottom: 8 }}>{t('Webhook 地址（POST）：')}</div>
            <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
              <Input readOnly value={webhookUrl} />
              <Button onClick={() => void copyText(webhookUrl)}>{t('复制')}</Button>
            </Space.Compact>
            <div style={{ marginBottom: 8 }}>{t('签名密钥（请妥善保存，仅显示本次）：')}</div>
            <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
              <Input readOnly value={webhookInfo.secret} />
              <Button onClick={() => void copyText(webhookInfo.secret)}>{t('复制')}</Button>
            </Space.Compact>
            <Alert
              type="info"
              showIcon
              message={t('支持的签名方式')}
              description={
                <div style={{ fontSize: 12, lineHeight: '22px' }}>
                  <div>
                    {t('GitHub：请求头')}{' '}
                    <code>x-hub-signature-256: sha256=&lt;HMAC-SHA256(body, secret)&gt;</code>
                    {t('，')}
                    <code>x-github-event</code>
                    {t('、')}
                    <code>x-github-delivery</code>
                  </div>
                  <div>
                    {t('GitLab：请求头')} <code>x-gitlab-token: &lt;secret&gt;</code>
                    {t('，')}
                    <code>x-gitlab-event</code>
                  </div>
                  <div>
                    {t('Gitee：请求头')} <code>x-gitee-token: &lt;secret&gt;</code>
                    {t('，')}
                    <code>x-gitee-event</code>
                  </div>
                  <div>
                    {t('通用：')}
                    <code>x-testmind-signature: &lt;HMAC-SHA256 hex&gt;</code>
                  </div>
                </div>
              }
            />
          </div>
        )}
      </Modal>

      <Modal
        title={proposal ? t('更新建议 — {title}', { title: proposal.title }) : t('更新建议')}
        open={Boolean(proposalId)}
        onCancel={() => setProposalId(null)}
        footer={
          <Space>
            <Button onClick={() => setProposalId(null)}>{t('关闭')}</Button>
            {canEdit && proposal?.status === 'pending' && (
              <>
                <Button
                  danger
                  loading={rejectProposalMutation.isPending}
                  onClick={() => proposal && rejectProposalMutation.mutate(proposal.id)}
                >
                  {t('拒绝')}
                </Button>
                <Button
                  type="primary"
                  loading={acceptProposalMutation.isPending}
                  onClick={() => proposal && acceptProposalMutation.mutate(proposal.id)}
                >
                  {t('接受并应用')}
                </Button>
              </>
            )}
          </Space>
        }
        width={960}
        destroyOnHidden
      >
        {proposalQuery.isLoading || !proposal ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Descriptions size="small" bordered column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('类型')}>
                {proposal.type === 'new_case' ? t('新增用例') : t('更新用例')}
              </Descriptions.Item>
              <Descriptions.Item label={t('状态')}>
                {t((PROPOSAL_STATUS_META[proposal.status] ?? { label: proposal.status }).label)}
              </Descriptions.Item>
              <Descriptions.Item label={t('置信度')}>
                {Math.round((proposal.confidence ?? 0) * 100)}%
              </Descriptions.Item>
              <Descriptions.Item label={t('分类')}>
                {t((IMPACT_CATEGORY_META[proposal.category] ?? { label: proposal.category }).label)}
              </Descriptions.Item>
              <Descriptions.Item label={t('来源')}>
                {proposal.provider}/{proposal.model} · {proposal.promptVersion}
              </Descriptions.Item>
              <Descriptions.Item label={t('用例版本')}>
                {proposal.currentVersion
                  ? t('当前 v{version}', { version: proposal.currentVersion })
                  : t('新增用例')}
                {proposal.appliedVersion
                  ? ` → ${t('已应用 v{version}', { version: proposal.appliedVersion })}`
                  : ''}
              </Descriptions.Item>
              <Descriptions.Item label={t('理由')} span={2}>
                {proposal.rationale || '-'}
              </Descriptions.Item>
            </Descriptions>

            <Card size="small" title={t('变更 Diff')} style={{ marginBottom: 12 }}>
              <Table
                rowKey={(record: { path: string; kind: string }) => `${record.path}-${record.kind}`}
                size="small"
                pagination={false}
                dataSource={proposal.diff ?? []}
                columns={[
                  { title: t('字段路径'), dataIndex: 'path', width: 200 },
                  {
                    title: t('变更'),
                    dataIndex: 'kind',
                    width: 90,
                    render: (value: string) => (
                      <Tag
                        color={value === 'added' ? 'green' : value === 'removed' ? 'red' : 'orange'}
                      >
                        {value}
                      </Tag>
                    ),
                  },
                  {
                    title: t('变更前'),
                    dataIndex: 'before',
                    render: (value: unknown) => (
                      <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
                    ),
                  },
                  {
                    title: t('变更后'),
                    dataIndex: 'after',
                    render: (value: unknown) => (
                      <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
                    ),
                  },
                ]}
              />
            </Card>

            <Card size="small" title={t('建议用例快照')}>
              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  maxHeight: 320,
                  overflow: 'auto',
                  background: '#f6f8fa',
                  fontSize: 12,
                }}
              >
                {prettyJson(proposal.proposedCase)}
              </pre>
            </Card>
          </div>
        )}
      </Modal>
    </div>
  );
}

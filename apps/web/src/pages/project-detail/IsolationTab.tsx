import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import {
  type DoubleInvocation,
  type DoubleItem,
  type DoubleTemplate,
  doublesApi,
  type EnvironmentSession,
  isolationApi,
} from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';

const TEMPLATE_COLOR: Record<string, string> = {
  http_stub: 'blue',
  sms: 'green',
  email: 'cyan',
  wechat: 'purple',
};

const STATUS_META: Record<string, { color: string; label: string }> = {
  draft: { color: 'gold', label: '草稿' },
  approved: { color: 'green', label: '已批准' },
  archived: { color: 'default', label: '已归档' },
};

const SESSION_META: Record<string, { color: string; label: string }> = {
  starting: { color: 'processing', label: '启动中' },
  running: { color: 'green', label: '运行中' },
  failed: { color: 'red', label: '失败' },
  stopped: { color: 'default', label: '已停止' },
};

const SUGGESTED_ENV_KEY: Record<string, string> = {
  wechat: 'WECHAT_API_BASE',
  sms: 'SMS_API_BASE',
  email: 'MAIL_API_BASE',
  http_stub: 'SERVICE_BASE_URL',
};

function defaultConfigText(template: DoubleTemplate): string {
  switch (template) {
    case 'sms':
      return JSON.stringify(
        {
          scenarios: [
            {
              id: 'rate_limit',
              name: '触发限流',
              fault: 'rate_limit',
              when: { contains: 'limit-me' },
            },
            { id: 'success', name: '正常成功', fault: 'none', default: true },
          ],
          defaultCode: '123456',
        },
        null,
        2,
      );
    case 'email':
      return JSON.stringify(
        {
          scenarios: [
            {
              id: 'error_5xx',
              name: '服务商异常',
              fault: 'error_5xx',
              when: { contains: 'fail-me' },
            },
            { id: 'success', name: '正常成功', fault: 'none', default: true },
          ],
          defaultCode: '123456',
        },
        null,
        2,
      );
    case 'wechat':
      return JSON.stringify(
        {
          scenarios: [
            { id: 'invalid', name: '无效 code', fault: 'invalid', when: { jsCode: 'bad-code' } },
            { id: 'success', name: '正常成功', fault: 'none', default: true },
          ],
          users: [{ jsCode: 'good-code', openid: 'openid-test-user' }],
        },
        null,
        2,
      );
    default:
      return JSON.stringify(
        {
          scenarios: [
            {
              id: 'error_5xx_once',
              name: '首次 503',
              fault: 'error_5xx',
              status: 503,
              when: { method: 'POST', path: '/example' },
              times: 1,
            },
            { id: 'success', name: '正常成功', fault: 'none', default: true },
          ],
          upstream: '',
          record: false,
        },
        null,
        2,
      );
  }
}

function defaultHostsText(template: DoubleTemplate): string {
  switch (template) {
    case 'sms':
      return 'sms.example.com';
    case 'email':
      return 'mail.example.com';
    case 'wechat':
      return 'api.weixin.qq.com';
    default:
      return '';
  }
}

interface DoubleFormValues {
  name: string;
  template: DoubleTemplate;
  hosts?: string;
  description?: string;
  configText: string;
}

export function IsolationTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canAdmin = role === 'owner' || role === 'admin';

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DoubleItem | null>(null);
  const [form] = Form.useForm<DoubleFormValues>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailConfigText, setDetailConfigText] = useState('');
  const [selectedRecorded, setSelectedRecorded] = useState<string[]>([]);
  const [preflightEnvId, setPreflightEnvId] = useState<string | undefined>(undefined);

  const overviewQuery = useQuery({
    queryKey: ['project', projectId, 'isolation'],
    queryFn: () => isolationApi.overview(projectId),
  });
  const overview = overviewQuery.data;
  const effectivePreflightEnvId = preflightEnvId ?? overview?.environments[0]?.id ?? undefined;
  const preflightQuery = useQuery({
    queryKey: ['project', projectId, 'isolation-preflight', effectivePreflightEnvId],
    queryFn: () => isolationApi.preflight(projectId, effectivePreflightEnvId),
    enabled: Boolean(effectivePreflightEnvId),
  });
  const preflight = preflightQuery.data;

  const selectedDouble = useMemo(
    () => overview?.doubles.find((item) => item.id === selectedId) ?? null,
    [overview, selectedId],
  );
  const selectedRow = useMemo(
    () => overview?.environments.find((item) => item.id === effectivePreflightEnvId),
    [overview, effectivePreflightEnvId],
  );

  const invocationsQuery = useQuery({
    queryKey: ['project', projectId, 'double-invocations', selectedId],
    queryFn: () => doublesApi.invocations(projectId, selectedId as string, { limit: 50 }),
    enabled: Boolean(selectedId),
  });
  const inboxQuery = useQuery({
    queryKey: ['project', projectId, 'double-inbox', selectedId],
    queryFn: () => doublesApi.inbox(projectId, selectedId as string, { limit: 20 }),
    enabled: Boolean(selectedId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation-preflight'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'double-invocations'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'double-inbox'] });
  };

  const actionMutation = useMutation({
    mutationFn: async (action: { type: string; double: DoubleItem }) => {
      const { type, double } = action;
      if (type === 'approve') return doublesApi.approve(projectId, double.id);
      if (type === 'archive') return doublesApi.archive(projectId, double.id);
      if (type === 'restore') return doublesApi.restore(projectId, double.id);
      return doublesApi.remove(projectId, double.id);
    },
    onSuccess: () => {
      message.success(t('操作成功'));
      refresh();
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('操作失败'));
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (values: DoubleFormValues) => {
      let config: unknown;
      try {
        config = values.configText?.trim() ? JSON.parse(values.configText) : undefined;
      } catch {
        throw new Error(t('配置必须是合法的 JSON'));
      }
      const hosts = (values.hosts ?? '')
        .split(/[\s,;]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (editing) {
        return doublesApi.update(projectId, editing.id, {
          name: values.name,
          description: values.description ?? '',
          hosts,
          config,
        });
      }
      return doublesApi.create(projectId, {
        name: values.name,
        template: values.template,
        description: values.description ?? '',
        hosts,
        config,
      });
    },
    onSuccess: (created) => {
      message.success(t('已保存（草稿需要批准后才会生效）'));
      setModalOpen(false);
      setEditing(null);
      refresh();
      if (created?.id && !editing) setSelectedId(created.id);
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('保存失败'));
    },
  });

  const configMutation = useMutation({
    mutationFn: async () => {
      if (!selectedDouble) return;
      let config: unknown;
      try {
        config = JSON.parse(detailConfigText);
      } catch {
        throw new Error(t('配置必须是合法的 JSON'));
      }
      return doublesApi.update(projectId, selectedDouble.id, { config });
    },
    onSuccess: () => {
      message.success(t('场景配置已保存'));
      refresh();
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('保存失败'));
    },
  });

  const promoteMutation = useMutation({
    mutationFn: async () => {
      if (!selectedDouble) return;
      return doublesApi.promote(projectId, selectedDouble.id, selectedRecorded);
    },
    onSuccess: (updated) => {
      message.success(t('已将录制记录提升为场景'));
      setSelectedRecorded([]);
      if (updated?.config) setDetailConfigText(JSON.stringify(updated.config, null, 2));
      refresh();
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('提升失败'));
    },
  });

  const sessionMutation = useMutation({
    mutationFn: async (input: { type: 'start' | 'stop'; id: string }) =>
      input.type === 'start'
        ? isolationApi.startSession(projectId, input.id)
        : isolationApi.stopSession(projectId, input.id),
    onSuccess: () => {
      message.success(t('操作完成'));
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation'] });
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('操作失败'));
    },
  });

  const driftMutation = useMutation({
    mutationFn: (driftId: string) => isolationApi.resolveDrift(projectId, driftId),
    onSuccess: () => {
      message.success(t('已标记为已处理'));
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'isolation'] });
    },
  });

  const openCreate = (template: DoubleTemplate = 'http_stub') => {
    setEditing(null);
    form.setFieldsValue({
      name: '',
      template,
      hosts: defaultHostsText(template),
      description: '',
      configText: defaultConfigText(template),
    });
    setModalOpen(true);
  };

  const openEdit = (item: DoubleItem) => {
    setEditing(item);
    form.setFieldsValue({
      name: item.name,
      template: item.template,
      hosts: item.hosts.join(', '),
      description: item.description ?? '',
      configText: JSON.stringify(item.config ?? {}, null, 2),
    });
    setModalOpen(true);
  };

  const openDetail = (item: DoubleItem) => {
    setSelectedId(item.id);
    setSelectedRecorded([]);
    setDetailConfigText(JSON.stringify(item.config ?? {}, null, 2));
  };

  const templateLabel = (template: string) =>
    overview?.templates.find((item) => item.template === template)?.label ?? template;

  const doubleColumns = [
    {
      title: t('名称'),
      dataIndex: 'name',
      render: (_: unknown, record: DoubleItem) => (
        <Space direction="vertical" size={0}>
          <Button
            type="link"
            size="small"
            style={{ padding: 0, height: 'auto' }}
            onClick={() => openDetail(record)}
          >
            {record.name}
          </Button>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {record.slug}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t('模板'),
      dataIndex: 'template',
      width: 140,
      render: (value: string) => <Tag color={TEMPLATE_COLOR[value]}>{templateLabel(value)}</Tag>,
    },
    {
      title: t('模拟域名'),
      dataIndex: 'hosts',
      render: (hosts: string[]) =>
        hosts.length > 0 ? (
          <Space wrap size={4}>
            {hosts.map((host) => (
              <Tag key={host}>{host}</Tag>
            ))}
          </Space>
        ) : (
          <Typography.Text type="secondary">{t('仅端点覆盖')}</Typography.Text>
        ),
    },
    {
      title: t('状态'),
      dataIndex: 'status',
      width: 100,
      render: (value: string) => {
        const meta = STATUS_META[value] ?? { color: 'default', label: value };
        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
      },
    },
    {
      title: t('调用 / 版本'),
      width: 110,
      render: (_: unknown, record: DoubleItem) => (
        <span>
          {record.invocationCount ?? 0} / v{record.version}
        </span>
      ),
    },
    {
      title: t('操作'),
      width: 220,
      render: (_: unknown, record: DoubleItem) => (
        <Space size={4} wrap>
          {canEdit && record.status === 'draft' && (
            <Button
              size="small"
              type="primary"
              onClick={() => actionMutation.mutate({ type: 'approve', double: record })}
            >
              {t('批准')}
            </Button>
          )}
          {canEdit && record.status !== 'draft' && (
            <Button
              size="small"
              onClick={() => actionMutation.mutate({ type: 'archive', double: record })}
            >
              {t('归档')}
            </Button>
          )}
          {canEdit && record.status === 'archived' && (
            <Button
              size="small"
              onClick={() => actionMutation.mutate({ type: 'restore', double: record })}
            >
              {t('恢复')}
            </Button>
          )}
          {canEdit && (
            <Button size="small" onClick={() => openEdit(record)}>
              {t('编辑')}
            </Button>
          )}
          {canAdmin && (
            <Popconfirm
              title={t('删除后无法恢复，确认删除该替身？')}
              onConfirm={() => actionMutation.mutate({ type: 'remove', double: record })}
            >
              <Button size="small" danger>
                {t('删除')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const invocationColumns = [
    {
      title: t('时间'),
      dataIndex: 'createdAt',
      width: 150,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('类型'),
      dataIndex: 'kind',
      width: 100,
      render: (value: string) =>
        value === 'recorded' ? (
          <Tag color="purple">{t('录制')}</Tag>
        ) : value === 'egress_blocked' ? (
          <Tag color="red">{t('外呼阻断')}</Tag>
        ) : (
          <Tag color="blue">{t('替身')}</Tag>
        ),
    },
    {
      title: t('请求'),
      render: (_: unknown, row: DoubleInvocation) => (
        <span>
          {row.method} {row.path}
          {row.scenario ? ` · ${row.scenario}` : ''}
        </span>
      ),
    },
    {
      title: t('状态 / 耗时'),
      width: 120,
      render: (_: unknown, row: DoubleInvocation) => (
        <span>
          {row.statusCode ?? '-'} / {row.durationMs}ms
        </span>
      ),
    },
  ];

  const inboxItems = inboxQuery.data?.items ?? [];

  const columns = [
    {
      title: t('环境'),
      dataIndex: 'name',
      render: (value: string, row: { id: string }) => (
        <Button
          type="link"
          size="small"
          style={{ padding: 0, height: 'auto' }}
          onClick={() => setPreflightEnvId(row.id)}
        >
          {value}
        </Button>
      ),
    },
    {
      title: t('形态 / 隔离等级'),
      render: (_: unknown, row: NonNullable<typeof overview>['environments'][number]) => (
        <Space size={4}>
          <Tag color={row.kind === 'managed' ? 'purple' : 'blue'}>
            {row.kind === 'managed' ? t('托管式') : t('接入式')}
          </Tag>
          <Tag>
            {t(
              row.isolation === 'shared'
                ? '共享'
                : row.isolation === 'ephemeral'
                  ? '一次性'
                  : '封闭',
            )}
          </Tag>
        </Space>
      ),
    },
    {
      title: t('关联替身'),
      render: (_: unknown, row: NonNullable<typeof overview>['environments'][number]) =>
        row.linkedDoubles.length > 0 ? (
          <Space wrap size={4}>
            {row.linkedDoubles.map((item) => (
              <Tag key={item.id} color={item.status === 'approved' ? 'green' : 'gold'}>
                {item.name}
              </Tag>
            ))}
          </Space>
        ) : (
          <Typography.Text type="secondary">
            {t('未关联（使用端点覆盖时需手动绑定）')}
          </Typography.Text>
        ),
    },
  ];

  const checkColor: Record<string, string> = { pass: 'green', warn: 'gold', fail: 'red' };
  const checkLabel: Record<string, string> = { pass: '通过', warn: '提醒', fail: '失败' };

  return (
    <div>
      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col span={4}>
          <Card size="small">
            <Statistic title={t('依赖替身')} value={overview?.counts.doubles ?? 0} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title={t('已批准')} value={overview?.counts.approved ?? 0} />
          </Card>
        </Col>
        <Col span={5}>
          <Card size="small">
            <Statistic title={t('24h 替身调用')} value={overview?.counts.invocations24h ?? 0} />
          </Card>
        </Col>
        <Col span={5}>
          <Card size="small">
            <Statistic
              title={t('24h 未声明外呼拦截')}
              value={overview?.counts.egressBlocked24h ?? 0}
              valueStyle={{
                color: (overview?.counts.egressBlocked24h ?? 0) > 0 ? '#cf1322' : undefined,
              }}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card size="small">
            <Statistic
              title={t('未处理契约漂移')}
              value={overview?.counts.drifts ?? 0}
              valueStyle={{ color: (overview?.counts.drifts ?? 0) > 0 ? '#d46b08' : undefined }}
            />
          </Card>
        </Col>
      </Row>

      {overview && !overview.gateway.managedSupported && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t(
            '当前实例未检测到可用的 Docker 运行时：接入式环境与端点覆盖（替身）仍可正常使用，托管式环境暂不可启动。',
          )}
        />
      )}

      <Card
        size="small"
        title={t('依赖替身（服务模拟）')}
        style={{ marginBottom: 12 }}
        extra={
          canEdit ? (
            <Space size={4} wrap>
              {(overview?.templates ?? []).map((item) => (
                <Button key={item.template} size="small" onClick={() => openCreate(item.template)}>
                  + {item.label}
                </Button>
              ))}
            </Space>
          ) : null
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <span>
              {t('替身网关基地址：')}
              <Typography.Text
                code
                copyable={{
                  text: `${overview?.gateway.publicBaseUrl ?? ''}${overview?.gateway.stubBasePath ?? ''}`,
                }}
              >
                {overview?.gateway.publicBaseUrl}
                {overview?.gateway.stubBasePath}
              </Typography.Text>
              {t(
                ' · 接入式环境把 SUT 的外部接口端点改指向对应替身地址；托管式环境通过出站网关按域名自动路由。',
              )}
            </span>
          }
        />
        <Table
          size="small"
          rowKey="id"
          loading={overviewQuery.isLoading}
          dataSource={overview?.doubles ?? []}
          columns={doubleColumns}
          pagination={false}
          locale={{
            emptyText: t('还没有依赖替身。以「短信服务」「微信登录」等模板创建后，批准即可生效。'),
          }}
        />
      </Card>

      <Card
        size="small"
        title={t('环境运行预检')}
        style={{ marginBottom: 12 }}
        extra={
          <Space size={8}>
            <Select
              size="small"
              style={{ minWidth: 200 }}
              placeholder={t('选择环境')}
              value={effectivePreflightEnvId}
              onChange={(value) => setPreflightEnvId(value)}
              options={(overview?.environments ?? []).map((env) => ({
                value: env.id,
                label: `${env.name}（${env.kind === 'managed' ? t('托管式') : t('接入式')}）`,
              }))}
            />
            <Button size="small" onClick={() => preflightQuery.refetch()}>
              {t('重新检查')}
            </Button>
          </Space>
        }
      >
        {!preflight?.found ? (
          <Typography.Text type="secondary">
            {t('请先在「环境与密钥」中创建环境，再回到这里做运行预检。')}
          </Typography.Text>
        ) : (
          <>
            {preflight?.checks.map((check) => (
              <div key={check.key} style={{ marginBottom: 6 }}>
                <Tag color={checkColor[check.status]}>{t(checkLabel[check.status])}</Tag>
                <Typography.Text strong>{check.label}</Typography.Text>
                <Typography.Text style={{ marginLeft: 8 }}>{check.message}</Typography.Text>
                {check.hint && (
                  <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                    {check.hint}
                  </Typography.Text>
                )}
              </div>
            ))}
            {(preflight?.endpoints ?? []).length > 0 && (
              <Table
                size="small"
                style={{ marginTop: 8 }}
                rowKey="doubleId"
                pagination={false}
                dataSource={preflight?.endpoints ?? []}
                columns={[
                  { title: t('替身'), dataIndex: 'name', width: 160 },
                  {
                    title: t('模拟域名'),
                    dataIndex: 'hosts',
                    width: 200,
                    render: (hosts: string[]) => (hosts.length > 0 ? hosts.join(', ') : '-'),
                  },
                  {
                    title: t('端点覆盖地址（SUT 配置）'),
                    dataIndex: 'stubUrl',
                    render: (url: string, row: { suggestedEnvKey: string }) => (
                      <Space size={4} wrap>
                        <Typography.Text code>{url}</Typography.Text>
                        <Button
                          size="small"
                          type="link"
                          onClick={() => {
                            void copyToClipboard(url);
                            message.success(t('已复制替身地址'));
                          }}
                        >
                          {t('复制')}
                        </Button>
                        <Tag>{row.suggestedEnvKey}</Tag>
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </>
        )}
      </Card>

      {selectedRow && (
        <Card
          size="small"
          title={t('托管式环境会话（一次性隔离环境）')}
          style={{ marginBottom: 12 }}
          extra={
            canEdit && selectedRow.kind === 'managed' ? (
              <Space size={4}>
                <Button
                  size="small"
                  type="primary"
                  loading={sessionMutation.isPending}
                  onClick={() => sessionMutation.mutate({ type: 'start', id: selectedRow.id })}
                >
                  {t('手动启动会话')}
                </Button>
              </Space>
            ) : null
          }
        >
          <Table
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={overview?.sessions ?? []}
            locale={{
              emptyText: t('暂无会话。托管式环境会在每次运行时自动启动并销毁一次性环境。'),
            }}
            columns={[
              {
                title: t('状态'),
                dataIndex: 'status',
                width: 100,
                render: (value: string) => {
                  const meta = SESSION_META[value] ?? { color: 'default', label: value };
                  return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                },
              },
              { title: t('隔离等级'), dataIndex: 'isolation', width: 100 },
              { title: t('触发'), dataIndex: 'trigger', width: 80 },
              {
                title: t('地址 / 错误'),
                render: (_: unknown, row: EnvironmentSession) =>
                  row.error ? (
                    <Typography.Text type="danger">{row.error}</Typography.Text>
                  ) : (
                    <Typography.Text code>
                      {String((row.endpoints as { baseUrl?: string })?.baseUrl ?? '-')}
                    </Typography.Text>
                  ),
              },
              {
                title: t('开始时间'),
                dataIndex: 'startedAt',
                width: 160,
                render: (value: string) => formatDateTime(value),
              },
              {
                title: t('操作'),
                width: 90,
                render: (_: unknown, row: EnvironmentSession) =>
                  canEdit && row.status === 'running' ? (
                    <Button
                      size="small"
                      onClick={() => sessionMutation.mutate({ type: 'stop', id: row.id })}
                    >
                      {t('停止')}
                    </Button>
                  ) : null,
              },
            ]}
          />
          {overview?.sessions.some((item) => item.status === 'running') && (
            <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
              {t(
                '手动会话会在过期后自动停止并销毁容器；运行期间可在替身详情中查看网关写入的调用记录。',
              )}
            </Typography.Paragraph>
          )}
        </Card>
      )}

      <Card
        size="small"
        title={t('环境列表（隔离配置可在「环境与密钥」中编辑）')}
        style={{ marginBottom: 12 }}
      >
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          loading={overviewQuery.isLoading}
          dataSource={overview?.environments ?? []}
          columns={columns}
        />
      </Card>

      <Card
        size="small"
        title={t('契约漂移（录制/真实响应结构与已配置替身不一致）')}
        style={{ marginBottom: 12 }}
      >
        <Table
          size="small"
          rowKey="id"
          pagination={false}
          dataSource={overview?.drifts ?? []}
          locale={{ emptyText: t('暂无契约漂移') }}
          columns={[
            { title: t('替身'), dataIndex: 'doubleName', width: 160 },
            {
              title: t('请求'),
              width: 180,
              render: (_: unknown, row: NonNullable<typeof overview>['drifts'][number]) =>
                `${row.method} ${row.path}`,
            },
            {
              title: t('预期结构'),
              dataIndex: 'expected',
              ellipsis: true,
              render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
            },
            {
              title: t('实际结构'),
              dataIndex: 'actual',
              ellipsis: true,
              render: (value: string) => (
                <Typography.Text code type="danger">
                  {value}
                </Typography.Text>
              ),
            },
            {
              title: t('时间'),
              dataIndex: 'createdAt',
              width: 150,
              render: (value: string) => formatDateTime(value),
            },
            {
              title: t('操作'),
              width: 100,
              render: (_: unknown, row: NonNullable<typeof overview>['drifts'][number]) =>
                row.resolved ? (
                  <Tag>{t('已处理')}</Tag>
                ) : canEdit ? (
                  <Button size="small" onClick={() => driftMutation.mutate(row.id)}>
                    {t('标记处理')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </Card>

      <Modal
        title={editing ? t('编辑依赖替身') : t('新建依赖替身')}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={680}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={(values) => saveMutation.mutate(values)}>
          <Form.Item
            name="name"
            label={t('名称')}
            rules={[{ required: true, message: t('请输入名称') }]}
          >
            <Input placeholder={t('例如：微信登录 / 短信服务')} />
          </Form.Item>
          <Form.Item name="template" label={t('模板')} rules={[{ required: true }]}>
            <Select
              disabled={Boolean(editing)}
              onChange={(template: DoubleTemplate) => {
                form.setFieldsValue({
                  hosts: defaultHostsText(template),
                  configText: defaultConfigText(template),
                });
              }}
              options={(overview?.templates ?? []).map((item) => ({
                value: item.template,
                label: item.label,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="hosts"
            label={t('模拟域名（托管环境按域名拦截并路由；多个用逗号或空格分隔）')}
          >
            <Input placeholder="api.weixin.qq.com, sms.example.com" />
          </Form.Item>
          <Form.Item name="description" label={t('说明')}>
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item
            name="configText"
            label={t('场景配置 JSON（scenarios / defaultCode / users / upstream / record）')}
            rules={[{ required: true, message: t('请输入场景配置 JSON') }]}
          >
            <Input.TextArea rows={12} style={{ fontFamily: 'monospace', fontSize: 12 }} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={selectedDouble ? `${selectedDouble.name}（${selectedDouble.slug}）` : t('依赖替身')}
        open={Boolean(selectedDouble)}
        onClose={() => setSelectedId(null)}
        width={880}
        destroyOnHidden
        extra={
          selectedDouble && canEdit ? (
            <Space>
              {selectedDouble.status === 'draft' && (
                <Button
                  type="primary"
                  onClick={() => actionMutation.mutate({ type: 'approve', double: selectedDouble })}
                >
                  {t('批准')}
                </Button>
              )}
              <Button onClick={() => openEdit(selectedDouble)}>{t('编辑')}</Button>
            </Space>
          ) : null
        }
      >
        {selectedDouble && (
          <>
            <Descriptions size="small" column={2} bordered style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('模板')}>
                {templateLabel(selectedDouble.template)}
              </Descriptions.Item>
              <Descriptions.Item label={t('状态')}>
                <Tag color={STATUS_META[selectedDouble.status]?.color}>
                  {t(STATUS_META[selectedDouble.status]?.label ?? selectedDouble.status)}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('模拟域名')} span={2}>
                {selectedDouble.hosts.length > 0 ? selectedDouble.hosts.join(', ') : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('端点覆盖地址')} span={2}>
                <Space size={4}>
                  <Typography.Text code>{selectedDouble.stubUrl}</Typography.Text>
                  <Button
                    size="small"
                    type="link"
                    onClick={() => {
                      void copyToClipboard(selectedDouble.stubUrl ?? '');
                      message.success(t('已复制'));
                    }}
                  >
                    {t('复制')}
                  </Button>
                  <Tag>{SUGGESTED_ENV_KEY[selectedDouble.template] ?? 'SERVICE_BASE_URL'}</Tag>
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={t('配置提示')} span={2}>
                <Typography.Text type="secondary">
                  {t('模板说明')}: {templateLabel(selectedDouble.template)} ·{' '}
                  {t(
                    '通用故障：fault = timeout | error_5xx | rate_limit | invalid；when 支持 method/path/header/jsCode/contains；times 控制生效次数；upstream + record=true 开启录制模式。',
                  )}
                </Typography.Text>
              </Descriptions.Item>
            </Descriptions>
            <Tabs
              items={[
                {
                  key: 'config',
                  label: t('场景配置'),
                  children: (
                    <div>
                      <Input.TextArea
                        rows={16}
                        value={detailConfigText}
                        onChange={(event) => setDetailConfigText(event.target.value)}
                        style={{ fontFamily: 'monospace', fontSize: 12 }}
                      />
                      {canEdit && (
                        <Button
                          type="primary"
                          style={{ marginTop: 8 }}
                          loading={configMutation.isPending}
                          onClick={() => configMutation.mutate()}
                        >
                          {t('保存场景配置')}
                        </Button>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'invocations',
                  label: t('调用记录 / 收件箱'),
                  children: (
                    <div>
                      {inboxItems.length > 0 && (
                        <Card
                          size="small"
                          title={t('侧信道（可从用例变量绑定中提取 code / link）')}
                          style={{ marginBottom: 12 }}
                        >
                          {inboxItems.map((item) => (
                            <div key={item.id} style={{ marginBottom: 8 }}>
                              <Space size={6} wrap>
                                <Tag color="green">{item.kind}</Tag>
                                <Typography.Text strong>{item.to || '-'}</Typography.Text>
                                {item.code && (
                                  <Tag color="blue">
                                    {t('验证码')} {item.code}
                                  </Tag>
                                )}
                                <Typography.Text type="secondary">
                                  {formatDateTime(item.createdAt)}
                                </Typography.Text>
                              </Space>
                              <div style={{ fontSize: 12 }}>
                                {item.subject && <span>{item.subject} · </span>}
                                {item.content ||
                                  (item.links.length > 0 ? item.links.join(' ') : '')}
                              </div>
                            </div>
                          ))}
                        </Card>
                      )}
                      <Space style={{ marginBottom: 8 }}>
                        <Button size="small" onClick={() => invocationsQuery.refetch()}>
                          {t('刷新')}
                        </Button>
                        {canEdit && (
                          <Button
                            size="small"
                            type="primary"
                            disabled={selectedRecorded.length === 0}
                            loading={promoteMutation.isPending}
                            onClick={() => promoteMutation.mutate()}
                          >
                            {t('将选中的录制记录提升为场景')}
                          </Button>
                        )}
                      </Space>
                      <Table
                        size="small"
                        rowKey="id"
                        loading={invocationsQuery.isLoading}
                        dataSource={invocationsQuery.data?.items ?? []}
                        pagination={false}
                        rowSelection={{
                          selectedRowKeys: selectedRecorded,
                          onChange: (keys) => setSelectedRecorded(keys.map(String)),
                          getCheckboxProps: (row: DoubleInvocation) => ({
                            disabled: row.kind !== 'recorded',
                          }),
                        }}
                        columns={invocationColumns}
                        locale={{ emptyText: t('暂无调用记录') }}
                      />
                    </div>
                  ),
                },
              ]}
            />
          </>
        )}
      </Drawer>
    </div>
  );
}

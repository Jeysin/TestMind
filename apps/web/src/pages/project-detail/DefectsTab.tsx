import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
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
  Timeline,
  Typography,
} from 'antd';
import { useState } from 'react';
import {
  DEFECT_ACTIVITY_LABELS,
  DEFECT_PRIORITY_META,
  DEFECT_SEVERITY_META,
  DEFECT_STATUS_META,
  DEFECT_TRANSITION_LABELS,
} from '@/constants/defects';
import {
  type DefectDetail,
  type DefectItem,
  type DefectLink,
  type DefectPriority,
  type DefectRelatedCase,
  type DefectSeverity,
  type DefectStatus,
  defectsApi,
  environmentsApi,
  listAllTestCases,
  membersApi,
  runsApi,
} from '@/services/api';

const RESULT_COLORS: Record<string, string> = {
  passed: 'green',
  failed: 'red',
  error: 'orange',
};

const LINK_TYPE_LABELS: Record<string, string> = {
  case: '用例',
  run: '运行',
  result: '结果',
  artifact: '证据',
};

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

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

function failedAssertionMessages(assertions: Array<Record<string, unknown>> | undefined): string {
  const failed = (assertions ?? []).filter(
    (item) => (item as { passed?: boolean }).passed === false,
  ) as Array<{ message?: string; type?: string }>;
  return failed.map((item) => item.message ?? `${item.type ?? 'assertion'} 断言失败`).join('; ');
}

function linkTargetSummary(link: DefectLink): string {
  const target = link.target as Record<string, unknown> | null | undefined;
  if (!target) return link.targetId;
  if (link.targetType === 'case') {
    if (target.exists === false) return `用例已删除（${link.targetId}）`;
    return `${String(target.method ?? '')} ${String(target.path ?? '')} · 当前版本 v${String(target.version ?? '-')} · ${String(target.status ?? '')}`;
  }
  if (link.targetType === 'run') {
    if (target.exists === false) return `运行已删除（${link.targetId}）`;
    return `${String(target.name ?? '')} · ${String(target.status ?? '')}`;
  }
  if (link.targetType === 'result') {
    if (target.exists === false) return `结果已删除（${link.targetId}）`;
    return `${String(target.status ?? '')} · 用例版本 v${String(target.caseVersion ?? '-')} · ${formatTime(String(target.executedAt ?? ''))}`;
  }
  return link.targetId;
}

interface DefectFormValues {
  title: string;
  description?: string;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId?: string;
  environmentId?: string;
  foundVersion?: string;
  fixedVersion?: string;
  tags?: string[];
}

interface DefectFiltersState {
  status?: string;
  severity?: string;
  priority?: string;
  assigneeId?: string;
  environmentId?: string;
  q?: string;
}

export function DefectsTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const canDelete = role === 'owner' || role === 'admin';
  const [filters, setFilters] = useState<DefectFiltersState>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [selectedDefectId, setSelectedDefectId] = useState<string | null>(null);
  const [linkType, setLinkType] = useState<'case' | 'run'>('case');
  const [linkTargetId, setLinkTargetId] = useState<string | undefined>();
  const [commentText, setCommentText] = useState('');
  const [createForm] = Form.useForm<DefectFormValues>();
  const [editForm] = Form.useForm<DefectFormValues>();

  const statsQuery = useQuery({
    queryKey: ['project', projectId, 'defects', 'stats'],
    queryFn: () => defectsApi.stats(projectId),
  });
  const membersQuery = useQuery({
    queryKey: ['project', projectId, 'members'],
    queryFn: () => membersApi.list(projectId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const defectsQuery = useQuery({
    queryKey: ['project', projectId, 'defects', 'list', filters],
    queryFn: () => defectsApi.list(projectId, { ...filters, pageSize: 100 }),
  });
  const detailQuery = useQuery({
    queryKey: ['project', projectId, 'defects', 'detail', selectedDefectId],
    queryFn: () => defectsApi.get(projectId, selectedDefectId as string),
    enabled: Boolean(selectedDefectId),
  });
  const casesQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', 'all'],
    queryFn: () => listAllTestCases(projectId),
    enabled: Boolean(selectedDefectId),
  });
  const runsQuery = useQuery({
    queryKey: ['project', projectId, 'runs', 'defects-link'],
    queryFn: () => runsApi.list(projectId, { pageSize: 50 }),
    enabled: Boolean(selectedDefectId),
  });

  const refreshDefects = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'defects'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
  };

  const createMutation = useMutation({
    mutationFn: (values: DefectFormValues) =>
      defectsApi.create(projectId, {
        title: values.title,
        description: values.description ?? '',
        severity: values.severity,
        priority: values.priority,
        assigneeId: values.assigneeId ?? null,
        environmentId: values.environmentId ?? null,
        foundVersion: values.foundVersion ?? '',
        fixedVersion: values.fixedVersion ?? '',
        tags: values.tags ?? [],
      }),
    onSuccess: (defect) => {
      message.success(`已创建缺陷 ${defect.code}`);
      setCreateOpen(false);
      createForm.resetFields();
      refreshDefects();
      setSelectedDefectId(defect.id);
    },
    onError: (error: Error) => message.error(error.message),
  });

  const editMutation = useMutation({
    mutationFn: (values: DefectFormValues) => {
      if (!selectedDefectId) throw new Error('No defect selected');
      return defectsApi.update(projectId, selectedDefectId, {
        title: values.title,
        description: values.description ?? '',
        severity: values.severity,
        priority: values.priority,
        assigneeId: values.assigneeId ?? null,
        environmentId: values.environmentId ?? null,
        foundVersion: values.foundVersion ?? '',
        fixedVersion: values.fixedVersion ?? '',
        tags: values.tags ?? [],
      });
    },
    onSuccess: () => {
      message.success('缺陷已更新');
      setEditOpen(false);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const transitionMutation = useMutation({
    mutationFn: ({ defectId, status }: { defectId: string; status: DefectStatus }) =>
      defectsApi.transition(projectId, defectId, { status }),
    onSuccess: (_data, variables) => {
      message.success(`状态已更新为「${DEFECT_STATUS_META[variables.status].label}」`);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const commentMutation = useMutation({
    mutationFn: ({ defectId, content }: { defectId: string; content: string }) =>
      defectsApi.comment(projectId, defectId, content),
    onSuccess: () => {
      setCommentText('');
      message.success('评论已添加');
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const regressionMutation = useMutation({
    mutationFn: (defectId: string) => {
      const detail = detailQuery.data;
      return defectsApi.regression(projectId, defectId, {
        ...(detail?.environmentId ? { environmentId: detail.environmentId } : {}),
        timeoutMs: 60000,
      });
    },
    onSuccess: (result) => {
      if (result.outcome === 'passed') {
        message.success(result.hint ?? '回归通过');
      } else if (result.outcome === 'failed') {
        message.warning(result.hint ?? '回归失败');
      } else {
        message.info(result.hint ?? `回归结果：${result.outcome}`);
      }
      refreshDefects();
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const linkMutation = useMutation({
    mutationFn: (input: { defectId: string; targetType: 'case' | 'run'; targetId: string }) =>
      defectsApi.addLink(projectId, input.defectId, {
        targetType: input.targetType,
        targetId: input.targetId,
      }),
    onSuccess: () => {
      message.success('已关联');
      setLinkTargetId(undefined);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const unlinkMutation = useMutation({
    mutationFn: (input: { defectId: string; linkId: string }) =>
      defectsApi.removeLink(projectId, input.defectId, input.linkId),
    onSuccess: () => {
      message.success('已解除关联');
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (defectId: string) => defectsApi.remove(projectId, defectId),
    onSuccess: () => {
      message.success('缺陷已删除');
      setSelectedDefectId(null);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    createForm.setFieldsValue({
      title: '',
      description: '',
      severity: 'major',
      priority: 'medium',
      assigneeId: undefined,
      environmentId: undefined,
      foundVersion: '',
      fixedVersion: '',
      tags: [],
    });
    setCreateOpen(true);
  };

  const openEdit = (detail: DefectDetail) => {
    editForm.setFieldsValue({
      title: detail.title,
      description: detail.description,
      severity: detail.severity,
      priority: detail.priority,
      assigneeId: detail.assigneeId ?? undefined,
      environmentId: detail.environmentId ?? undefined,
      foundVersion: detail.foundVersion,
      fixedVersion: detail.fixedVersion,
      tags: detail.tags ?? [],
    });
    setEditOpen(true);
  };

  const stats = statsQuery.data;
  const defects = defectsQuery.data?.items ?? [];
  const detail = detailQuery.data;
  const members = membersQuery.data?.items ?? [];
  const environments = environmentsQuery.data?.items ?? [];

  const memberOptions = members.map((member) => ({
    value: member.userId,
    label: `${member.name} (${member.email})`,
  }));

  const renderFormFields = (includeFixedVersion: boolean) => (
    <>
      <Form.Item
        label="缺陷标题"
        name="title"
        rules={[{ required: true, message: '请输入缺陷标题' }]}
      >
        <Input maxLength={300} />
      </Form.Item>
      <Form.Item label="描述" name="description">
        <Input.TextArea rows={3} maxLength={10000} />
      </Form.Item>
      <Space size={16} wrap>
        <Form.Item label="严重级别" name="severity" rules={[{ required: true }]}>
          <Select
            style={{ width: 130 }}
            options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
              value,
              label: meta.label,
            }))}
          />
        </Form.Item>
        <Form.Item label="优先级" name="priority" rules={[{ required: true }]}>
          <Select
            style={{ width: 120 }}
            options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
              value,
              label: meta.label,
            }))}
          />
        </Form.Item>
        <Form.Item label="指派给" name="assigneeId">
          <Select allowClear style={{ width: 220 }} placeholder="未指派" options={memberOptions} />
        </Form.Item>
        <Form.Item label="环境" name="environmentId">
          <Select
            allowClear
            style={{ width: 180 }}
            placeholder="可选"
            options={environments.map((env) => ({ value: env.id, label: env.name }))}
          />
        </Form.Item>
        <Form.Item label="发现版本" name="foundVersion">
          <Input style={{ width: 130 }} placeholder="如 1.0.0" />
        </Form.Item>
        {includeFixedVersion && (
          <Form.Item label="修复版本" name="fixedVersion">
            <Input style={{ width: 130 }} placeholder="如 1.1.0" />
          </Form.Item>
        )}
      </Space>
      <Form.Item label="标签" name="tags">
        <Select mode="tags" placeholder="输入标签后回车" />
      </Form.Item>
    </>
  );

  const evidence = (detail?.evidence ?? {}) as {
    resultId?: string;
    runId?: string;
    runName?: string;
    caseVersion?: number;
    error?: string | null;
    request?: Record<string, unknown>;
    response?: Record<string, unknown>;
    assertions?: Array<Record<string, unknown>>;
    artifacts?: Record<string, unknown>;
    executedAt?: string;
  };
  const evidenceAssertions = (evidence.assertions ?? []) as Array<{
    type?: string;
    passed?: boolean;
    expected?: unknown;
    actual?: unknown;
    message?: string;
  }>;
  const runnableCases = (detail?.relatedCases ?? []).filter(
    (item) => item.exists && item.status !== 'archived',
  );

  return (
    <div>
      <Space wrap size={24} style={{ marginBottom: 16 }}>
        <Statistic title="未关闭" value={stats?.open ?? 0} />
        <Statistic title="缺陷总数" value={stats?.total ?? 0} />
        <Statistic title="已关闭" value={stats?.closed ?? 0} />
        <Statistic title="未指派" value={stats?.unassigned ?? 0} />
        <Statistic title="曾复发" value={stats?.reopened ?? 0} />
        <div>
          <div style={{ fontSize: 14, color: 'var(--tm-text-tertiary)', marginBottom: 6 }}>
            严重级别分布
          </div>
          <Space wrap size={4}>
            {Object.entries(DEFECT_SEVERITY_META).map(([key, meta]) => (
              <Tag key={key} color={meta.color}>
                {meta.label} {stats?.bySeverity[key] ?? 0}
              </Tag>
            ))}
          </Space>
        </div>
      </Space>

      <Space wrap style={{ marginBottom: 16 }}>
        <Select
          allowClear
          placeholder="状态"
          style={{ width: 130 }}
          value={filters.status}
          onChange={(value) => setFilters((prev) => ({ ...prev, status: value }))}
          options={Object.entries(DEFECT_STATUS_META).map(([value, meta]) => ({
            value,
            label: meta.label,
          }))}
        />
        <Select
          allowClear
          placeholder="严重级别"
          style={{ width: 120 }}
          value={filters.severity}
          onChange={(value) => setFilters((prev) => ({ ...prev, severity: value }))}
          options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
            value,
            label: meta.label,
          }))}
        />
        <Select
          allowClear
          placeholder="优先级"
          style={{ width: 110 }}
          value={filters.priority}
          onChange={(value) => setFilters((prev) => ({ ...prev, priority: value }))}
          options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
            value,
            label: meta.label,
          }))}
        />
        <Select
          allowClear
          placeholder="指派给"
          style={{ width: 190 }}
          value={filters.assigneeId}
          onChange={(value) => setFilters((prev) => ({ ...prev, assigneeId: value }))}
          options={[{ value: 'unassigned', label: '未指派' }, ...memberOptions]}
        />
        <Select
          allowClear
          placeholder="环境"
          style={{ width: 150 }}
          value={filters.environmentId}
          onChange={(value) => setFilters((prev) => ({ ...prev, environmentId: value }))}
          options={environments.map((env) => ({ value: env.id, label: env.name }))}
        />
        <Input.Search
          allowClear
          placeholder="搜索编号 / 标题 / 描述"
          style={{ width: 220 }}
          onSearch={(value) => setFilters((prev) => ({ ...prev, q: value.trim() || undefined }))}
        />
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          新建缺陷
        </Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>共 {defects.length} 条</span>
      </Space>

      <Table<DefectItem>
        rowKey="id"
        loading={defectsQuery.isLoading}
        dataSource={defects}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1500 }}
        columns={[
          {
            title: '编号',
            dataIndex: 'code',
            width: 90,
            render: (value: string) => <Tag color="volcano">{value}</Tag>,
          },
          {
            title: '缺陷',
            render: (_, record) => (
              <div>
                <div style={{ fontWeight: 600 }}>{record.title}</div>
                <div style={{ marginTop: 4 }}>
                  {(record.tags ?? []).map((tag) => (
                    <Tag key={tag} color="geekblue">
                      {tag}
                    </Tag>
                  ))}
                </div>
              </div>
            ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 110,
            render: (value: DefectStatus) => {
              const meta = DEFECT_STATUS_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: '严重级别',
            dataIndex: 'severity',
            width: 100,
            render: (value: DefectSeverity) => {
              const meta = DEFECT_SEVERITY_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: '优先级',
            dataIndex: 'priority',
            width: 90,
            render: (value: DefectPriority) => {
              const meta = DEFECT_PRIORITY_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: '指派给',
            width: 130,
            render: (_, record) =>
              record.assigneeName ? (
                <span>{record.assigneeName}</span>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>未指派</span>
              ),
          },
          {
            title: '环境',
            dataIndex: 'environmentName',
            width: 100,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: '关联用例',
            width: 200,
            render: (_, record) =>
              record.caseId ? (
                <span style={{ fontSize: 12 }}>
                  <Tag color="blue">{record.caseMethod}</Tag>
                  {record.casePath}
                  {record.caseVersion ? ` · v${record.caseVersion}` : ''}
                </span>
              ) : (
                '-'
              ),
          },
          {
            title: '最近回归',
            width: 150,
            render: (_, record) =>
              record.lastRegressionStatus ? (
                <div>
                  <Tag color={record.lastRegressionStatus === 'passed' ? 'green' : 'red'}>
                    {record.lastRegressionStatus === 'passed' ? '通过' : '失败'}
                  </Tag>
                  <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                    {formatTime(record.lastRegressionAt)}
                  </div>
                </div>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>未回归</span>
              ),
          },
          {
            title: '更新时间',
            dataIndex: 'updatedAt',
            width: 170,
            render: (value: string) => formatTime(value),
          },
          {
            title: '操作',
            width: 100,
            fixed: 'right',
            render: (_, record) => (
              <Button type="link" size="small" onClick={() => setSelectedDefectId(record.id)}>
                查看详情
              </Button>
            ),
          },
        ]}
      />

      <Modal
        title="新建缺陷"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => createForm.submit()}
        confirmLoading={createMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={createForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => createMutation.mutate(values)}
        >
          {renderFormFields(false)}
        </Form>
      </Modal>

      <Modal
        title="编辑缺陷"
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        onOk={() => editForm.submit()}
        confirmLoading={editMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={editForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => editMutation.mutate(values)}
        >
          {renderFormFields(true)}
        </Form>
      </Modal>

      <Drawer
        title={detail ? `${detail.code} · ${detail.title}` : '缺陷详情'}
        open={Boolean(selectedDefectId)}
        onClose={() => setSelectedDefectId(null)}
        width={980}
        destroyOnHidden
      >
        {detailQuery.isLoading || !detail ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color={(DEFECT_STATUS_META[detail.status] ?? { color: 'default' }).color}>
                {(DEFECT_STATUS_META[detail.status] ?? { label: detail.status }).label}
              </Tag>
              <Tag color={(DEFECT_SEVERITY_META[detail.severity] ?? { color: 'default' }).color}>
                严重级别：
                {(DEFECT_SEVERITY_META[detail.severity] ?? { label: detail.severity }).label}
              </Tag>
              <Tag color={(DEFECT_PRIORITY_META[detail.priority] ?? { color: 'default' }).color}>
                优先级：
                {(DEFECT_PRIORITY_META[detail.priority] ?? { label: detail.priority }).label}
              </Tag>
            </Space>

            <Space wrap style={{ marginBottom: 12 }}>
              {detail.allowedTransitions.map((status) => (
                <Button
                  key={status}
                  type={status === 'closed' || status === 'verified' ? 'primary' : 'default'}
                  danger={status === 'rejected'}
                  disabled={!canEdit || transitionMutation.isPending}
                  onClick={() => transitionMutation.mutate({ defectId: detail.id, status })}
                >
                  {DEFECT_TRANSITION_LABELS[status]}
                </Button>
              ))}
              <Button
                type="primary"
                disabled={!canEdit || runnableCases.length === 0}
                loading={regressionMutation.isPending}
                onClick={() => regressionMutation.mutate(detail.id)}
              >
                重新运行关联用例
              </Button>
              <Button disabled={!canEdit} onClick={() => openEdit(detail)}>
                编辑
              </Button>
              {canDelete && (
                <Popconfirm
                  title="确定删除该缺陷？"
                  onConfirm={() => deleteMutation.mutate(detail.id)}
                >
                  <Button danger>删除</Button>
                </Popconfirm>
              )}
            </Space>

            {detail.regressionHint && (
              <Alert
                showIcon
                style={{ marginBottom: 12 }}
                type={
                  detail.lastRegressionStatus === 'failed'
                    ? detail.status === 'reopened'
                      ? 'warning'
                      : 'error'
                    : 'success'
                }
                message={detail.regressionHint}
                description={
                  detail.lastRegressionAt
                    ? `最近回归时间：${formatTime(detail.lastRegressionAt)}${detail.regressionRun ? ` · 运行：${detail.regressionRun.name}（${detail.regressionRun.status}）` : ''}`
                    : undefined
                }
              />
            )}

            <Descriptions size="small" bordered column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="编号">{detail.code}</Descriptions.Item>
              <Descriptions.Item label="指派给">
                {detail.assigneeName
                  ? `${detail.assigneeName}${detail.assigneeEmail ? ` (${detail.assigneeEmail})` : ''}`
                  : '未指派'}
              </Descriptions.Item>
              <Descriptions.Item label="报告人">
                {detail.reporterName ?? detail.reporterEmail ?? '-'}
              </Descriptions.Item>
              <Descriptions.Item label="环境">{detail.environmentName ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="发现版本">{detail.foundVersion || '-'}</Descriptions.Item>
              <Descriptions.Item label="修复版本">{detail.fixedVersion || '-'}</Descriptions.Item>
              <Descriptions.Item label="关联用例">
                {detail.case
                  ? `${detail.case.method} ${detail.case.path} · ${detail.case.name}（当前 v${detail.case.version}）`
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="缺陷记录用例版本">
                {detail.caseVersion != null ? `v${detail.caseVersion}` : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="来源运行">{detail.run?.name ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="最近回归运行">
                {detail.regressionRun
                  ? `${detail.regressionRun.name}（${detail.regressionRun.status}）`
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="创建时间">{formatTime(detail.createdAt)}</Descriptions.Item>
              <Descriptions.Item label="更新时间">{formatTime(detail.updatedAt)}</Descriptions.Item>
              <Descriptions.Item label="关闭时间">{formatTime(detail.closedAt)}</Descriptions.Item>
              <Descriptions.Item label="重新打开次数">{detail.reopenCount}</Descriptions.Item>
              <Descriptions.Item label="描述" span={2}>
                {detail.description || '-'}
              </Descriptions.Item>
            </Descriptions>

            <Card
              size="small"
              title={`证据快照（历史记录 · 用例版本 v${evidence.caseVersion ?? detail.caseVersion ?? '-'}）`}
              style={{ marginBottom: 12 }}
            >
              {detail.relatedCases.some((item) => item.versionChanged) && (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 8 }}
                  message="关联用例已更新版本，缺陷证据保留创建时的历史快照"
                />
              )}
              {evidence.resultId ? (
                <>
                  {evidence.error && (
                    <Alert
                      type="error"
                      message={String(evidence.error)}
                      style={{ marginBottom: 8 }}
                    />
                  )}
                  <Table
                    rowKey={(record: {
                      type?: string;
                      message?: string;
                      expected?: unknown;
                      actual?: unknown;
                    }) =>
                      `${record.type ?? ''}-${String(record.message ?? '')}-${String(record.expected ?? '')}-${String(record.actual ?? '')}`
                    }
                    size="small"
                    pagination={false}
                    dataSource={evidenceAssertions}
                    style={{ marginBottom: 8 }}
                    columns={[
                      { title: '断言', dataIndex: 'type', width: 120 },
                      {
                        title: '结果',
                        dataIndex: 'passed',
                        width: 70,
                        render: (value: boolean) => (
                          <Tag color={value ? 'green' : 'red'}>{value ? '通过' : '失败'}</Tag>
                        ),
                      },
                      {
                        title: '预期',
                        dataIndex: 'expected',
                        render: (value: unknown) => formatValue(value),
                      },
                      {
                        title: '实际',
                        dataIndex: 'actual',
                        render: (value: unknown) => formatValue(value),
                      },
                      { title: '说明', dataIndex: 'message' },
                    ]}
                  />
                  <Space align="start" size={12} wrap>
                    <div style={{ width: 430 }}>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>请求快照（创建时）</div>
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          maxHeight: 220,
                          overflow: 'auto',
                          background: '#f6f8fa',
                          fontSize: 12,
                        }}
                      >
                        {prettyJson(evidence.request)}
                      </pre>
                    </div>
                    <div style={{ width: 430 }}>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>响应快照（创建时）</div>
                      <pre
                        style={{
                          margin: 0,
                          padding: 8,
                          maxHeight: 220,
                          overflow: 'auto',
                          background: '#f6f8fa',
                          fontSize: 12,
                        }}
                      >
                        {prettyJson(evidence.response)}
                      </pre>
                    </div>
                  </Space>
                  <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                    来源运行：{evidence.runName ?? evidence.runId ?? '-'} · 执行时间：
                    {formatTime(evidence.executedAt)} · 结果 ID：{evidence.resultId}
                    {evidence.artifacts?.snapshotKey
                      ? ` · 证据文件：${String(evidence.artifacts.snapshotKey)}`
                      : ''}
                  </div>
                </>
              ) : (
                <Typography.Text type="secondary">
                  手动创建的缺陷暂无执行证据快照，可通过关联运行或结果补充证据。
                </Typography.Text>
              )}
            </Card>

            <Card size="small" title="关联用例与最新执行结果" style={{ marginBottom: 12 }}>
              <Table<DefectRelatedCase>
                rowKey="caseId"
                size="small"
                pagination={false}
                dataSource={detail.relatedCases}
                columns={[
                  {
                    title: '用例',
                    render: (_, record) =>
                      record.exists ? (
                        <div>
                          <div>
                            <Tag color="blue">{record.method}</Tag>
                            {record.path}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                            {record.name} · {record.scenario}
                          </div>
                        </div>
                      ) : (
                        <Tag color="red">用例已删除</Tag>
                      ),
                  },
                  {
                    title: '当前版本',
                    width: 90,
                    render: (_, record) =>
                      record.currentVersion ? <Tag>v{record.currentVersion}</Tag> : '-',
                  },
                  {
                    title: '缺陷记录版本',
                    width: 110,
                    render: (_, record) =>
                      record.defectCaseVersion != null ? (
                        <Tag color={record.versionChanged ? 'orange' : 'default'}>
                          v{record.defectCaseVersion}
                        </Tag>
                      ) : (
                        '-'
                      ),
                  },
                  {
                    title: '版本变化',
                    width: 90,
                    render: (_, record) =>
                      record.versionChanged ? <Tag color="orange">已变更</Tag> : <Tag>一致</Tag>,
                  },
                  {
                    title: '最新执行结果',
                    render: (_, record) =>
                      record.latestResult ? (
                        <div>
                          <Tag color={RESULT_COLORS[record.latestResult.status] ?? 'default'}>
                            {record.latestResult.status}
                          </Tag>
                          <span style={{ fontSize: 12 }}>
                            v{record.latestResult.caseVersion} ·{' '}
                            {record.latestResult.runName ?? '-'} ·{' '}
                            {formatTime(record.latestResult.executedAt)}
                          </span>
                          {record.latestResult.error ? (
                            <div style={{ color: '#cf1322', fontSize: 12 }}>
                              {record.latestResult.error}
                            </div>
                          ) : record.latestResult.status !== 'passed' ? (
                            <div style={{ color: '#cf1322', fontSize: 12 }}>
                              {failedAssertionMessages(record.latestResult.assertionResults)}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span style={{ color: 'var(--tm-text-tertiary)' }}>暂无执行记录</span>
                      ),
                  },
                ]}
              />
            </Card>

            <Card size="small" title="关联对象" style={{ marginBottom: 12 }}>
              <Table<DefectLink>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={detail.links}
                columns={[
                  {
                    title: '类型',
                    dataIndex: 'targetType',
                    width: 80,
                    render: (value: string) => <Tag>{LINK_TYPE_LABELS[value] ?? value}</Tag>,
                  },
                  {
                    title: '对象',
                    render: (_, record) => (
                      <div>
                        <div>{record.label || record.targetId}</div>
                        <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                          {linkTargetSummary(record)}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: '操作',
                    width: 100,
                    render: (_, record) =>
                      canEdit ? (
                        <Popconfirm
                          title="确定解除关联？"
                          onConfirm={() =>
                            unlinkMutation.mutate({ defectId: detail.id, linkId: record.id })
                          }
                        >
                          <Button type="link" danger size="small">
                            解除关联
                          </Button>
                        </Popconfirm>
                      ) : null,
                  },
                ]}
              />
              {canEdit && (
                <Space style={{ marginTop: 8 }} wrap>
                  <Select
                    style={{ width: 110 }}
                    value={linkType}
                    onChange={(value: 'case' | 'run') => {
                      setLinkType(value);
                      setLinkTargetId(undefined);
                    }}
                    options={[
                      { value: 'case', label: '关联用例' },
                      { value: 'run', label: '关联运行' },
                    ]}
                  />
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    style={{ width: 420 }}
                    placeholder={linkType === 'case' ? '选择要关联的用例' : '选择要关联的运行'}
                    value={linkTargetId}
                    onChange={setLinkTargetId}
                    options={
                      linkType === 'case'
                        ? (casesQuery.data ?? []).map((item) => ({
                            value: item.id,
                            label: `${item.method} ${item.path} · ${item.name} [${item.scenario}] v${item.version}`,
                          }))
                        : (runsQuery.data?.items ?? []).map((item) => ({
                            value: item.id,
                            label: `${item.name} · ${item.status} · ${formatTime(item.createdAt)}`,
                          }))
                    }
                  />
                  <Button
                    disabled={!linkTargetId}
                    loading={linkMutation.isPending}
                    onClick={() => {
                      if (!linkTargetId) return;
                      linkMutation.mutate({
                        defectId: detail.id,
                        targetType: linkType,
                        targetId: linkTargetId,
                      });
                    }}
                  >
                    关联
                  </Button>
                </Space>
              )}
              {detail.relatedRuns.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Typography.Text type="secondary">相关运行：</Typography.Text>
                  <Space wrap size={4} style={{ marginTop: 4 }}>
                    {detail.relatedRuns.map((run) => (
                      <Tag key={run.id} color={run.isRegression ? 'purple' : 'blue'}>
                        {run.name} · {run.status}
                        {run.isRegression ? ' · 回归' : ''}
                      </Tag>
                    ))}
                  </Space>
                </div>
              )}
            </Card>

            <Card size="small" title="活动记录">
              {canEdit && (
                <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
                  <Input.TextArea
                    rows={2}
                    maxLength={5000}
                    value={commentText}
                    onChange={(event) => setCommentText(event.target.value)}
                    placeholder="添加评论..."
                  />
                  <Button
                    type="primary"
                    loading={commentMutation.isPending}
                    disabled={!commentText.trim()}
                    onClick={() => {
                      if (!commentText.trim()) return;
                      commentMutation.mutate({ defectId: detail.id, content: commentText.trim() });
                    }}
                  >
                    发表评论
                  </Button>
                </Space.Compact>
              )}
              <Timeline
                items={detail.activities.map((activity) => ({
                  color:
                    activity.type === 'regression_failed'
                      ? 'red'
                      : activity.type === 'regression_passed'
                        ? 'green'
                        : activity.type === 'comment'
                          ? 'blue'
                          : 'gray',
                  children: (
                    <div>
                      <div>
                        <Tag>{DEFECT_ACTIVITY_LABELS[activity.type] ?? activity.type}</Tag>
                        <span style={{ fontWeight: 600 }}>
                          {activity.actorName ?? activity.actorEmail ?? '系统'}
                        </span>
                        <span
                          style={{ marginLeft: 8, fontSize: 12, color: 'var(--tm-text-tertiary)' }}
                        >
                          {formatTime(activity.createdAt)}
                        </span>
                      </div>
                      <div style={{ marginTop: 4 }}>{activity.content}</div>
                    </div>
                  ),
                }))}
              />
            </Card>
          </div>
        )}
      </Drawer>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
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
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel, enumTagMeta } from '@/i18n/enums';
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

const LINK_TYPE_LABELS: Record<string, string> = {
  case: '用例',
  run: '运行',
  result: '结果',
  artifact: '证据',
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

function failedAssertionMessages(
  assertions: Array<Record<string, unknown>> | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  const failed = (assertions ?? []).filter(
    (item) => (item as { passed?: boolean }).passed === false,
  ) as Array<{ message?: string; type?: string }>;
  return failed
    .map(
      (item) =>
        item.message ??
        t('{type} 断言失败', {
          type: enumLabel('assertionType', item.type ?? 'assertion', t),
        }),
    )
    .join('; ');
}

function linkTargetSummary(
  link: DefectLink,
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  const target = link.target as Record<string, unknown> | null | undefined;
  if (!target) return link.targetId;
  if (link.targetType === 'case') {
    if (target.exists === false) return t('用例已删除（{id}）', { id: link.targetId });
    return t('{method} {path} · 当前版本 v{version} · {status}', {
      method: String(target.method ?? ''),
      path: String(target.path ?? ''),
      version: String(target.version ?? '-'),
      status: enumLabel('caseStatus', String(target.status ?? ''), t),
    });
  }
  if (link.targetType === 'run') {
    if (target.exists === false) return t('运行已删除（{id}）', { id: link.targetId });
    return `${String(target.name ?? '')} · ${enumLabel('runStatus', String(target.status ?? ''), t)}`;
  }
  if (link.targetType === 'result') {
    if (target.exists === false) return t('结果已删除（{id}）', { id: link.targetId });
    return t('{status} · 用例版本 v{version} · {time}', {
      status: enumLabel('resultStatus', String(target.status ?? ''), t),
      version: String(target.caseVersion ?? '-'),
      time: formatDateTime(String(target.executedAt ?? '')),
    });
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
  const { t } = useI18n();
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
      message.success(t('已创建缺陷 {code}', { code: defect.code }));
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
      message.success(t('缺陷已更新'));
      setEditOpen(false);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const transitionMutation = useMutation({
    mutationFn: ({ defectId, status }: { defectId: string; status: DefectStatus }) =>
      defectsApi.transition(projectId, defectId, { status }),
    onSuccess: (_data, variables) => {
      message.success(
        t('状态已更新为「{status}」', { status: t(DEFECT_STATUS_META[variables.status].label) }),
      );
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const commentMutation = useMutation({
    mutationFn: ({ defectId, content }: { defectId: string; content: string }) =>
      defectsApi.comment(projectId, defectId, content),
    onSuccess: () => {
      setCommentText('');
      message.success(t('评论已添加'));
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
        message.success(result.hint ?? t('回归通过'));
      } else if (result.outcome === 'failed') {
        message.warning(result.hint ?? t('回归失败'));
      } else {
        message.info(result.hint ?? t('回归结果：{outcome}', { outcome: result.outcome }));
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
      message.success(t('已关联'));
      setLinkTargetId(undefined);
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const unlinkMutation = useMutation({
    mutationFn: (input: { defectId: string; linkId: string }) =>
      defectsApi.removeLink(projectId, input.defectId, input.linkId),
    onSuccess: () => {
      message.success(t('已解除关联'));
      refreshDefects();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (defectId: string) => defectsApi.remove(projectId, defectId),
    onSuccess: () => {
      message.success(t('缺陷已删除'));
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
        label={t('缺陷标题')}
        name="title"
        rules={[{ required: true, message: t('请输入缺陷标题') }]}
      >
        <Input maxLength={300} />
      </Form.Item>
      <Form.Item label={t('描述')} name="description">
        <Input.TextArea rows={3} maxLength={10000} />
      </Form.Item>
      <Space size={16} wrap>
        <Form.Item label={t('严重级别')} name="severity" rules={[{ required: true }]}>
          <Select
            style={{ width: 130 }}
            options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
              value,
              label: t(meta.label),
            }))}
          />
        </Form.Item>
        <Form.Item label={t('优先级')} name="priority" rules={[{ required: true }]}>
          <Select
            style={{ width: 120 }}
            options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
              value,
              label: t(meta.label),
            }))}
          />
        </Form.Item>
        <Form.Item label={t('指派给')} name="assigneeId">
          <Select
            allowClear
            style={{ width: 220 }}
            placeholder={t('未指派')}
            options={memberOptions}
          />
        </Form.Item>
        <Form.Item label={t('环境')} name="environmentId">
          <Select
            allowClear
            style={{ width: 180 }}
            placeholder={t('可选')}
            options={environments.map((env) => ({ value: env.id, label: env.name }))}
          />
        </Form.Item>
        <Form.Item label={t('发现版本')} name="foundVersion">
          <Input style={{ width: 130 }} placeholder={t('如 1.0.0')} />
        </Form.Item>
        {includeFixedVersion && (
          <Form.Item label={t('修复版本')} name="fixedVersion">
            <Input style={{ width: 130 }} placeholder={t('如 1.1.0')} />
          </Form.Item>
        )}
      </Space>
      <Form.Item label={t('标签')} name="tags">
        <Select mode="tags" placeholder={t('输入标签后回车')} />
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
        <Statistic title={t('未关闭')} value={stats?.open ?? 0} />
        <Statistic title={t('缺陷总数')} value={stats?.total ?? 0} />
        <Statistic title={t('已关闭')} value={stats?.closed ?? 0} />
        <Statistic title={t('未指派')} value={stats?.unassigned ?? 0} />
        <Statistic title={t('曾复发')} value={stats?.reopened ?? 0} />
        <div>
          <div style={{ fontSize: 14, color: 'var(--tm-text-tertiary)', marginBottom: 6 }}>
            {t('严重级别分布')}
          </div>
          <Space wrap size={4}>
            {Object.entries(DEFECT_SEVERITY_META).map(([key, meta]) => (
              <Tag key={key} color={meta.color}>
                {t(meta.label)} {stats?.bySeverity[key] ?? 0}
              </Tag>
            ))}
          </Space>
        </div>
      </Space>

      <Space wrap style={{ marginBottom: 16 }}>
        <Select
          allowClear
          placeholder={t('状态')}
          style={{ width: 130 }}
          value={filters.status}
          onChange={(value) => setFilters((prev) => ({ ...prev, status: value }))}
          options={Object.entries(DEFECT_STATUS_META).map(([value, meta]) => ({
            value,
            label: t(meta.label),
          }))}
        />
        <Select
          allowClear
          placeholder={t('严重级别')}
          style={{ width: 120 }}
          value={filters.severity}
          onChange={(value) => setFilters((prev) => ({ ...prev, severity: value }))}
          options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
            value,
            label: t(meta.label),
          }))}
        />
        <Select
          allowClear
          placeholder={t('优先级')}
          style={{ width: 110 }}
          value={filters.priority}
          onChange={(value) => setFilters((prev) => ({ ...prev, priority: value }))}
          options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
            value,
            label: t(meta.label),
          }))}
        />
        <Select
          allowClear
          placeholder={t('指派给')}
          style={{ width: 190 }}
          value={filters.assigneeId}
          onChange={(value) => setFilters((prev) => ({ ...prev, assigneeId: value }))}
          options={[{ value: 'unassigned', label: t('未指派') }, ...memberOptions]}
        />
        <Select
          allowClear
          placeholder={t('环境')}
          style={{ width: 150 }}
          value={filters.environmentId}
          onChange={(value) => setFilters((prev) => ({ ...prev, environmentId: value }))}
          options={environments.map((env) => ({ value: env.id, label: env.name }))}
        />
        <Input.Search
          allowClear
          placeholder={t('搜索编号 / 标题 / 描述')}
          style={{ width: 220 }}
          onSearch={(value) => setFilters((prev) => ({ ...prev, q: value.trim() || undefined }))}
        />
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          {t('新建缺陷')}
        </Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('共 {count} 条', { count: defects.length })}
        </span>
      </Space>

      <Table<DefectItem>
        rowKey="id"
        loading={defectsQuery.isLoading}
        dataSource={defects}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1500 }}
        columns={[
          {
            title: t('编号'),
            dataIndex: 'code',
            width: 90,
            render: (value: string) => <Tag color="volcano">{value}</Tag>,
          },
          {
            title: t('缺陷'),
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
            title: t('状态'),
            dataIndex: 'status',
            width: 110,
            render: (value: DefectStatus) => {
              const meta = DEFECT_STATUS_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{t(meta.label)}</Tag>;
            },
          },
          {
            title: t('严重级别'),
            dataIndex: 'severity',
            width: 100,
            render: (value: DefectSeverity) => {
              const meta = DEFECT_SEVERITY_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{t(meta.label)}</Tag>;
            },
          },
          {
            title: t('优先级'),
            dataIndex: 'priority',
            width: 90,
            render: (value: DefectPriority) => {
              const meta = DEFECT_PRIORITY_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{t(meta.label)}</Tag>;
            },
          },
          {
            title: t('指派给'),
            width: 130,
            render: (_, record) =>
              record.assigneeName ? (
                <span>{record.assigneeName}</span>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('未指派')}</span>
              ),
          },
          {
            title: t('环境'),
            dataIndex: 'environmentName',
            width: 100,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: t('关联用例'),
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
            title: t('最近回归'),
            width: 150,
            render: (_, record) =>
              record.lastRegressionStatus ? (
                <div>
                  <Tag color={record.lastRegressionStatus === 'passed' ? 'green' : 'red'}>
                    {record.lastRegressionStatus === 'passed' ? t('通过') : t('失败')}
                  </Tag>
                  <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                    {formatDateTime(record.lastRegressionAt)}
                  </div>
                </div>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('未回归')}</span>
              ),
          },
          {
            title: t('更新时间'),
            dataIndex: 'updatedAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作'),
            width: 100,
            fixed: 'right',
            render: (_, record) => (
              <Button type="link" size="small" onClick={() => setSelectedDefectId(record.id)}>
                {t('查看详情')}
              </Button>
            ),
          },
        ]}
      />

      <Drawer
        title={t('新建缺陷')}
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        width={800}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setCreateOpen(false)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={createMutation.isPending}
              disabled={!canEdit}
              onClick={() => createForm.submit()}
            >
              {t('创建')}
            </Button>
          </div>
        }
      >
        <Form
          form={createForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => createMutation.mutate(values)}
        >
          {renderFormFields(false)}
        </Form>
      </Drawer>

      <Drawer
        title={t('编辑缺陷')}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        width={800}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setEditOpen(false)}>{t('取消')}</Button>
            <Button
              type="primary"
              loading={editMutation.isPending}
              disabled={!canEdit}
              onClick={() => editForm.submit()}
            >
              {t('保存')}
            </Button>
          </div>
        }
      >
        <Form
          form={editForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => editMutation.mutate(values)}
        >
          {renderFormFields(true)}
        </Form>
      </Drawer>

      <Drawer
        title={detail ? `${detail.code} · ${detail.title}` : t('缺陷详情')}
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
                {t((DEFECT_STATUS_META[detail.status] ?? { label: detail.status }).label)}
              </Tag>
              <Tag color={(DEFECT_SEVERITY_META[detail.severity] ?? { color: 'default' }).color}>
                {t('严重级别：{value}', {
                  value: t(
                    (DEFECT_SEVERITY_META[detail.severity] ?? { label: detail.severity }).label,
                  ),
                })}
              </Tag>
              <Tag color={(DEFECT_PRIORITY_META[detail.priority] ?? { color: 'default' }).color}>
                {t('优先级：{value}', {
                  value: t(
                    (DEFECT_PRIORITY_META[detail.priority] ?? { label: detail.priority }).label,
                  ),
                })}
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
                  {t(DEFECT_TRANSITION_LABELS[status] ?? status)}
                </Button>
              ))}
              <Button
                type="primary"
                disabled={!canEdit || runnableCases.length === 0}
                loading={regressionMutation.isPending}
                onClick={() => regressionMutation.mutate(detail.id)}
              >
                {t('重新运行关联用例')}
              </Button>
              <Button disabled={!canEdit} onClick={() => openEdit(detail)}>
                {t('编辑')}
              </Button>
              {canDelete && (
                <Popconfirm
                  title={t('确定删除该缺陷？')}
                  onConfirm={() => deleteMutation.mutate(detail.id)}
                >
                  <Button danger>{t('删除')}</Button>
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
                  detail.lastRegressionAt ? (
                    <>
                      {t('最近回归时间：{time}', {
                        time: formatDateTime(detail.lastRegressionAt),
                      })}
                      {detail.regressionRun
                        ? t(' · 运行：{name}（{status}）', {
                            name: detail.regressionRun.name,
                            status: enumLabel('runStatus', detail.regressionRun.status, t),
                          })
                        : ''}
                    </>
                  ) : undefined
                }
              />
            )}

            <Descriptions size="small" bordered column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('编号')}>{detail.code}</Descriptions.Item>
              <Descriptions.Item label={t('指派给')}>
                {detail.assigneeName
                  ? `${detail.assigneeName}${detail.assigneeEmail ? ` (${detail.assigneeEmail})` : ''}`
                  : t('未指派')}
              </Descriptions.Item>
              <Descriptions.Item label={t('报告人')}>
                {detail.reporterName ?? detail.reporterEmail ?? '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('环境')}>
                {detail.environmentName ?? '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('发现版本')}>
                {detail.foundVersion || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('修复版本')}>
                {detail.fixedVersion || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('关联用例')}>
                {detail.case
                  ? t('{method} {path} · {name}（当前 v{version}）', {
                      method: detail.case.method,
                      path: detail.case.path,
                      name: detail.case.name,
                      version: detail.case.version,
                    })
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('缺陷记录用例版本')}>
                {detail.caseVersion != null ? `v${detail.caseVersion}` : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('来源运行')}>{detail.run?.name ?? '-'}</Descriptions.Item>
              <Descriptions.Item label={t('最近回归运行')}>
                {detail.regressionRun
                  ? t('{name}（{status}）', {
                      name: detail.regressionRun.name,
                      status: enumLabel('runStatus', detail.regressionRun.status, t),
                    })
                  : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('创建时间')}>
                {formatDateTime(detail.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('更新时间')}>
                {formatDateTime(detail.updatedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('关闭时间')}>
                {formatDateTime(detail.closedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('重新打开次数')}>{detail.reopenCount}</Descriptions.Item>
              <Descriptions.Item label={t('描述')} span={2}>
                {detail.description || '-'}
              </Descriptions.Item>
            </Descriptions>

            <Card
              size="small"
              title={t('证据快照（历史记录 · 用例版本 v{version}）', {
                version: evidence.caseVersion ?? detail.caseVersion ?? '-',
              })}
              style={{ marginBottom: 12 }}
            >
              {detail.relatedCases.some((item) => item.versionChanged) && (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 8 }}
                  message={t('关联用例已更新版本，缺陷证据保留创建时的历史快照')}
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
                      {
                        title: t('断言'),
                        dataIndex: 'type',
                        width: 120,
                        render: (value: string) => enumLabel('assertionType', value ?? '', t),
                      },
                      {
                        title: t('结果'),
                        dataIndex: 'passed',
                        width: 70,
                        render: (value: boolean) => (
                          <Tag color={value ? 'green' : 'red'}>{value ? t('通过') : t('失败')}</Tag>
                        ),
                      },
                      {
                        title: t('预期'),
                        dataIndex: 'expected',
                        render: (value: unknown) => formatValue(value),
                      },
                      {
                        title: t('实际'),
                        dataIndex: 'actual',
                        render: (value: unknown) => formatValue(value),
                      },
                      { title: t('说明'), dataIndex: 'message' },
                    ]}
                  />
                  <Space align="start" size={12} wrap>
                    <div style={{ width: 430 }}>
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>
                        {t('请求快照（创建时）')}
                      </div>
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
                      <div style={{ fontWeight: 600, marginBottom: 4 }}>
                        {t('响应快照（创建时）')}
                      </div>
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
                    {t('来源运行：{source} · 执行时间：{time} · 结果 ID：{resultId}', {
                      source: evidence.runName ?? evidence.runId ?? '-',
                      time: formatDateTime(evidence.executedAt),
                      resultId: evidence.resultId,
                    })}
                    {evidence.artifacts?.snapshotKey
                      ? t(' · 证据文件：{key}', { key: String(evidence.artifacts.snapshotKey) })
                      : ''}
                  </div>
                </>
              ) : (
                <Typography.Text type="secondary">
                  {t('手动创建的缺陷暂无执行证据快照，可通过关联运行或结果补充证据。')}
                </Typography.Text>
              )}
            </Card>

            <Card size="small" title={t('关联用例与最新执行结果')} style={{ marginBottom: 12 }}>
              <Table<DefectRelatedCase>
                rowKey="caseId"
                size="small"
                pagination={false}
                dataSource={detail.relatedCases}
                columns={[
                  {
                    title: t('用例'),
                    render: (_, record) =>
                      record.exists ? (
                        <div>
                          <div>
                            <Tag color="blue">{record.method}</Tag>
                            {record.path}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                            {record.name} ·{' '}
                            {record.scenario ? enumLabel('scenario', record.scenario, t) : '-'}
                          </div>
                        </div>
                      ) : (
                        <Tag color="red">{t('用例已删除')}</Tag>
                      ),
                  },
                  {
                    title: t('当前版本'),
                    width: 90,
                    render: (_, record) =>
                      record.currentVersion ? <Tag>v{record.currentVersion}</Tag> : '-',
                  },
                  {
                    title: t('缺陷记录版本'),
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
                    title: t('版本变化'),
                    width: 90,
                    render: (_, record) =>
                      record.versionChanged ? (
                        <Tag color="orange">{t('已变更')}</Tag>
                      ) : (
                        <Tag>{t('一致')}</Tag>
                      ),
                  },
                  {
                    title: t('最新执行结果'),
                    render: (_, record) =>
                      record.latestResult ? (
                        <div>
                          {(() => {
                            const meta = enumTagMeta('resultStatus', record.latestResult.status, t);
                            return <Tag color={meta.color}>{meta.label}</Tag>;
                          })()}
                          <span style={{ fontSize: 12 }}>
                            v{record.latestResult.caseVersion} ·{' '}
                            {record.latestResult.runName ?? '-'} ·{' '}
                            {formatDateTime(record.latestResult.executedAt)}
                          </span>
                          {record.latestResult.error ? (
                            <div style={{ color: '#cf1322', fontSize: 12 }}>
                              {record.latestResult.error}
                            </div>
                          ) : record.latestResult.status !== 'passed' ? (
                            <div style={{ color: '#cf1322', fontSize: 12 }}>
                              {failedAssertionMessages(record.latestResult.assertionResults, t)}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <span style={{ color: 'var(--tm-text-tertiary)' }}>
                          {t('暂无执行记录')}
                        </span>
                      ),
                  },
                ]}
              />
            </Card>

            <Card size="small" title={t('关联对象')} style={{ marginBottom: 12 }}>
              <Table<DefectLink>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={detail.links}
                columns={[
                  {
                    title: t('类型'),
                    dataIndex: 'targetType',
                    width: 80,
                    render: (value: string) => <Tag>{t(LINK_TYPE_LABELS[value] ?? value)}</Tag>,
                  },
                  {
                    title: t('对象'),
                    render: (_, record) => (
                      <div>
                        <div>{record.label || record.targetId}</div>
                        <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                          {linkTargetSummary(record, t)}
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: t('操作'),
                    width: 100,
                    render: (_, record) =>
                      canEdit ? (
                        <Popconfirm
                          title={t('确定解除关联？')}
                          onConfirm={() =>
                            unlinkMutation.mutate({ defectId: detail.id, linkId: record.id })
                          }
                        >
                          <Button type="link" danger size="small">
                            {t('解除关联')}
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
                      { value: 'case', label: t('关联用例') },
                      { value: 'run', label: t('关联运行') },
                    ]}
                  />
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    style={{ width: 420 }}
                    placeholder={
                      linkType === 'case' ? t('选择要关联的用例') : t('选择要关联的运行')
                    }
                    value={linkTargetId}
                    onChange={setLinkTargetId}
                    options={
                      linkType === 'case'
                        ? (casesQuery.data ?? []).map((item) => ({
                            value: item.id,
                            label: `${item.method} ${item.path} · ${item.name} [${enumLabel(
                              'scenario',
                              item.scenario,
                              t,
                            )}] v${item.version}`,
                          }))
                        : (runsQuery.data?.items ?? []).map((item) => ({
                            value: item.id,
                            label: `${item.name} · ${enumLabel('runStatus', item.status, t)} · ${formatDateTime(item.createdAt)}`,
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
                    {t('关联')}
                  </Button>
                </Space>
              )}
              {detail.relatedRuns.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Typography.Text type="secondary">{t('相关运行：')}</Typography.Text>
                  <Space wrap size={4} style={{ marginTop: 4 }}>
                    {detail.relatedRuns.map((run) => (
                      <Tag key={run.id} color={run.isRegression ? 'purple' : 'blue'}>
                        {run.name} · {enumLabel('runStatus', run.status, t)}
                        {run.isRegression ? ` · ${t('回归')}` : ''}
                      </Tag>
                    ))}
                  </Space>
                </div>
              )}
            </Card>

            <Card size="small" title={t('活动记录')}>
              {canEdit && (
                <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
                  <Input.TextArea
                    rows={2}
                    maxLength={5000}
                    value={commentText}
                    onChange={(event) => setCommentText(event.target.value)}
                    placeholder={t('添加评论...')}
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
                    {t('发表评论')}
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
                        <Tag>{t(DEFECT_ACTIVITY_LABELS[activity.type] ?? activity.type)}</Tag>
                        <span style={{ fontWeight: 600 }}>
                          {activity.actorName ?? activity.actorEmail ?? t('系统')}
                        </span>
                        <span
                          style={{ marginLeft: 8, fontSize: 12, color: 'var(--tm-text-tertiary)' }}
                        >
                          {formatDateTime(activity.createdAt)}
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

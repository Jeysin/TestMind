import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
} from 'antd';
import { useState } from 'react';
import {
  assetsApi,
  type CaseDiffEntry,
  type CaseVersionSummary,
  systemModelApi,
  type TestCase,
  testCasesApi,
} from '@/services/api';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const SCENARIO_COLORS: Record<string, string> = {
  positive: 'green',
  negative: 'orange',
  boundary: 'blue',
  auth: 'purple',
  exception: 'red',
  idempotency: 'cyan',
  not_found: 'default',
};

const RUN_STATUS_COLORS: Record<string, string> = {
  passed: 'green',
  failed: 'red',
  error: 'orange',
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

interface CaseFormValues {
  name: string;
  description?: string;
  method: string;
  path: string;
  scenario: string;
  tags?: string[];
  requestText: string;
  assertionsText: string;
  variablesText: string;
  scriptsPre?: string;
  scriptsPost?: string;
  extractionsText?: string;
  changeSummary?: string;
}

export function TestCasesTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [scenarioFilter, setScenarioFilter] = useState<string | undefined>();
  const [qFilter, setQFilter] = useState<string | undefined>();
  const [tagInput, setTagInput] = useState('');
  const [tagFilter, setTagFilter] = useState<string | undefined>();
  const [editing, setEditing] = useState<TestCase | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [versionsCase, setVersionsCase] = useState<TestCase | null>(null);
  const [diffFrom, setDiffFrom] = useState<number | undefined>();
  const [diffTo, setDiffTo] = useState<number | undefined>();
  const [exporting, setExporting] = useState<'json' | 'yaml' | null>(null);
  const [form] = Form.useForm<CaseFormValues>();

  const casesQuery = useQuery({
    queryKey: [
      'project',
      projectId,
      'test-cases',
      statusFilter,
      scenarioFilter,
      qFilter,
      tagFilter,
    ],
    queryFn: () =>
      testCasesApi.list(projectId, {
        pageSize: 100,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(scenarioFilter ? { scenario: scenarioFilter } : {}),
        ...(qFilter ? { q: qFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
      }),
  });
  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const { hasActiveTask } = useGenerationTasks(projectId, () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
  });
  const createTask = useCreateGenerationTask(projectId);
  const hasModel = Boolean(modelQuery.data?.model);

  const detailQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', versionsCase?.id, 'detail'],
    queryFn: () => testCasesApi.get(projectId, versionsCase?.id as string),
    enabled: Boolean(versionsCase),
  });

  const versions = detailQuery.data?.versions ?? [];
  const activeTo = diffTo ?? versions[0]?.version;
  const activeFrom =
    diffFrom ??
    (versions.length > 1 ? versions[versions.length - 1].version : versions[0]?.version);

  const diffQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', versionsCase?.id, 'diff', activeFrom, activeTo],
    queryFn: () =>
      testCasesApi.diff(
        projectId,
        versionsCase?.id as string,
        activeFrom as number,
        activeTo as number,
      ),
    enabled: Boolean(versionsCase && activeFrom && activeTo && activeFrom !== activeTo),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
  };

  const updateMutation = useMutation({
    mutationFn: (values: CaseFormValues) => {
      if (!editing) throw new Error('No case selected');
      let request: Record<string, unknown>;
      let assertions: Array<Record<string, unknown>>;
      let variables: Array<Record<string, unknown>>;
      let extractions: Array<Record<string, unknown>> = [];
      try {
        request = JSON.parse(values.requestText || '{}') as Record<string, unknown>;
        assertions = JSON.parse(values.assertionsText || '[]') as Array<Record<string, unknown>>;
        variables = JSON.parse(values.variablesText || '[]') as Array<Record<string, unknown>>;
        extractions = JSON.parse(values.extractionsText || '[]') as Array<Record<string, unknown>>;
      } catch {
        throw new Error('请求、断言、变量与提取规则必须是合法 JSON');
      }
      return testCasesApi.update(projectId, editing.id, {
        name: values.name,
        description: values.description ?? '',
        method: values.method,
        path: values.path,
        scenario: values.scenario,
        tags: values.tags ?? [],
        request,
        assertions,
        variables,
        scripts: {
          ...(values.scriptsPre ? { pre: values.scriptsPre } : {}),
          ...(values.scriptsPost ? { post: values.scriptsPost } : {}),
        },
        extractions,
        ...(values.changeSummary ? { changeSummary: values.changeSummary } : {}),
      });
    },
    onSuccess: (updated) => {
      message.success(`用例已保存（当前版本 v${updated.version}）`);
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({
      caseId,
      action,
    }: {
      caseId: string;
      action: 'approve' | 'reject' | 'archive' | 'restore';
    }) => {
      if (action === 'approve') return testCasesApi.approve(projectId, caseId);
      if (action === 'reject') return testCasesApi.reject(projectId, caseId);
      if (action === 'archive') return testCasesApi.archive(projectId, caseId);
      return testCasesApi.restore(projectId, caseId);
    },
    onSuccess: () => {
      message.success('用例状态已更新');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const bulkApproveMutation = useMutation({
    mutationFn: () => testCasesApi.bulkApprove(projectId),
    onSuccess: (result) => {
      message.success(`已采纳 ${result.approved} 条草稿用例`);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (caseId: string) => testCasesApi.remove(projectId, caseId),
    onSuccess: () => {
      message.success('用例已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: ({ caseId, version }: { caseId: string; version: number }) =>
      testCasesApi.rollback(projectId, caseId, version),
    onSuccess: (updated) => {
      message.success(`已回滚，生成新版本 v${updated.version}`);
      setDiffFrom(undefined);
      setDiffTo(undefined);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openEdit = (testCase: TestCase) => {
    setEditing(testCase);
    form.setFieldsValue({
      name: testCase.name,
      description: testCase.description,
      method: testCase.method,
      path: testCase.path,
      scenario: testCase.scenario,
      tags: testCase.tags ?? [],
      requestText: JSON.stringify(testCase.request ?? {}, null, 2),
      assertionsText: JSON.stringify(testCase.assertions ?? [], null, 2),
      variablesText: JSON.stringify(testCase.variables ?? [], null, 2),
      scriptsPre: testCase.scripts?.pre ?? '',
      scriptsPost: testCase.scripts?.post ?? '',
      extractionsText: JSON.stringify(testCase.extractions ?? [], null, 2),
      changeSummary: '',
    });
    setModalOpen(true);
  };

  const openVersions = (testCase: TestCase) => {
    setDiffFrom(undefined);
    setDiffTo(undefined);
    setVersionsCase(testCase);
  };

  const handleExport = async (format: 'json' | 'yaml') => {
    setExporting(format);
    try {
      const filename = await assetsApi.export(projectId, {
        format,
        includeVersions: true,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
      });
      message.success(`已导出 ${filename}`);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setExporting(null);
    }
  };

  const cases = casesQuery.data?.items ?? [];

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Input.Search
          allowClear
          placeholder="搜索名称 / 描述 / 路径"
          style={{ width: 220 }}
          onSearch={(value) => setQFilter(value.trim() || undefined)}
        />
        <Select
          allowClear
          placeholder="状态"
          style={{ width: 130 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'draft', label: '草稿' },
            { value: 'approved', label: '已采纳' },
            { value: 'rejected', label: '已拒绝' },
            { value: 'archived', label: '已归档' },
          ]}
        />
        <Select
          allowClear
          placeholder="场景"
          style={{ width: 150 }}
          value={scenarioFilter}
          onChange={setScenarioFilter}
          options={[
            'positive',
            'negative',
            'boundary',
            'auth',
            'exception',
            'idempotency',
            'not_found',
          ].map((value) => ({ value, label: value }))}
        />
        <Input
          allowClear
          placeholder="标签筛选（回车确认）"
          style={{ width: 190 }}
          value={tagInput}
          onChange={(event) => {
            setTagInput(event.target.value);
            if (!event.target.value) setTagFilter(undefined);
          }}
          onPressEnter={() => setTagFilter(tagInput.trim() || undefined)}
        />
        <Button
          type="primary"
          disabled={!canEdit || !hasModel || hasActiveTask}
          loading={createTask.isPending}
          onClick={() => createTask.mutate({ type: 'api_cases' })}
        >
          AI 生成接口用例
        </Button>
        <Button
          disabled={!canEdit}
          loading={bulkApproveMutation.isPending}
          onClick={() => bulkApproveMutation.mutate()}
        >
          一键采纳全部草稿
        </Button>
        <Button loading={exporting === 'json'} onClick={() => void handleExport('json')}>
          导出 JSON
        </Button>
        <Button loading={exporting === 'yaml'} onClick={() => void handleExport('yaml')}>
          导出 YAML
        </Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>共 {cases.length} 条</span>
      </Space>

      <Table<TestCase>
        rowKey="id"
        loading={casesQuery.isLoading}
        dataSource={cases}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1500 }}
        columns={[
          {
            title: '状态',
            dataIndex: 'status',
            width: 90,
            render: (value: string) => (
              <Tag
                color={
                  value === 'approved'
                    ? 'green'
                    : value === 'rejected'
                      ? 'red'
                      : value === 'archived'
                        ? 'default'
                        : 'blue'
                }
              >
                {value === 'approved'
                  ? '已采纳'
                  : value === 'rejected'
                    ? '已拒绝'
                    : value === 'archived'
                      ? '已归档'
                      : '草稿'}
              </Tag>
            ),
          },
          {
            title: '场景',
            dataIndex: 'scenario',
            width: 110,
            render: (value: string) => (
              <Tag color={SCENARIO_COLORS[value] ?? 'default'}>{value}</Tag>
            ),
          },
          {
            title: '接口',
            width: 260,
            render: (_, record) => (
              <span>
                <Tag color="blue">{record.method}</Tag>
                {record.path}
              </span>
            ),
          },
          {
            title: '用例',
            render: (_, record) => (
              <div>
                <Tooltip
                  title={
                    (record.validationReport as { rationale?: string } | undefined)?.rationale ??
                    record.description
                  }
                >
                  <span>{record.name}</span>
                </Tooltip>
                <div style={{ marginTop: 4 }}>
                  {(record.tags ?? []).map((tag) => (
                    <Tag key={tag} color="geekblue" style={{ marginBottom: 2 }}>
                      {tag}
                    </Tag>
                  ))}
                </div>
              </div>
            ),
          },
          {
            title: '版本',
            dataIndex: 'version',
            width: 70,
            render: (value: number) => <Tag>v{value ?? 1}</Tag>,
          },
          {
            title: '质量信号',
            width: 230,
            render: (_, record) => (
              <div style={{ fontSize: 12, lineHeight: '20px' }}>
                <div>
                  {record.lastRunStatus ? (
                    <Tag color={RUN_STATUS_COLORS[record.lastRunStatus] ?? 'default'}>
                      {record.lastRunStatus}
                    </Tag>
                  ) : (
                    <Tag>未运行</Tag>
                  )}
                  执行 {record.runCount ?? 0} 次 · 通过 {record.passCount ?? 0} 次
                </div>
                <div>
                  稳定 {Math.round((record.stabilityScore ?? 0) * 100)}% · 平均{' '}
                  {Math.round(record.avgDurationMs ?? 0)}ms
                </div>
                <div style={{ color: 'var(--tm-text-tertiary)' }}>
                  最后验证：{formatTime(record.lastVerifiedAt)}
                </div>
              </div>
            ),
          },
          {
            title: '置信度',
            dataIndex: 'confidence',
            width: 80,
            render: (value: number) => `${Math.round((value ?? 0) * 100)}%`,
          },
          {
            title: '断言强度',
            dataIndex: 'assertionStrength',
            width: 90,
            render: (value: number) => (
              <Tag color={value >= 3 ? 'green' : value >= 2 ? 'blue' : 'default'}>{value}/4</Tag>
            ),
          },
          {
            title: '操作',
            width: 300,
            fixed: 'right',
            render: (_, record) => (
              <Space wrap size={0}>
                {record.status === 'draft' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'approve' })}
                  >
                    采纳
                  </Button>
                )}
                {record.status !== 'rejected' && record.status !== 'archived' && (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'reject' })}
                  >
                    拒绝
                  </Button>
                )}
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  编辑
                </Button>
                <Button type="link" size="small" onClick={() => openVersions(record)}>
                  版本
                </Button>
                {record.status === 'archived' ? (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'restore' })}
                  >
                    恢复
                  </Button>
                ) : (
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'archive' })}
                  >
                    归档
                  </Button>
                )}
                {(role === 'owner' || role === 'admin') && (
                  <Popconfirm
                    title="确定删除该用例？"
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title="编辑用例"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={updateMutation.isPending}
        width={820}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => updateMutation.mutate(values)}
        >
          <Form.Item
            label="用例名称"
            name="name"
            rules={[{ required: true, message: '请输入名称' }]}
          >
            <Input maxLength={300} />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item label="方法" name="method" rules={[{ required: true }]}>
              <Select
                style={{ width: 120 }}
                options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((value) => ({
                  value,
                  label: value,
                }))}
              />
            </Form.Item>
            <Form.Item label="路径" name="path" rules={[{ required: true, message: '请输入路径' }]}>
              <Input style={{ width: 300 }} />
            </Form.Item>
            <Form.Item label="场景" name="scenario" rules={[{ required: true }]}>
              <Select
                style={{ width: 150 }}
                options={[
                  'positive',
                  'negative',
                  'boundary',
                  'auth',
                  'exception',
                  'idempotency',
                  'not_found',
                ].map((value) => ({ value, label: value }))}
              />
            </Form.Item>
          </Space>
          <Form.Item label="标签" name="tags">
            <Select mode="tags" placeholder="输入标签后回车，如 smoke / regression" />
          </Form.Item>
          <Form.Item label="请求（JSON，支持 {{变量}} 与 {{secret:KEY}}）" name="requestText">
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item label="断言（JSON 数组）" name="assertionsText">
            <Input.TextArea rows={6} />
          </Form.Item>
          <Form.Item label="变量（JSON 数组）" name="variablesText">
            <Input.TextArea rows={3} />
          </Form.Item>
          <Space size={16} style={{ width: '100%' }} align="start">
            <Form.Item label="前置脚本（受限沙箱）" name="scriptsPre" style={{ width: 380 }}>
              <Input.TextArea rows={4} placeholder="setVariable('key', 'value');" />
            </Form.Item>
            <Form.Item label="后置脚本（受限沙箱）" name="scriptsPost" style={{ width: 380 }}>
              <Input.TextArea rows={4} placeholder="setVariable('id', response.body.id);" />
            </Form.Item>
          </Space>
          <Form.Item
            label="变量提取（JSON 数组，如 [{&quot;name&quot;:&quot;id&quot;,&quot;path&quot;:&quot;$.id&quot;}]）"
            name="extractionsText"
          >
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item label="变更说明" name="changeSummary">
            <Input maxLength={500} placeholder="可选：描述本次修改原因，将记录在版本历史中" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`版本历史与执行记录 — ${versionsCase?.name ?? ''}`}
        open={Boolean(versionsCase)}
        onCancel={() => setVersionsCase(null)}
        footer={null}
        width={960}
        destroyOnHidden
      >
        {detailQuery.isLoading ? (
          <div>加载中...</div>
        ) : (
          <div>
            <Descriptions size="small" column={3} style={{ marginBottom: 12 }}>
              <Descriptions.Item label="当前版本">v{detailQuery.data?.version}</Descriptions.Item>
              <Descriptions.Item label="累计执行">
                {detailQuery.data?.runCount ?? 0} 次
              </Descriptions.Item>
              <Descriptions.Item label="稳定性">
                {Math.round((detailQuery.data?.stabilityScore ?? 0) * 100)}%
              </Descriptions.Item>
            </Descriptions>

            <Table<CaseVersionSummary>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={versions}
              style={{ marginBottom: 16 }}
              columns={[
                {
                  title: '版本',
                  dataIndex: 'version',
                  width: 70,
                  render: (value: number) => <Tag>v{value}</Tag>,
                },
                { title: '变更说明', dataIndex: 'changeSummary' },
                {
                  title: '时间',
                  dataIndex: 'createdAt',
                  width: 180,
                  render: (value: string) => formatTime(value),
                },
                {
                  title: '操作',
                  width: 150,
                  render: (_, record) =>
                    canEdit && record.version !== detailQuery.data?.version ? (
                      <Popconfirm
                        title={`确定回滚到 v${record.version}？将生成一个新版本`}
                        onConfirm={() =>
                          versionsCase &&
                          rollbackMutation.mutate({
                            caseId: versionsCase.id,
                            version: record.version,
                          })
                        }
                      >
                        <Button type="link" size="small">
                          回滚到此版本
                        </Button>
                      </Popconfirm>
                    ) : null,
                },
              ]}
            />

            <Space style={{ marginBottom: 8 }}>
              <span>版本对比：</span>
              <Select
                style={{ width: 100 }}
                value={activeFrom}
                onChange={setDiffFrom}
                options={versions.map((item) => ({
                  value: item.version,
                  label: `v${item.version}`,
                }))}
              />
              <span>→</span>
              <Select
                style={{ width: 100 }}
                value={activeTo}
                onChange={setDiffTo}
                options={versions.map((item) => ({
                  value: item.version,
                  label: `v${item.version}`,
                }))}
              />
            </Space>
            <Table<CaseDiffEntry>
              rowKey={(record) => `${record.path}-${record.kind}`}
              size="small"
              pagination={false}
              loading={diffQuery.isLoading}
              dataSource={activeFrom === activeTo ? [] : (diffQuery.data?.changes ?? [])}
              style={{ marginBottom: 16 }}
              columns={[
                { title: '字段路径', dataIndex: 'path', width: 220 },
                {
                  title: '变更',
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
                  title: '变更前',
                  dataIndex: 'before',
                  render: (value: unknown) => (
                    <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
                  ),
                },
                {
                  title: '变更后',
                  dataIndex: 'after',
                  render: (value: unknown) => (
                    <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
                  ),
                },
              ]}
            />

            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={detailQuery.data?.recentResults ?? []}
              title={() => '最近执行记录'}
              columns={[
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: 90,
                  render: (value: string) => (
                    <Tag color={RUN_STATUS_COLORS[value] ?? 'default'}>{value}</Tag>
                  ),
                },
                { title: '运行', dataIndex: 'runName', ellipsis: true },
                {
                  title: '耗时',
                  dataIndex: 'durationMs',
                  width: 90,
                  render: (value: number) => `${value}ms`,
                },
                {
                  title: '时间',
                  dataIndex: 'executedAt',
                  width: 180,
                  render: (value: string) => formatTime(value),
                },
                {
                  title: '失败原因',
                  dataIndex: 'error',
                  render: (value: string | null, record) => {
                    if (value) return value;
                    const failed = (record.assertionResults ?? []).filter(
                      (item) => (item as { passed?: boolean }).passed === false,
                    ) as Array<{ message?: string }>;
                    return failed.map((item) => item.message ?? '断言失败').join('; ') || '-';
                  },
                },
              ]}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  Modal,
  message,
  Progress,
  Select,
  Space,
  Spin,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import {
  DEFECT_PRIORITY_META,
  DEFECT_SEVERITY_META,
  DEFECT_STATUS_META,
} from '@/constants/defects';
import {
  type AssertionResultView,
  type DefectPriority,
  type DefectReportItem,
  type DefectSeverity,
  defectsApi,
  membersApi,
  type RunReport,
  type RunResult,
  runsApi,
  type TestRun,
} from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const RESULT_STATUS_COLORS: Record<string, string> = {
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

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
}

function ResultDetail({
  result,
  canEdit,
  onCreateDefect,
}: {
  result: RunResult;
  canEdit: boolean;
  onCreateDefect: (result: RunResult) => void;
}) {
  return (
    <div style={{ padding: '4px 0' }}>
      {canEdit && result.status !== 'passed' && (
        <div style={{ marginBottom: 12 }}>
          <Button type="primary" danger size="small" onClick={() => onCreateDefect(result)}>
            创建缺陷
          </Button>
        </div>
      )}
      {result.error && (
        <Alert type="error" message={result.error} style={{ marginBottom: 12 }} showIcon />
      )}
      <Table<AssertionResultView>
        rowKey={(record, index) => `${record.type}-${index ?? 0}`}
        size="small"
        pagination={false}
        dataSource={result.assertions ?? []}
        style={{ marginBottom: 12 }}
        columns={[
          { title: '断言类型', dataIndex: 'type', width: 130 },
          {
            title: '结果',
            dataIndex: 'passed',
            width: 80,
            render: (value: boolean) => (
              <Tag color={value ? 'green' : 'red'}>{value ? '通过' : '失败'}</Tag>
            ),
          },
          {
            title: '预期',
            dataIndex: 'expected',
            render: (value: unknown) => (
              <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
            ),
          },
          {
            title: '实际',
            dataIndex: 'actual',
            render: (value: unknown) => (
              <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
            ),
          },
          { title: '说明', dataIndex: 'message' },
        ]}
      />
      <Space align="start" size={12} style={{ width: '100%' }} wrap>
        <div style={{ width: 440 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>请求快照</div>
          <pre
            style={{
              margin: 0,
              padding: 8,
              maxHeight: 260,
              overflow: 'auto',
              background: '#f6f8fa',
              fontSize: 12,
            }}
          >
            {prettyJson(result.request)}
          </pre>
        </div>
        <div style={{ width: 440 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>响应快照</div>
          <pre
            style={{
              margin: 0,
              padding: 8,
              maxHeight: 260,
              overflow: 'auto',
              background: '#f6f8fa',
              fontSize: 12,
            }}
          >
            {prettyJson(result.response)}
          </pre>
        </div>
      </Space>
      {result.artifacts?.snapshotKey ? (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
          Artifact: {String(result.artifacts.snapshotKey)}
        </div>
      ) : null}
    </div>
  );
}

interface DefectFormValues {
  title?: string;
  description?: string;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId?: string;
  foundVersion?: string;
}

export function RunsTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [reportRunId, setReportRunId] = useState<string | null>(null);
  const [shareInfo, setShareInfo] = useState<{ runId: string; url: string } | null>(null);
  const [defectSource, setDefectSource] = useState<RunResult | null>(null);
  const [defectForm] = Form.useForm<DefectFormValues>();

  const membersQuery = useQuery({
    queryKey: ['project', projectId, 'members'],
    queryFn: () => membersApi.list(projectId),
    enabled: Boolean(defectSource),
  });

  const createDefectMutation = useMutation({
    mutationFn: (values: DefectFormValues) => {
      if (!defectSource) throw new Error('No failed result selected');
      return defectsApi.fromResult(projectId, {
        resultId: defectSource.id,
        severity: values.severity,
        priority: values.priority,
        ...(values.title?.trim() ? { title: values.title.trim() } : {}),
        ...(values.description ? { description: values.description } : {}),
        ...(values.assigneeId ? { assigneeId: values.assigneeId } : {}),
        ...(values.foundVersion ? { foundVersion: values.foundVersion } : {}),
      });
    },
    onSuccess: (defect) => {
      message.success(`已创建缺陷 ${defect.code}`);
      setDefectSource(null);
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'defects'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openDefectModal = (result: RunResult) => {
    setDefectSource(result);
    defectForm.setFieldsValue({
      title: '',
      description: '',
      severity: result.status === 'error' ? 'critical' : 'major',
      priority: 'medium',
      assigneeId: undefined,
      foundVersion: '',
    });
  };

  const runsQuery = useQuery({
    queryKey: ['project', projectId, 'runs', statusFilter],
    queryFn: () =>
      runsApi.list(projectId, {
        pageSize: 50,
        ...(statusFilter ? { status: statusFilter } : {}),
      }),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'queued' || item.status === 'running')
        ? 1500
        : false;
    },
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
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
  };

  const cancelMutation = useMutation({
    mutationFn: (runId: string) => runsApi.cancel(projectId, runId),
    onSuccess: () => {
      message.success('已请求取消运行');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const retryMutation = useMutation({
    mutationFn: (runId: string) => runsApi.retry(projectId, runId),
    onSuccess: (run) => {
      message.success(`已创建重试运行：${run.name}`);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const shareMutation = useMutation({
    mutationFn: (runId: string) => runsApi.share(projectId, runId),
    onSuccess: (data, runId) => {
      const url = `${window.location.origin}/share/runs/${data.shareToken}`;
      setShareInfo({ runId, url });
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const revokeShareMutation = useMutation({
    mutationFn: (runId: string) => runsApi.revokeShare(projectId, runId),
    onSuccess: () => {
      message.success('已撤销分享链接');
      setShareInfo(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runs = runsQuery.data?.items ?? [];
  const report: RunReport | undefined = reportQuery.data;

  const copyShareLink = async () => {
    if (!shareInfo) return;
    if (await copyToClipboard(shareInfo.url)) {
      message.success('链接已复制');
    } else {
      message.warning('复制失败，请手动复制输入框中的链接');
    }
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Select
          allowClear
          placeholder="运行状态"
          style={{ width: 140 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={Object.entries(RUN_STATUS_META).map(([value, meta]) => ({
            value,
            label: meta.label,
          }))}
        />
        <Button onClick={() => refresh()}>刷新</Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          运行由套件或临时用例触发，进行中会自动刷新进度
        </span>
      </Space>

      <Table<TestRun>
        rowKey="id"
        loading={runsQuery.isLoading}
        dataSource={runs}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1300 }}
        columns={[
          {
            title: '运行名称',
            dataIndex: 'name',
            width: 240,
            ellipsis: true,
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 150,
            render: (value: string) => {
              const meta = RUN_STATUS_META[value] ?? { label: value, color: 'default' };
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: '进度',
            width: 200,
            render: (_, record) => {
              const stats = record.stats ?? {};
              const percent = stats.progress ?? 0;
              return (
                <div>
                  <Progress
                    percent={percent}
                    size="small"
                    status={
                      record.status === 'failed'
                        ? 'exception'
                        : record.status === 'succeeded'
                          ? 'success'
                          : 'active'
                    }
                  />
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {stats.completed ?? 0}/{stats.total ?? record.caseIds.length}
                  </span>
                </div>
              );
            },
          },
          {
            title: '通过率',
            width: 100,
            render: (_, record) => {
              const stats = record.stats ?? {};
              if (record.status === 'queued' || record.status === 'running') return '-';
              return `${Math.round((stats.passRate ?? 0) * 100)}%`;
            },
          },
          {
            title: '用例结果',
            width: 170,
            render: (_, record) => {
              const stats = record.stats ?? {};
              return (
                <Space size={4} wrap>
                  <Tag color="green">通过 {stats.passed ?? 0}</Tag>
                  <Tag color="red">失败 {stats.failed ?? 0}</Tag>
                  <Tag color="orange">错误 {stats.errors ?? 0}</Tag>
                </Space>
              );
            },
          },
          {
            title: '套件',
            dataIndex: 'suiteName',
            width: 150,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: '环境',
            dataIndex: 'environmentName',
            width: 120,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: '耗时',
            width: 90,
            render: (_, record) => `${record.stats?.durationMs ?? 0}ms`,
          },
          {
            title: '创建时间',
            dataIndex: 'createdAt',
            width: 180,
            render: (value: string) => formatTime(value),
          },
          {
            title: '操作',
            width: 230,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button type="link" size="small" onClick={() => setReportRunId(record.id)}>
                  查看报告
                </Button>
                {canEdit && (record.status === 'queued' || record.status === 'running') && (
                  <Button
                    type="link"
                    size="small"
                    danger
                    onClick={() => cancelMutation.mutate(record.id)}
                  >
                    取消
                  </Button>
                )}
                {canEdit && ['succeeded', 'failed', 'cancelled'].includes(record.status) && (
                  <Button type="link" size="small" onClick={() => retryMutation.mutate(record.id)}>
                    重试
                  </Button>
                )}
                {canEdit && ['succeeded', 'failed'].includes(record.status) && (
                  <Button type="link" size="small" onClick={() => shareMutation.mutate(record.id)}>
                    分享
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={`运行报告 — ${report?.run.name ?? ''}`}
        open={Boolean(reportRunId)}
        onCancel={() => setReportRunId(null)}
        footer={<Button onClick={() => setReportRunId(null)}>关闭</Button>}
        width={1080}
        destroyOnHidden
      >
        {reportQuery.isLoading || !report ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : (
          <div>
            <Descriptions size="small" column={3} bordered style={{ marginBottom: 12 }}>
              <Descriptions.Item label="状态">
                <Tag color={(RUN_STATUS_META[report.summary.status] ?? { color: 'default' }).color}>
                  {
                    (RUN_STATUS_META[report.summary.status] ?? { label: report.summary.status })
                      .label
                  }
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="通过率">
                {Math.round((report.summary.passRate ?? 0) * 100)}%
              </Descriptions.Item>
              <Descriptions.Item label="通过 / 失败 / 错误">
                <Tag color="green">{report.summary.passed}</Tag>
                <Tag color="red">{report.summary.failed}</Tag>
                <Tag color="orange">{report.summary.errors}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="总耗时">{report.summary.durationMs}ms</Descriptions.Item>
              <Descriptions.Item label="用例 / 迭代">
                {report.summary.cases} 条 / {report.summary.iterations} 轮
              </Descriptions.Item>
              <Descriptions.Item label="接口覆盖率">
                {report.summary.endpointCoverage.covered}/{report.summary.endpointCoverage.total}（
                {Math.round((report.summary.endpointCoverage.ratio ?? 0) * 100)}%）
              </Descriptions.Item>
              <Descriptions.Item label="套件">{report.run.suiteName ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="环境">
                {report.run.environmentName ?? '-'}
                {report.run.environmentBaseUrl ? ` (${report.run.environmentBaseUrl})` : ''}
              </Descriptions.Item>
              <Descriptions.Item label="数据集">{report.run.dataSetName ?? '-'}</Descriptions.Item>
              <Descriptions.Item label="开始时间">
                {formatTime(report.run.startedAt)}
              </Descriptions.Item>
              <Descriptions.Item label="结束时间">
                {formatTime(report.run.finishedAt)}
              </Descriptions.Item>
              <Descriptions.Item label="触发方式">{report.run.trigger}</Descriptions.Item>
            </Descriptions>

            {report.summary.failureReasons.length > 0 && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 12 }}
                message="失败原因汇总"
                description={
                  <Space wrap>
                    {report.summary.failureReasons.map((item) => (
                      <Tag key={item.reason} color="red">
                        {item.reason} × {item.count}
                      </Tag>
                    ))}
                  </Space>
                }
              />
            )}

            {report.defects && report.defects.total > 0 && (
              <Card
                size="small"
                title={`关联缺陷（共 ${report.defects.total} · 未关闭 ${report.defects.open} · 已关闭 ${report.defects.closed}）`}
                style={{ marginBottom: 12 }}
              >
                <Table<DefectReportItem>
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={report.defects.items}
                  columns={[
                    { title: '编号', dataIndex: 'code', width: 90 },
                    { title: '标题', dataIndex: 'title', ellipsis: true },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 100,
                      render: (value: keyof typeof DEFECT_STATUS_META) => {
                        const meta = DEFECT_STATUS_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{meta.label}</Tag>;
                      },
                    },
                    {
                      title: '严重级别',
                      dataIndex: 'severity',
                      width: 100,
                      render: (value: keyof typeof DEFECT_SEVERITY_META) => {
                        const meta = DEFECT_SEVERITY_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{meta.label}</Tag>;
                      },
                    },
                  ]}
                />
              </Card>
            )}

            <Table<RunResult>
              rowKey="id"
              size="small"
              pagination={{ pageSize: 20 }}
              dataSource={report.results}
              expandable={{
                expandedRowRender: (record) => (
                  <ResultDetail
                    result={record}
                    canEdit={canEdit}
                    onCreateDefect={openDefectModal}
                  />
                ),
              }}
              columns={[
                {
                  title: '结果',
                  dataIndex: 'status',
                  width: 80,
                  render: (value: string) => (
                    <Tag color={RESULT_STATUS_COLORS[value] ?? 'default'}>{value}</Tag>
                  ),
                },
                {
                  title: '用例',
                  render: (_, record) => (
                    <div>
                      <div>
                        <Tag color="blue">{record.method}</Tag>
                        {record.path}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                        {record.caseName} · {record.scenario} · v{record.caseVersion}
                      </div>
                    </div>
                  ),
                },
                {
                  title: '迭代',
                  dataIndex: 'iteration',
                  width: 60,
                  render: (value: number) => `#${(value ?? 0) + 1}`,
                },
                {
                  title: '耗时',
                  dataIndex: 'durationMs',
                  width: 80,
                  render: (value: number) => `${value}ms`,
                },
                {
                  title: '失败原因',
                  width: 260,
                  render: (_, record) => {
                    if (record.error)
                      return <span style={{ color: '#cf1322' }}>{record.error}</span>;
                    if (record.failedAssertions.length === 0) return '-';
                    return (
                      <Space direction="vertical" size={2}>
                        {record.failedAssertions.map((item) => (
                          <span
                            key={`${item.type}-${String(item.message ?? '')}-${String(item.expected ?? '')}`}
                            style={{ color: '#cf1322', fontSize: 12 }}
                          >
                            {item.message ?? `${item.type} 断言失败`}
                            {item.expected !== undefined || item.actual !== undefined
                              ? `（预期 ${formatValue(item.expected)} / 实际 ${formatValue(item.actual)}）`
                              : ''}
                          </span>
                        ))}
                      </Space>
                    );
                  },
                },
              ]}
            />
          </div>
        )}
      </Modal>

      <Modal
        title="分享报告（只读链接）"
        open={Boolean(shareInfo)}
        onCancel={() => setShareInfo(null)}
        footer={null}
        destroyOnHidden
      >
        <div style={{ marginBottom: 12 }}>任何拥有链接的人都可以只读查看本次运行报告：</div>
        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <Input readOnly value={shareInfo?.url ?? ''} />
          <Button type="primary" onClick={() => void copyShareLink()}>
            复制
          </Button>
          <Button
            onClick={() => {
              if (shareInfo) window.open(shareInfo.url, '_blank', 'noopener');
            }}
          >
            打开
          </Button>
        </Space.Compact>
        <Button
          danger
          loading={revokeShareMutation.isPending}
          onClick={() => shareInfo && revokeShareMutation.mutate(shareInfo.runId)}
        >
          撤销分享
        </Button>
      </Modal>

      <Modal
        title="创建缺陷"
        open={Boolean(defectSource)}
        onCancel={() => setDefectSource(null)}
        onOk={() => defectForm.submit()}
        confirmLoading={createDefectMutation.isPending}
        width={720}
        destroyOnHidden
      >
        {defectSource && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={`来源：${defectSource.method} ${defectSource.path} · ${defectSource.caseName}（用例版本 v${defectSource.caseVersion}）`}
            description={
              defectSource.error
                ? defectSource.error
                : (defectSource.failedAssertions ?? [])
                    .map((item) => item.message ?? `${item.type} 断言失败`)
                    .join('; ') || '执行失败'
            }
          />
        )}
        <Form
          form={defectForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => createDefectMutation.mutate(values)}
        >
          <Form.Item label="缺陷标题（留空自动生成）" name="title">
            <Input maxLength={300} placeholder="留空将根据失败断言自动生成标题" />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={3} maxLength={10000} />
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item label="严重级别" name="severity" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
                  value,
                  label: meta.label,
                }))}
              />
            </Form.Item>
            <Form.Item label="优先级" name="priority" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
                  value,
                  label: meta.label,
                }))}
              />
            </Form.Item>
            <Form.Item label="指派给" name="assigneeId">
              <Select
                allowClear
                style={{ width: 230 }}
                placeholder="可选"
                loading={membersQuery.isLoading}
                options={(membersQuery.data?.items ?? []).map((member) => ({
                  value: member.userId,
                  label: `${member.name} (${member.email})`,
                }))}
              />
            </Form.Item>
            <Form.Item label="发现版本" name="foundVersion">
              <Input style={{ width: 130 }} placeholder="如 1.0.0" />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}

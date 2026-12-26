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
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel, enumOptions, enumTagMeta } from '@/i18n/enums';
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
import { PlanCriteriaHelp } from './PlanCriteriaHelp';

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
  const { t } = useI18n();
  return (
    <div style={{ padding: '4px 0' }}>
      {canEdit && result.status !== 'passed' && (
        <div style={{ marginBottom: 12 }}>
          <Button type="primary" danger size="small" onClick={() => onCreateDefect(result)}>
            {t('创建缺陷')}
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
          {
            title: t('断言类型'),
            dataIndex: 'type',
            width: 130,
            render: (value: string) => enumLabel('assertionType', value, t),
          },
          {
            title: t('结果'),
            dataIndex: 'passed',
            width: 80,
            render: (value: boolean) => (
              <Tag color={value ? 'green' : 'red'}>{value ? t('通过') : t('失败')}</Tag>
            ),
          },
          {
            title: t('预期'),
            dataIndex: 'expected',
            render: (value: unknown) => (
              <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
            ),
          },
          {
            title: t('实际'),
            dataIndex: 'actual',
            render: (value: unknown) => (
              <span style={{ wordBreak: 'break-all' }}>{formatValue(value)}</span>
            ),
          },
          { title: t('说明'), dataIndex: 'message' },
        ]}
      />
      <Space align="start" size={12} style={{ width: '100%' }} wrap>
        <div style={{ width: 440 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('请求快照')}</div>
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
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('响应快照')}</div>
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
  const { t } = useI18n();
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
      message.success(t('已创建缺陷 {code}', { code: defect.code }));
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
      message.success(t('已请求取消运行'));
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const retryMutation = useMutation({
    mutationFn: (runId: string) => runsApi.retry(projectId, runId),
    onSuccess: (run) => {
      message.success(t('已创建重试运行：{name}', { name: run.name }));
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
      message.success(t('已撤销分享链接'));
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
      message.success(t('链接已复制'));
    } else {
      message.warning(t('复制失败，请手动复制输入框中的链接'));
    }
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Select
          allowClear
          placeholder={t('运行状态')}
          style={{ width: 140 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={enumOptions('runStatus', t).map((item) => ({
            value: item.value,
            label: item.label,
          }))}
        />
        <Button onClick={() => refresh()}>{t('刷新')}</Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('运行由套件或临时用例触发，进行中会自动刷新进度')}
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
            title: t('运行名称'),
            dataIndex: 'name',
            width: 240,
            ellipsis: true,
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 150,
            render: (value: string) => {
              const meta = enumTagMeta('runStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('进度'),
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
            title: t('通过率'),
            width: 100,
            render: (_, record) => {
              const stats = record.stats ?? {};
              if (record.status === 'queued' || record.status === 'running') return '-';
              return `${Math.round((stats.passRate ?? 0) * 100)}%`;
            },
          },
          {
            title: t('用例结果'),
            width: 170,
            render: (_, record) => {
              const stats = record.stats ?? {};
              return (
                <Space size={4} wrap>
                  <Tag color="green">{t('通过 {count}', { count: stats.passed ?? 0 })}</Tag>
                  <Tag color="red">{t('失败 {count}', { count: stats.failed ?? 0 })}</Tag>
                  <Tag color="orange">{t('错误 {count}', { count: stats.errors ?? 0 })}</Tag>
                </Space>
              );
            },
          },
          {
            title: t('套件'),
            dataIndex: 'suiteName',
            width: 150,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: t('所属计划'),
            dataIndex: 'planName',
            width: 150,
            render: (value: string | null, record) =>
              value ??
              (typeof record.planSnapshot?.name === 'string' ? record.planSnapshot.name : '-'),
          },
          {
            title: t('环境'),
            dataIndex: 'environmentName',
            width: 120,
            render: (value: string | null) => value ?? '-',
          },
          {
            title: t('耗时'),
            width: 90,
            render: (_, record) => `${record.stats?.durationMs ?? 0}ms`,
          },
          {
            title: t('创建时间'),
            dataIndex: 'createdAt',
            width: 180,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作'),
            width: 230,
            fixed: 'right',
            render: (_, record) => (
              <Space size={0} wrap>
                <Button type="link" size="small" onClick={() => setReportRunId(record.id)}>
                  {t('查看报告')}
                </Button>
                {canEdit && (record.status === 'queued' || record.status === 'running') && (
                  <Button
                    type="link"
                    size="small"
                    danger
                    onClick={() => cancelMutation.mutate(record.id)}
                  >
                    {t('取消')}
                  </Button>
                )}
                {canEdit && ['succeeded', 'failed', 'cancelled'].includes(record.status) && (
                  <Button type="link" size="small" onClick={() => retryMutation.mutate(record.id)}>
                    {t('重试')}
                  </Button>
                )}
                {canEdit && ['succeeded', 'failed'].includes(record.status) && (
                  <Button type="link" size="small" onClick={() => shareMutation.mutate(record.id)}>
                    {t('分享')}
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Drawer
        title={t('运行报告 — {name}', { name: report?.run.name ?? '' })}
        open={Boolean(reportRunId)}
        onClose={() => setReportRunId(null)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button onClick={() => setReportRunId(null)}>{t('关闭')}</Button>
          </div>
        }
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
              <Descriptions.Item label={t('状态')}>
                {(() => {
                  const meta = enumTagMeta('runStatus', report.summary.status, t);
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                })()}
              </Descriptions.Item>
              <Descriptions.Item label={t('通过率')}>
                {Math.round((report.summary.passRate ?? 0) * 100)}%
              </Descriptions.Item>
              <Descriptions.Item label={t('通过 / 失败 / 错误')}>
                <Tag color="green">{report.summary.passed}</Tag>
                <Tag color="red">{report.summary.failed}</Tag>
                <Tag color="orange">{report.summary.errors}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('总耗时')}>
                {report.summary.durationMs}ms
              </Descriptions.Item>
              <Descriptions.Item label={t('用例 / 迭代')}>
                {t('{cases} 条 / {iterations} 轮', {
                  cases: report.summary.cases,
                  iterations: report.summary.iterations,
                })}
              </Descriptions.Item>
              <Descriptions.Item label={t('接口覆盖率')}>
                {t('{covered}/{total}（{percent}%）', {
                  covered: report.summary.endpointCoverage.covered,
                  total: report.summary.endpointCoverage.total,
                  percent: Math.round((report.summary.endpointCoverage.ratio ?? 0) * 100),
                })}
              </Descriptions.Item>
              <Descriptions.Item label={t('套件')}>{report.run.suiteName ?? '-'}</Descriptions.Item>
              <Descriptions.Item label={t('所属计划')}>
                {report.run.planName ?? '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('环境')}>
                {report.run.environmentName ?? '-'}
                {report.run.environmentBaseUrl ? ` (${report.run.environmentBaseUrl})` : ''}
              </Descriptions.Item>
              <Descriptions.Item label={t('数据集')}>
                {report.run.dataSetName ?? '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('开始时间')}>
                {formatDateTime(report.run.startedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('结束时间')}>
                {formatDateTime(report.run.finishedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('触发方式')}>
                {enumLabel('runTrigger', report.run.trigger, t)}
              </Descriptions.Item>
            </Descriptions>

            {report.summary.planEvaluation && (
              <Alert
                type={report.summary.planEvaluation.passed ? 'success' : 'error'}
                showIcon
                style={{ marginBottom: 12 }}
                message={
                  report.summary.planEvaluation.passed
                    ? t('计划达标：已满足测试计划的全部通过标准')
                    : t('计划未达标')
                }
                description={
                  <div>
                    {report.summary.planEvaluation.passed ? (
                      <Space wrap size={4} style={{ marginBottom: 6 }}>
                        <Tag color="green">
                          {t('通过率 {value}%', {
                            value: Math.round(report.summary.planEvaluation.metrics.passRate * 100),
                          })}
                        </Tag>
                        <Tag color="green">
                          {t('覆盖率 {value}%', {
                            value: Math.round(
                              report.summary.planEvaluation.metrics.coverageRatio * 100,
                            ),
                          })}
                        </Tag>
                        <Tag color="green">
                          {t('高风险失败 {count}', {
                            count: report.summary.planEvaluation.metrics.highRiskFailures,
                          })}
                        </Tag>
                      </Space>
                    ) : (
                      <ul style={{ margin: '0 0 6px', paddingLeft: 18 }}>
                        {report.summary.planEvaluation.reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    )}
                    <PlanCriteriaHelp />
                  </div>
                }
              />
            )}

            {report.summary.failureReasons.length > 0 && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('失败原因汇总')}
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
                title={t('关联缺陷（共 {total} · 未关闭 {open} · 已关闭 {closed}）', {
                  total: report.defects.total,
                  open: report.defects.open,
                  closed: report.defects.closed,
                })}
                style={{ marginBottom: 12 }}
              >
                <Table<DefectReportItem>
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={report.defects.items}
                  columns={[
                    { title: t('编号'), dataIndex: 'code', width: 90 },
                    { title: t('标题'), dataIndex: 'title', ellipsis: true },
                    {
                      title: t('状态'),
                      dataIndex: 'status',
                      width: 100,
                      render: (value: keyof typeof DEFECT_STATUS_META) => {
                        const meta = DEFECT_STATUS_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
                      },
                    },
                    {
                      title: t('严重级别'),
                      dataIndex: 'severity',
                      width: 100,
                      render: (value: keyof typeof DEFECT_SEVERITY_META) => {
                        const meta = DEFECT_SEVERITY_META[value] ?? {
                          label: value,
                          color: 'default',
                        };
                        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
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
                  title: t('迭代'),
                  dataIndex: 'iteration',
                  width: 60,
                  render: (value: number) => `#${(value ?? 0) + 1}`,
                },
                {
                  title: t('耗时'),
                  dataIndex: 'durationMs',
                  width: 80,
                  render: (value: number) => `${value}ms`,
                },
                {
                  title: t('失败原因'),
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
                            {item.message ??
                              t('{type} 断言失败', {
                                type: enumLabel('assertionType', item.type, t),
                              })}
                            {item.expected !== undefined || item.actual !== undefined
                              ? t('（预期 {expected} / 实际 {actual}）', {
                                  expected: formatValue(item.expected),
                                  actual: formatValue(item.actual),
                                })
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
      </Drawer>

      <Modal
        title={t('分享报告（只读链接）')}
        open={Boolean(shareInfo)}
        onCancel={() => setShareInfo(null)}
        footer={null}
        destroyOnHidden
      >
        <div style={{ marginBottom: 12 }}>{t('任何拥有链接的人都可以只读查看本次运行报告：')}</div>
        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <Input readOnly value={shareInfo?.url ?? ''} />
          <Button type="primary" onClick={() => void copyShareLink()}>
            {t('复制')}
          </Button>
          <Button
            onClick={() => {
              if (shareInfo) window.open(shareInfo.url, '_blank', 'noopener');
            }}
          >
            {t('打开')}
          </Button>
        </Space.Compact>
        <Button
          danger
          loading={revokeShareMutation.isPending}
          onClick={() => shareInfo && revokeShareMutation.mutate(shareInfo.runId)}
        >
          {t('撤销分享')}
        </Button>
      </Modal>

      <Modal
        title={t('创建缺陷')}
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
            message={t('来源：{method} {path} · {caseName}（用例版本 v{version}）', {
              method: defectSource.method,
              path: defectSource.path,
              caseName: defectSource.caseName,
              version: defectSource.caseVersion,
            })}
            description={
              defectSource.error
                ? defectSource.error
                : (defectSource.failedAssertions ?? [])
                    .map(
                      (item) =>
                        item.message ??
                        t('{type} 断言失败', {
                          type: enumLabel('assertionType', item.type, t),
                        }),
                    )
                    .join('; ') || t('执行失败')
            }
          />
        )}
        <Form
          form={defectForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => createDefectMutation.mutate(values)}
        >
          <Form.Item label={t('缺陷标题（留空自动生成）')} name="title">
            <Input maxLength={300} placeholder={t('留空将根据失败断言自动生成标题')} />
          </Form.Item>
          <Form.Item label={t('描述')} name="description">
            <Input.TextArea rows={3} maxLength={10000} />
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item label={t('严重级别')} name="severity" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={Object.entries(DEFECT_SEVERITY_META).map(([value, meta]) => ({
                  value,
                  label: t(meta.label),
                }))}
              />
            </Form.Item>
            <Form.Item label={t('优先级')} name="priority" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={Object.entries(DEFECT_PRIORITY_META).map(([value, meta]) => ({
                  value,
                  label: t(meta.label),
                }))}
              />
            </Form.Item>
            <Form.Item label={t('指派给')} name="assigneeId">
              <Select
                allowClear
                style={{ width: 230 }}
                placeholder={t('可选')}
                loading={membersQuery.isLoading}
                options={(membersQuery.data?.items ?? []).map((member) => ({
                  value: member.userId,
                  label: `${member.name} (${member.email})`,
                }))}
              />
            </Form.Item>
            <Form.Item label={t('发现版本')} name="foundVersion">
              <Input style={{ width: 130 }} placeholder={t('如 1.0.0')} />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}

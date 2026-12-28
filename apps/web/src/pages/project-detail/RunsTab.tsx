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
  type DataTraceRequirementView,
  type DefectPriority,
  type DefectReportItem,
  type DefectSeverity,
  defectsApi,
  isolationApi,
  membersApi,
  type RunExternalDependencies,
  type RunReport,
  type RunResult,
  runsApi,
  type TestRun,
} from '@/services/api';
import { copyToClipboard } from '@/utils/clipboard';
import { FixtureEvidenceList } from './FixtureEvidence';
import { PlanCriteriaHelp } from './PlanCriteriaHelp';
import { PreflightResultView, usePreflightQuery } from './RunPreflight';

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
  const traceRequirements = result.dataTrace?.requirements ?? [];
  const unresolved = result.dataTrace?.unresolved ?? [];
  return (
    <div style={{ padding: '4px 0' }}>
      {canEdit && result.status !== 'passed' && result.status !== 'blocked' && (
        <div style={{ marginBottom: 12 }}>
          <Button type="primary" danger size="small" onClick={() => onCreateDefect(result)}>
            {t('创建缺陷')}
          </Button>
        </div>
      )}
      {result.blockedReason && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('执行阻塞（{code}）：{message}', {
            code: enumLabel('blockedReason', result.blockedReason.code, t),
            message: result.blockedReason.message,
          })}
          description={
            <Space wrap size={6}>
              {result.blockedReason.variable && (
                <Tag color="geekblue">
                  {t('变量：{name}', { name: result.blockedReason.variable })}
                </Tag>
              )}
              {result.blockedReason.provider?.type && (
                <Tag>
                  {t('来源：{type}', {
                    type: enumLabel('bindingType', result.blockedReason.provider.type, t),
                  })}
                </Tag>
              )}
              {result.blockedReason.suggestion && <span>{result.blockedReason.suggestion}</span>}
              <span style={{ color: 'var(--tm-text-tertiary)' }}>
                {t('阻塞用例不计入通过率，且不能创建缺陷；请修复数据绑定后重跑阻塞用例。')}
              </span>
            </Space>
          }
        />
      )}
      {result.error && (
        <Alert type="error" message={result.error} style={{ marginBottom: 12 }} showIcon />
      )}
      {(traceRequirements.length > 0 || unresolved.length > 0) && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('数据解析追踪')}</div>
          {unresolved.length > 0 && (
            <Space wrap size={4} style={{ marginBottom: 6 }}>
              <span style={{ fontSize: 12 }}>{t('未解析变量：')}</span>
              {unresolved.map((name) => (
                <Tag key={name} color="red">
                  {name}
                </Tag>
              ))}
            </Space>
          )}
          <Table<DataTraceRequirementView>
            rowKey={(record, index) => `${record.variable}-${index ?? 0}`}
            size="small"
            pagination={false}
            dataSource={traceRequirements}
            scroll={{ x: 720 }}
            columns={[
              {
                title: t('变量'),
                dataIndex: 'variable',
                width: 130,
                render: (value: string, record) => (
                  <Space size={4}>
                    <Tag color="geekblue">{value}</Tag>
                    {record.required === false && <Tag>{t('可选')}</Tag>}
                  </Space>
                ),
              },
              {
                title: t('来源'),
                width: 160,
                render: (_, record) =>
                  record.source ? (
                    <Tag>
                      {record.source}
                      {record.key ? `: ${record.key}` : ''}
                    </Tag>
                  ) : (
                    '-'
                  ),
              },
              {
                title: t('状态'),
                dataIndex: 'status',
                width: 90,
                render: (value: string) => (
                  <Tag
                    color={value === 'resolved' ? 'green' : value === 'error' ? 'red' : 'orange'}
                  >
                    {value === 'resolved'
                      ? t('已解析')
                      : value === 'error'
                        ? t('解析失败')
                        : t('缺失')}
                  </Tag>
                ),
              },
              {
                title: t('摘要值'),
                dataIndex: 'maskedValue',
                width: 180,
                render: (value: string | undefined) => value ?? '-',
              },
              {
                title: t('耗时'),
                dataIndex: 'durationMs',
                width: 80,
                render: (value: number | undefined) => (value !== undefined ? `${value}ms` : '-'),
              },
              {
                title: t('说明'),
                render: (_, record) =>
                  [
                    record.code ? enumLabel('blockedReason', record.code, t) : '',
                    record.message ?? '',
                  ]
                    .filter(Boolean)
                    .join('：') || '-',
              },
            ]}
          />
        </div>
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
      <FixtureEvidenceList runs={result.fixtureRuns ?? []} />
    </div>
  );
}

interface RetryTarget {
  id: string;
  name: string;
  caseIds: string[];
  environmentId: string | null;
  dataSetId: string | null;
  fixtureIds?: string[];
  mode: 'retry' | 'retry_blocked';
}

interface DefectFormValues {
  title?: string;
  description?: string;
  severity: DefectSeverity;
  priority: DefectPriority;
  assigneeId?: string;
  foundVersion?: string;
}

function RunExternalDependenciesCard({ projectId, runId }: { projectId: string; runId: string }) {
  const { t } = useI18n();
  const query = useQuery({
    queryKey: ['project', projectId, 'run-external', runId],
    queryFn: () => isolationApi.runExternal(projectId, runId),
  });
  const data: RunExternalDependencies | undefined = query.data;
  if (!data || (data.totalInvocations === 0 && data.egressBlocked.length === 0)) return null;
  return (
    <Card size="small" title={t('外部依赖（依赖替身与出站守卫）')} style={{ marginBottom: 12 }}>
      {data.doubles.length > 0 && (
        <Table
          size="small"
          rowKey={(row) => row.slug || row.doubleId || 'unknown'}
          pagination={false}
          dataSource={data.doubles}
          columns={[
            {
              title: t('依赖替身'),
              dataIndex: 'name',
              render: (value: string, row) => (
                <Space size={4}>
                  <span>{value}</span>
                  <Tag>{row.slug}</Tag>
                  {row.template && <Tag color="blue">{row.template}</Tag>}
                </Space>
              ),
            },
            { title: t('调用次数'), dataIndex: 'calls', width: 90 },
            {
              title: t('场景分布'),
              render: (_value: unknown, row) =>
                Object.entries(row.scenarios).length > 0 ? (
                  <Space wrap size={4}>
                    {Object.entries(row.scenarios).map(([key, count]) => (
                      <Tag key={key}>
                        {key} × {count}
                      </Tag>
                    ))}
                  </Space>
                ) : (
                  '-'
                ),
            },
            { title: t('故障注入次数'), dataIndex: 'faults', width: 110 },
          ]}
        />
      )}
      {data.egressBlocked.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 8 }}
          message={t('存在被出站守卫阻断的未声明外部调用，请补充对应依赖替身')}
          description={data.egressBlocked.map((item) => (
            <div key={`${item.host}|${item.method}|${item.path}`}>
              {item.method} {item.host}
              {item.path} × {item.count}
            </div>
          ))}
        />
      )}
    </Card>
  );
}

export function RunsTab({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [reportRunId, setReportRunId] = useState<string | null>(null);
  const [shareInfo, setShareInfo] = useState<{ runId: string; url: string } | null>(null);
  const [defectSource, setDefectSource] = useState<RunResult | null>(null);
  const [retryTarget, setRetryTarget] = useState<RetryTarget | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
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
    if (result.status === 'blocked') {
      message.warning(t('阻塞用例不能创建缺陷，请先修复数据绑定并重跑'));
      return;
    }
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

  const retryPreflightQuery = usePreflightQuery(
    projectId,
    {
      ...(retryTarget ? { caseIds: retryTarget.caseIds } : {}),
      ...(retryTarget?.environmentId ? { environmentId: retryTarget.environmentId } : {}),
      ...(retryTarget?.dataSetId ? { dataSetId: retryTarget.dataSetId } : {}),
      ...(retryTarget?.fixtureIds ? { fixtureIds: retryTarget.fixtureIds } : {}),
    },
    Boolean(retryTarget && retryTarget.caseIds.length > 0),
  );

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
    mutationFn: (target: RetryTarget) =>
      target.mode === 'retry_blocked'
        ? runsApi.retryBlocked(projectId, target.id)
        : runsApi.retry(projectId, target.id),
    onSuccess: (run) => {
      message.success(t('已创建重试运行：{name}', { name: run.name }));
      setRetryTarget(null);
      setRetryError(null);
      refresh();
    },
    onError: (error: Error) => {
      setRetryError(error.message);
      message.error(error.message);
    },
  });

  const openRetry = (
    run: {
      id: string;
      name: string;
      caseIds: string[];
      environmentId: string | null;
      dataSetId: string | null;
      fixtureIds?: string[];
    },
    mode: RetryTarget['mode'],
    caseIds?: string[],
  ) => {
    setRetryError(null);
    setRetryTarget({
      id: run.id,
      name: run.name,
      caseIds: caseIds && caseIds.length > 0 ? caseIds : run.caseIds,
      environmentId: run.environmentId,
      dataSetId: run.dataSetId,
      fixtureIds: run.fixtureIds,
      mode,
    });
  };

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
                  <Tag color="gold">{t('阻塞 {count}', { count: stats.blocked ?? 0 })}</Tag>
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
                {canEdit &&
                  ['succeeded', 'failed', 'cancelled', 'blocked'].includes(record.status) && (
                    <Button type="link" size="small" onClick={() => openRetry(record, 'retry')}>
                      {t('重试')}
                    </Button>
                  )}
                {canEdit && (record.stats?.blocked ?? 0) > 0 && (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => openRetry(record, 'retry_blocked')}
                  >
                    {t('重跑阻塞')}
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
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            {canEdit &&
              report &&
              ((report.summary.blocked ?? 0) > 0 ||
                report.results.some((item) => item.status === 'blocked')) && (
                <Button
                  type="primary"
                  onClick={() => {
                    const blockedCaseIds = [
                      ...new Set(
                        report.results
                          .filter((item) => item.status === 'blocked')
                          .map((item) => item.caseId)
                          .filter((id): id is string => Boolean(id)),
                      ),
                    ];
                    openRetry(report.run, 'retry_blocked', blockedCaseIds);
                  }}
                >
                  {t('重跑阻塞用例')}
                </Button>
              )}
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
              <Descriptions.Item label={t('通过 / 失败 / 错误 / 阻塞')}>
                <Tag color="green">{report.summary.passed}</Tag>
                <Tag color="red">{report.summary.failed}</Tag>
                <Tag color="orange">{report.summary.errors}</Tag>
                <Tag color="gold">
                  {report.summary.blocked ??
                    report.results.filter((item) => item.status === 'blocked').length}
                </Tag>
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

            <RunExternalDependenciesCard projectId={projectId} runId={report.run.id} />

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
                      <>
                        <Space wrap size={4} style={{ marginBottom: 6 }}>
                          {(report.summary.planEvaluation.metrics.blocked ?? 0) > 0 && (
                            <Tag color="gold">
                              {t('阻塞 {count}', {
                                count: report.summary.planEvaluation.metrics.blocked ?? 0,
                              })}
                            </Tag>
                          )}
                        </Space>
                        <ul style={{ margin: '0 0 6px', paddingLeft: 18 }}>
                          {report.summary.planEvaluation.reasons.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                        {(report.summary.planEvaluation.metrics.blockedCases ?? []).length > 0 && (
                          <ul
                            style={{
                              margin: '0 0 6px',
                              paddingLeft: 18,
                              color: 'var(--tm-text-secondary)',
                            }}
                          >
                            {(report.summary.planEvaluation.metrics.blockedCases ?? []).map(
                              (item) => (
                                <li key={`${item.caseId}-${item.reason}`}>
                                  {item.name}：{item.reason}
                                </li>
                              ),
                            )}
                          </ul>
                        )}
                      </>
                    )}
                    <PlanCriteriaHelp />
                  </div>
                }
              />
            )}

            {((report.summary.blockedReasons ?? []).length > 0 ||
              (report.summary.blockedCases ?? []).length > 0) && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('阻塞原因汇总')}
                description={
                  <Space direction="vertical" size={4}>
                    <Space wrap size={4}>
                      {(report.summary.blockedReasons ?? []).map((item) => (
                        <Tag key={item.code} color="gold">
                          {enumLabel('blockedReason', item.code, t)} × {item.count}
                        </Tag>
                      ))}
                    </Space>
                    {(report.summary.blockedCases ?? []).length > 0 && (
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        {(report.summary.blockedCases ?? []).map((item) => (
                          <li key={`${item.caseId}-${item.reason}`}>
                            {item.name}：{item.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Space>
                }
              />
            )}

            {(report.summary.fixtureWarnings ?? []).length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message={t('数据夹具清理告警')}
                description={
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {(report.summary.fixtureWarnings ?? []).map((item, index) => (
                      <li key={`${item.fixtureId ?? index}-${item.phase ?? ''}`}>
                        {item.fixtureName ?? item.fixtureId ?? '-'}（
                        {t(item.phase === 'teardown' ? '清理阶段' : '造数阶段')}）：
                        {item.error ?? '-'}
                      </li>
                    ))}
                  </ul>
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

            {(() => {
              const runLevelRuns = (report.fixtureRuns ?? []).filter((item) => !item.resultId);
              if (runLevelRuns.length === 0) return null;
              return (
                <Card size="small" title={t('运行级夹具执行记录')} style={{ marginBottom: 12 }}>
                  <FixtureEvidenceList runs={runLevelRuns} />
                </Card>
              );
            })()}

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
                    if (record.status === 'blocked') {
                      const reason = record.blockedReason;
                      return (
                        <span style={{ color: '#d46b08', fontSize: 12 }}>
                          {reason
                            ? `${enumLabel('blockedReason', reason.code, t)}：${reason.message}`
                            : (record.error ?? t('测试数据未就绪'))}
                          {reason?.variable ? `（${reason.variable}）` : ''}
                        </span>
                      );
                    }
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
        title={
          retryTarget?.mode === 'retry_blocked'
            ? t('重跑阻塞用例 — {name}', { name: retryTarget?.name ?? '' })
            : t('重试运行 — {name}', { name: retryTarget?.name ?? '' })
        }
        open={Boolean(retryTarget)}
        onCancel={() => {
          setRetryTarget(null);
          setRetryError(null);
        }}
        onOk={() => retryTarget && retryMutation.mutate(retryTarget)}
        okText={retryTarget?.mode === 'retry_blocked' ? t('重跑阻塞用例') : t('重试')}
        confirmLoading={retryMutation.isPending}
        width={760}
        destroyOnHidden
      >
        {retryTarget && (
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            {retryError && (
              <Alert type="error" showIcon message={t('创建运行失败')} description={retryError} />
            )}
            <Alert
              type="info"
              showIcon
              message={
                retryTarget.mode === 'retry_blocked'
                  ? t('将仅重跑原运行中状态为阻塞的用例，并沿用原环境、数据集、夹具与计划快照')
                  : t('将使用原运行的环境、数据集、夹具与用例创建新运行（共 {count} 条用例）', {
                      count: retryTarget.caseIds.length,
                    })
              }
              description={t(
                '提交前会先执行数据就绪预检；只读环境与夹具冲突时后端会拒绝执行并在此展示错误信息。',
              )}
            />
            <PreflightResultView
              result={retryPreflightQuery.data}
              loading={retryPreflightQuery.isLoading}
              error={retryPreflightQuery.error as Error | null}
            />
          </Space>
        )}
      </Modal>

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

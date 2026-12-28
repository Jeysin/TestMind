import { useQuery } from '@tanstack/react-query';
import { useParams } from '@umijs/max';
import { Alert, Button, Card, Descriptions, Result, Space, Spin, Table, Tag } from 'antd';
import { BrandMark } from '@/components/BrandLogo';
import { DEFECT_SEVERITY_META, DEFECT_STATUS_META } from '@/constants/defects';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel, enumTagMeta } from '@/i18n/enums';
import { PlanCriteriaHelp } from '@/pages/project-detail/PlanCriteriaHelp';
import type {
  AssertionResultView,
  DefectReportItem,
  DefectSeverity,
  DefectStatus,
  RunReport,
  RunResult,
} from '@/services/api';
import { apiRequest } from '@/services/http';
import styles from './share.module.css';

function formatValue(value: unknown): string {
  if (value === undefined) return '-';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function ShareResultDetail({ result }: { result: RunResult }) {
  const { t } = useI18n();
  return (
    <div>
      {result.blockedReason && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('执行阻塞（{code}）：{message}', {
            code: enumLabel('blockedReason', result.blockedReason.code, t),
            message: result.blockedReason.message,
          })}
        />
      )}
      {result.error && <Alert type="error" message={result.error} style={{ marginBottom: 12 }} />}
      <Table<AssertionResultView>
        rowKey={(record, index) => `${record.type}-${index ?? 0}`}
        size="small"
        pagination={false}
        dataSource={result.assertions ?? []}
        style={{ marginBottom: 12 }}
        columns={[
          {
            title: t('断言'),
            dataIndex: 'type',
            width: 120,
            render: (value: string) => enumLabel('assertionType', value, t),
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
        <div style={{ width: 420 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('请求快照')}</div>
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
            {JSON.stringify(result.request ?? {}, null, 2)}
          </pre>
        </div>
        <div style={{ width: 420 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('响应快照')}</div>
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
            {JSON.stringify(result.response ?? {}, null, 2)}
          </pre>
        </div>
      </Space>
    </div>
  );
}

export default function ShareRunPage() {
  const { t } = useI18n();
  const { token } = useParams<{ token: string }>();
  const reportQuery = useQuery({
    queryKey: ['public-run', token],
    queryFn: () => apiRequest<RunReport>(`/public/runs/${token}`, { skipAuth: true }),
    enabled: Boolean(token),
    retry: false,
  });

  if (reportQuery.isLoading) {
    return (
      <div style={{ padding: 64, textAlign: 'center' }}>
        <Spin />
      </div>
    );
  }

  if (reportQuery.isError || !reportQuery.data) {
    return (
      <Result
        status="404"
        title={t('分享链接无效或已撤销')}
        subTitle={(reportQuery.error as Error)?.message}
      />
    );
  }

  const report = reportQuery.data;
  const statusMeta = enumTagMeta('runStatus', report.summary.status, t);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerMain}>
          <div className={styles.brandRow}>
            <BrandMark size={24} />
            <span>TestMind</span>
            <span className={styles.brandDivider} />
            <span>{t('只读分享报告')}</span>
          </div>
          <h1 className={styles.title}>{t('TestMind 运行报告')}</h1>
          <p className={styles.subtitle}>
            {t('{name} · 生成于 {time}', {
              name: report.run.name,
              time: formatDateTime(report.generatedAt),
            })}
          </p>
        </div>
        <div className={styles.actions}>
          <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
          <span className={styles.passRate}>
            {Math.round((report.summary.passRate ?? 0) * 100)}%<small>{t('通过率')}</small>
          </span>
          <Button onClick={() => window.location.reload()}>{t('刷新')}</Button>
        </div>
      </header>

      <Card>
        <Descriptions size="small" column={3}>
          <Descriptions.Item label={t('状态')}>
            <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('通过率')}>
            {Math.round((report.summary.passRate ?? 0) * 100)}%
          </Descriptions.Item>
          <Descriptions.Item label={t('通过 / 失败 / 错误 / 阻塞')}>
            <Tag color="green">{report.summary.passed}</Tag>
            <Tag color="red">{report.summary.failed}</Tag>
            <Tag color="orange">{report.summary.errors}</Tag>
            <Tag color="gold">{report.summary.blocked ?? 0}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t('总耗时')}>{report.summary.durationMs}ms</Descriptions.Item>
          <Descriptions.Item label={t('用例 / 迭代')}>
            {t('{cases} 条 / {iterations} 轮', {
              cases: report.summary.cases,
              iterations: report.summary.iterations,
            })}
          </Descriptions.Item>
          <Descriptions.Item label={t('接口覆盖率')}>
            {report.summary.endpointCoverage.covered}/{report.summary.endpointCoverage.total}（
            {Math.round((report.summary.endpointCoverage.ratio ?? 0) * 100)}%）
          </Descriptions.Item>
          <Descriptions.Item label={t('套件')}>{report.run.suiteName ?? '-'}</Descriptions.Item>
          <Descriptions.Item label={t('环境')}>
            {report.run.environmentName ?? '-'}
          </Descriptions.Item>
          <Descriptions.Item label={t('开始时间')}>
            {formatDateTime(report.run.startedAt)}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      {report.summary.planEvaluation && (
        <Card>
          <Alert
            type={report.summary.planEvaluation.passed ? 'success' : 'error'}
            showIcon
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
        </Card>
      )}

      {(report.summary.blockedReasons ?? []).length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('阻塞原因汇总')}
          description={
            <Space wrap>
              {(report.summary.blockedReasons ?? []).map((item) => (
                <Tag key={item.code} color="gold">
                  {enumLabel('blockedReason', item.code, t)} × {item.count}
                </Tag>
              ))}
            </Space>
          }
        />
      )}

      {report.summary.failureReasons.length > 0 && (
        <Alert
          type="error"
          showIcon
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
            ]}
          />
        </Card>
      )}

      <Card title={t('执行结果（{count}）', { count: report.results.length })}>
        <Table<RunResult>
          rowKey="id"
          size="small"
          pagination={{ pageSize: 20 }}
          dataSource={report.results}
          expandable={{ expandedRowRender: (record) => <ShareResultDetail result={record} /> }}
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
              title: t('耗时'),
              dataIndex: 'durationMs',
              width: 90,
              render: (value: number) => `${value}ms`,
            },
            {
              title: t('失败原因'),
              width: 280,
              render: (_, record) => {
                if (record.status === 'blocked') {
                  return (
                    <span style={{ color: '#d46b08', fontSize: 12 }}>
                      {record.blockedReason
                        ? `${enumLabel('blockedReason', record.blockedReason.code, t)}：${record.blockedReason.message}`
                        : (record.error ?? t('测试数据未就绪'))}
                    </span>
                  );
                }
                if (record.error)
                  return <span style={{ color: 'var(--tm-danger)' }}>{record.error}</span>;
                if (record.failedAssertions.length === 0) return '-';
                return (
                  <span style={{ color: 'var(--tm-danger)', fontSize: 12 }}>
                    {record.failedAssertions
                      .map(
                        (item) =>
                          item.message ??
                          t('{type} 断言失败', {
                            type: enumLabel('assertionType', item.type, t),
                          }),
                      )
                      .join('; ')}
                  </span>
                );
              },
            },
          ]}
        />
      </Card>
    </div>
  );
}

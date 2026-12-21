import { useQuery } from '@tanstack/react-query';
import { useParams } from '@umijs/max';
import { Alert, Button, Card, Descriptions, Result, Space, Spin, Table, Tag } from 'antd';
import { BrandLockup } from '@/components/BrandLogo';
import { DEFECT_SEVERITY_META, DEFECT_STATUS_META } from '@/constants/defects';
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

const STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const RESULT_COLORS: Record<string, string> = {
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

function ShareResultDetail({ result }: { result: RunResult }) {
  return (
    <div>
      {result.error && <Alert type="error" message={result.error} style={{ marginBottom: 12 }} />}
      <Table<AssertionResultView>
        rowKey={(record, index) => `${record.type}-${index ?? 0}`}
        size="small"
        pagination={false}
        dataSource={result.assertions ?? []}
        style={{ marginBottom: 12 }}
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
        <div style={{ width: 420 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>请求快照</div>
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
          <div style={{ fontWeight: 600, marginBottom: 4 }}>响应快照</div>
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
        title="分享链接无效或已撤销"
        subTitle={(reportQuery.error as Error)?.message}
      />
    );
  }

  const report = reportQuery.data;
  const statusMeta = STATUS_META[report.summary.status] ?? {
    label: report.summary.status,
    color: 'default',
  };

  return (
    <div className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroContent}>
          <BrandLockup subtitle="SHARED RUN REPORT" />
          <div className={styles.heroTop}>
            <div>
              <div className={styles.eyebrow}>SHARED RUN REPORT · 只读分享</div>
              <h1 className={styles.title}>TestMind 运行报告</h1>
              <p className={styles.subtitle}>
                {report.run.name} · 只读分享 · 生成于 {formatTime(report.generatedAt)}
              </p>
            </div>
            <div className={styles.heroStats}>
              <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
              <span className={styles.passRate}>
                {Math.round((report.summary.passRate ?? 0) * 100)}%<small>通过率</small>
              </span>
              <Button onClick={() => window.location.reload()}>刷新</Button>
            </div>
          </div>
        </div>
      </header>

      <Card>
        <Descriptions size="small" column={3}>
          <Descriptions.Item label="状态">
            <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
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
          <Descriptions.Item label="环境">{report.run.environmentName ?? '-'}</Descriptions.Item>
          <Descriptions.Item label="开始时间">{formatTime(report.run.startedAt)}</Descriptions.Item>
        </Descriptions>
      </Card>

      {report.summary.failureReasons.length > 0 && (
        <Alert
          type="error"
          showIcon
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
            ]}
          />
        </Card>
      )}

      <Card title={`执行结果（${report.results.length}）`}>
        <Table<RunResult>
          rowKey="id"
          size="small"
          pagination={{ pageSize: 20 }}
          dataSource={report.results}
          expandable={{ expandedRowRender: (record) => <ShareResultDetail result={record} /> }}
          columns={[
            {
              title: '结果',
              dataIndex: 'status',
              width: 80,
              render: (value: string) => (
                <Tag color={RESULT_COLORS[value] ?? 'default'}>{value}</Tag>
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
              title: '耗时',
              dataIndex: 'durationMs',
              width: 90,
              render: (value: number) => `${value}ms`,
            },
            {
              title: '失败原因',
              width: 280,
              render: (_, record) => {
                if (record.error)
                  return <span style={{ color: 'var(--tm-danger)' }}>{record.error}</span>;
                if (record.failedAssertions.length === 0) return '-';
                return (
                  <span style={{ color: 'var(--tm-danger)', fontSize: 12 }}>
                    {record.failedAssertions
                      .map((item) => item.message ?? `${item.type} 断言失败`)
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

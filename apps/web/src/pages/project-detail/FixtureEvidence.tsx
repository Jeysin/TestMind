import { Alert, Card, Space, Table, Tag } from 'antd';
import { useI18n } from '@/i18n';
import { enumTagMeta } from '@/i18n/enums';
import type { FixtureRunRecord, FixtureStepEvidence } from '@/services/api';

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value);
  }
}

export function FixtureRunEvidence({ run }: { run: FixtureRunRecord }) {
  const { t } = useI18n();
  const fixtureName =
    typeof run.fixtureSnapshot?.name === 'string' && run.fixtureSnapshot.name
      ? run.fixtureSnapshot.name
      : (run.fixtureId ?? '-');
  const statusMeta = enumTagMeta('resultStatus', run.status, t);
  const steps = run.steps ?? [];
  return (
    <Card
      size="small"
      style={{ marginBottom: 8 }}
      title={
        <Space wrap size={6}>
          <span>{fixtureName}</span>
          <Tag>
            {t('阶段：{phase}', { phase: t(run.phase === 'teardown' ? '清理阶段' : '造数阶段') })}
          </Tag>
          {run.scope && <Tag>{t('范围：{scope}', { scope: run.scope })}</Tag>}
          {typeof run.fixtureSnapshot?.version === 'number' && (
            <Tag>v{run.fixtureSnapshot.version}</Tag>
          )}
        </Space>
      }
      extra={
        <Space size={4}>
          {typeof run.durationMs === 'number' && (
            <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
              {run.durationMs}ms
            </span>
          )}
          <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
        </Space>
      }
    >
      {run.error && <Alert type="error" showIcon style={{ marginBottom: 8 }} message={run.error} />}
      <Table<FixtureStepEvidence>
        rowKey={(record, index) => `${record.index}-${index ?? 0}`}
        size="small"
        pagination={false}
        dataSource={steps}
        locale={{ emptyText: t('无执行步骤') }}
        expandable={{
          expandedRowRender: (record) => (
            <Space align="start" size={12} wrap style={{ width: '100%' }}>
              {record.request && (
                <div style={{ minWidth: 260, maxWidth: 420 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('请求快照')}</div>
                  <pre style={PRE_STYLE}>{prettyJson(record.request)}</pre>
                </div>
              )}
              {record.response && (
                <div style={{ minWidth: 260, maxWidth: 420 }}>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('响应快照')}</div>
                  <pre style={PRE_STYLE}>{prettyJson(record.response)}</pre>
                </div>
              )}
            </Space>
          ),
        }}
        columns={[
          {
            title: '#',
            width: 48,
            render: (_, record) => (record.index ?? 0) + 1,
          },
          {
            title: t('步骤'),
            render: (_, record) => (
              <div>
                <div>{record.name ?? `${record.method} ${record.path ?? ''}`}</div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {record.kind === 'db_seed'
                    ? t('数据准备脚本')
                    : `${record.method} ${record.path ?? ''}`}
                </div>
              </div>
            ),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 90,
            render: (value: string) => {
              const meta = enumTagMeta('resultStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('耗时'),
            dataIndex: 'durationMs',
            width: 80,
            render: (value: number) => `${value ?? 0}ms`,
          },
          {
            title: t('提取 / 影响'),
            width: 200,
            render: (_, record) => (
              <Space wrap size={4}>
                {typeof record.affectedRows === 'number' && (
                  <Tag color="blue">{t('影响 {count} 行', { count: record.affectedRows })}</Tag>
                )}
                {Object.entries(record.extractedVariables ?? {}).map(([key, value]) => (
                  <Tag key={key} color="geekblue">
                    {key}={String(value)}
                  </Tag>
                ))}
              </Space>
            ),
          },
          {
            title: t('错误'),
            dataIndex: 'error',
            render: (value: string | undefined) =>
              value ? <span style={{ color: '#cf1322' }}>{value}</span> : '-',
          },
        ]}
      />
    </Card>
  );
}

const PRE_STYLE = {
  margin: 0,
  padding: 8,
  maxHeight: 220,
  overflow: 'auto',
  background: '#f6f8fa',
  fontSize: 12,
} as const;

export function FixtureEvidenceList({ runs }: { runs: FixtureRunRecord[] }) {
  const { t } = useI18n();
  if (!runs || runs.length === 0) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{t('数据夹具执行证据')}</div>
      {runs.map((run) => (
        <FixtureRunEvidence key={run.id} run={run} />
      ))}
    </div>
  );
}

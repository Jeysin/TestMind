import { useQuery } from '@tanstack/react-query';
import { Alert, Space, Spin, Table, Tag } from 'antd';
import { useI18n } from '@/i18n';
import { enumLabel, enumTagMeta } from '@/i18n/enums';
import {
  type PreflightCase,
  type PreflightInput,
  type PreflightRequirement,
  type PreflightResult,
  runsApi,
} from '@/services/api';
import { suggestionText } from './data-helpers';

export function usePreflightQuery(projectId: string, input: PreflightInput, enabled = true) {
  const hasTarget =
    Boolean(input.suiteId) || Boolean(input.planId) || (input.caseIds?.length ?? 0) > 0;
  return useQuery({
    queryKey: ['project', projectId, 'runs', 'preflight', input],
    queryFn: () => runsApi.preflight(projectId, input),
    enabled: enabled && hasTarget,
    retry: false,
  });
}

function isUnsatisfiedRequirement(requirement: PreflightRequirement): boolean {
  return (
    requirement.required &&
    ['unbound', 'source_missing', 'source_error'].includes(requirement.status)
  );
}

export function PreflightResultView({
  result,
  loading,
  error,
}: {
  result?: PreflightResult;
  loading?: boolean;
  error?: Error | null;
}) {
  const { t } = useI18n();

  if (loading) {
    return (
      <div style={{ padding: '8px 0' }}>
        <Spin size="small" />{' '}
        <span style={{ color: 'var(--tm-text-secondary)' }}>{t('正在检查数据就绪状态...')}</span>
      </div>
    );
  }
  if (error) {
    return (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('数据就绪预检失败')}
        description={error.message}
      />
    );
  }
  if (!result) return null;

  const { summary, environmentPolicy, cases, blockers } = result;
  const allReady = summary.ready === summary.total && summary.total > 0;
  const nonReadyCases = cases.filter((item) => item.readiness !== 'ready');

  return (
    <div style={{ marginBottom: 12 }}>
      <Alert
        type={allReady ? 'success' : 'warning'}
        showIcon
        style={{ marginBottom: 8 }}
        message={t(
          '数据就绪检查：共 {total} 条，就绪 {ready}，需绑定 {needsBinding}，阻塞 {blocked}',
          {
            total: summary.total,
            ready: summary.ready,
            needsBinding: summary.needsBinding,
            blocked: summary.blocked,
          },
        )}
        description={
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            <Space wrap size={4}>
              <Tag color="green">{t('就绪 {count}', { count: summary.ready })}</Tag>
              <Tag color="orange">{t('需绑定 {count}', { count: summary.needsBinding })}</Tag>
              <Tag color="red">{t('阻塞 {count}', { count: summary.blocked })}</Tag>
            </Space>
            {environmentPolicy === 'read_only' && (
              <div style={{ color: '#ad6800' }}>
                {t(
                  '当前环境为只读模式（read_only），禁止执行前置造数夹具；绑定夹具或依赖造数的用例会被阻塞。',
                )}
              </div>
            )}
            {!allReady && summary.total > 0 && (
              <div style={{ color: 'var(--tm-text-secondary)' }}>
                {t('未就绪用例仍可执行，但会被标记为阻塞（不视为产品失败）。')}
              </div>
            )}
          </Space>
        }
      />
      {nonReadyCases.length > 0 && (
        <Table<PreflightCase>
          rowKey="caseId"
          size="small"
          pagination={false}
          dataSource={nonReadyCases}
          scroll={{ x: 720 }}
          columns={[
            {
              title: t('用例'),
              width: 200,
              render: (_, record) => (
                <div>
                  <div style={{ fontWeight: 500 }}>{record.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {enumLabel('scenario', record.scenario, t)} · {record.type}
                  </div>
                </div>
              ),
            },
            {
              title: t('就绪状态'),
              dataIndex: 'readiness',
              width: 100,
              render: (value: string) => {
                const meta = enumTagMeta('dataReadiness', value, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            {
              title: t('阻塞项与建议'),
              render: (_, record) => {
                const requirements = record.requirements.filter(isUnsatisfiedRequirement);
                const caseBlockers = blockers.filter((item) => item.caseId === record.caseId);
                if (requirements.length === 0 && caseBlockers.length === 0) {
                  return record.warnings.length > 0 ? record.warnings.join('；') : '-';
                }
                return (
                  <Space direction="vertical" size={4} style={{ width: '100%' }}>
                    {requirements.map((requirement) => (
                      <div key={requirement.variable}>
                        <Space wrap size={4}>
                          <Tag color="red">{requirement.variable}</Tag>
                          {requirement.code && (
                            <Tag>{enumLabel('blockedReason', requirement.code, t)}</Tag>
                          )}
                          <span style={{ fontSize: 12 }}>
                            {requirement.message ?? requirement.description ?? ''}
                          </span>
                        </Space>
                        {requirement.suggestions.length > 0 && (
                          <div style={{ marginTop: 2 }}>
                            <Space wrap size={4}>
                              {requirement.suggestions.map((suggestion) => (
                                <Tag
                                  key={[
                                    suggestion.action,
                                    suggestion.key ?? '',
                                    suggestion.resourceName ?? '',
                                    suggestion.fixtureId ?? '',
                                    suggestion.datasetId ?? '',
                                    suggestion.label,
                                  ].join('|')}
                                  color="blue"
                                >
                                  {suggestionText(suggestion, t)}
                                </Tag>
                              ))}
                            </Space>
                          </div>
                        )}
                      </div>
                    ))}
                    {requirements.length === 0 &&
                      caseBlockers.map((blocker) => (
                        <Space key={`${blocker.variable}-${blocker.code ?? ''}`} wrap size={4}>
                          <Tag color="red">{blocker.variable}</Tag>
                          {blocker.code && <Tag>{enumLabel('blockedReason', blocker.code, t)}</Tag>}
                          <span style={{ fontSize: 12 }}>{blocker.message ?? ''}</span>
                        </Space>
                      ))}
                    {record.warnings.length > 0 && (
                      <div style={{ fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                        {record.warnings.join('；')}
                      </div>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
      )}
    </div>
  );
}

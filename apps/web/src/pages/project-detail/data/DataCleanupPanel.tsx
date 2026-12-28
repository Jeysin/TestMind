import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, message, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  type DataCleanupJobItem,
  dataCleanupJobsApi,
  dataFixturesApi,
  environmentsApi,
} from '@/services/api';

export function DataCleanupPanel({ projectId, role }: { projectId: string; role: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [statusFilter, setStatusFilter] = useState<string | undefined>();

  const jobsQuery = useQuery({
    queryKey: ['project', projectId, 'data-cleanup-jobs', statusFilter],
    queryFn: () => dataCleanupJobsApi.list(projectId, statusFilter),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'pending') ? 5000 : false;
    },
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures'],
    queryFn: () => dataFixturesApi.list(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-cleanup-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'data-dashboard'] });
  };

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => dataCleanupJobsApi.retry(projectId, jobId),
    onSuccess: (job) => {
      message.success(
        job.status === 'done'
          ? t('清理任务重试成功')
          : t('已提交重试，当前状态：{status}', {
              status: enumTagMeta('cleanupStatus', job.status, t).label,
            }),
      );
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const jobs = jobsQuery.data?.items ?? [];
  const environments = environmentsQuery.data?.items ?? [];
  const fixtures = fixturesQuery.data?.items ?? [];
  const envName = (id: string | null) =>
    id ? (environments.find((env) => env.id === id)?.name ?? id.slice(0, 8)) : '-';
  const fixtureName = (id: string | null) =>
    id ? (fixtures.find((item) => item.id === id)?.name ?? id.slice(0, 8)) : '-';

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Select
          allowClear
          placeholder={t('状态')}
          style={{ width: 140 }}
          value={statusFilter}
          onChange={setStatusFilter}
          options={enumOptions('cleanupStatus', t)}
        />
        <Button onClick={() => refresh()}>{t('刷新')}</Button>
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          {t('夹具清理失败会自动进入清理任务队列并延迟重试；可在此查看并手动重试。')}
        </span>
      </Space>

      <Table<DataCleanupJobItem>
        rowKey="id"
        loading={jobsQuery.isLoading}
        dataSource={jobs}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1200 }}
        columns={[
          {
            title: t('任务 ID'),
            dataIndex: 'id',
            width: 110,
            render: (value: string) => (
              <span title={value} style={{ fontFamily: 'monospace', fontSize: 12 }}>
                {value.slice(0, 8)}
              </span>
            ),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => {
              const meta = enumTagMeta('cleanupStatus', value, t);
              return <Tag color={meta.color}>{meta.label}</Tag>;
            },
          },
          {
            title: t('夹具'),
            dataIndex: 'fixtureId',
            width: 180,
            render: (value: string | null) => fixtureName(value),
          },
          {
            title: t('环境'),
            dataIndex: 'environmentId',
            width: 140,
            render: (value: string | null) => envName(value),
          },
          {
            title: t('运行 ID'),
            dataIndex: 'runId',
            width: 110,
            render: (value: string | null) =>
              value ? (
                <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{value.slice(0, 8)}</span>
              ) : (
                '-'
              ),
          },
          {
            title: t('重试次数'),
            width: 100,
            render: (_, record) => `${record.attempts}/${record.maxAttempts}`,
          },
          {
            title: t('计划执行时间'),
            dataIndex: 'scheduledAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('最后错误'),
            dataIndex: 'lastError',
            render: (value: string) =>
              value ? <span style={{ color: '#cf1322' }}>{value}</span> : '-',
          },
          {
            title: t('操作'),
            width: 110,
            fixed: 'right',
            render: (_, record) => (
              <Button
                type="link"
                size="small"
                disabled={!canEdit}
                loading={retryMutation.isPending && retryMutation.variables === record.id}
                onClick={() => retryMutation.mutate(record.id)}
              >
                {t('重试')}
              </Button>
            ),
          },
        ]}
      />
    </div>
  );
}

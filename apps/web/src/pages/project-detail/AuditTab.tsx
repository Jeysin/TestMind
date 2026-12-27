import { useQuery } from '@tanstack/react-query';
import { Table, Tag, Tooltip } from 'antd';
import { formatDateTime, useI18n } from '@/i18n';
import { type AuditLog, auditApi } from '@/services/api';

export function AuditTab({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const auditQuery = useQuery({
    queryKey: ['project', projectId, 'audit-logs'],
    queryFn: () => auditApi.list(projectId),
    retry: false,
  });

  return (
    <div>
      <Table<AuditLog>
        rowKey="id"
        size="small"
        loading={auditQuery.isLoading}
        dataSource={auditQuery.data?.items ?? []}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1140 }}
        columns={[
          {
            title: t('时间'),
            dataIndex: 'createdAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作人'),
            dataIndex: 'actorEmail',
            width: 190,
            ellipsis: true,
            render: (value: string) => value || '-',
          },
          {
            title: t('动作'),
            dataIndex: 'action',
            width: 280,
            ellipsis: { showTitle: false },
            render: (value: string) => (
              <Tooltip title={value} placement="topLeft">
                <Tag style={{ maxWidth: '100%', verticalAlign: 'middle' }}>{value}</Tag>
              </Tooltip>
            ),
          },
          {
            title: t('资源'),
            dataIndex: 'resourceType',
            width: 140,
            ellipsis: true,
            render: (value: string) => value || '-',
          },
          { title: 'Request ID', dataIndex: 'requestId', width: 220, ellipsis: true },
          { title: 'IP', dataIndex: 'ip', width: 130, render: (value: string) => value || '-' },
        ]}
      />
    </div>
  );
}

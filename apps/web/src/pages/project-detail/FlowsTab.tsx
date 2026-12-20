import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Card, Empty, Space, Statistic, Table, Tag, Typography } from 'antd';
import { type SystemFlow, systemModelApi } from '@/services/api';
import { SystemModelActions } from './SystemModelActions';

const RISK_COLORS: Record<string, string> = { high: 'red', medium: 'orange', low: 'green' };

export function FlowsTab({
  projectId,
  role,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  onNavigateTab?: (key: string) => void;
}) {
  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const model = modelQuery.data?.model ?? null;

  if (!model && !modelQuery.isLoading) {
    return (
      <Card>
        <Empty description="尚未接入系统，暂无业务流">
          <Space wrap style={{ marginTop: 8 }}>
            <SystemModelActions projectId={projectId} role={role} />
          </Space>
        </Empty>
      </Card>
    );
  }

  return (
    <div>
      {model && (
        <Card
          title={`${model.title}（v${model.version}）`}
          style={{ marginBottom: 16 }}
          extra={
            <Space>
              <SystemModelActions projectId={projectId} role={role} size="small" />
              {onNavigateTab && (
                <Button size="small" onClick={() => onNavigateTab('endpoints')}>
                  查看接口列表
                </Button>
              )}
            </Space>
          }
        >
          <Space size={32} wrap>
            <Statistic title="业务流" value={model.flows.length} />
            <Statistic title="接口数" value={model.endpoints.length} />
            <Statistic
              title="高风险接口"
              value={model.riskProfile.high}
              valueStyle={{ color: '#cf1322' }}
            />
            <Statistic
              title="中风险接口"
              value={model.riskProfile.medium}
              valueStyle={{ color: '#d46b08' }}
            />
            <Statistic
              title="低风险接口"
              value={model.riskProfile.low}
              valueStyle={{ color: '#389e0d' }}
            />
          </Space>
          <div style={{ marginTop: 12 }}>
            <Tag>来源：{model.sourceType}</Tag>
            <Tag>{model.sourceRef}</Tag>
            <Typography.Text type="secondary">{model.summary}</Typography.Text>
          </div>
        </Card>
      )}

      <Card title="业务流列表">
        <Table<SystemFlow>
          rowKey="id"
          size="small"
          loading={modelQuery.isLoading}
          dataSource={model?.flows ?? []}
          pagination={false}
          expandable={{
            expandedRowRender: (record) => (
              <Space wrap size={4}>
                <Typography.Text type="secondary">关联接口：</Typography.Text>
                {record.endpointRefs.length === 0 ? (
                  <Typography.Text type="secondary">-</Typography.Text>
                ) : (
                  record.endpointRefs.map((ref) => (
                    <Tag key={ref} color="blue">
                      {ref}
                    </Tag>
                  ))
                )}
              </Space>
            ),
          }}
          columns={[
            { title: '业务流', dataIndex: 'name', width: 200 },
            { title: '描述', dataIndex: 'description', render: (value: string) => value || '-' },
            {
              title: '关联接口数',
              width: 120,
              render: (_, record) => record.endpointRefs?.length ?? 0,
            },
            {
              title: '风险',
              dataIndex: 'riskLevel',
              width: 90,
              render: (value: string) => <Tag color={RISK_COLORS[value]}>{value}</Tag>,
            },
          ]}
        />
      </Card>

      {!model && !modelQuery.isLoading && (
        <Alert
          type="info"
          showIcon
          message="导入 OpenAPI 或接入 Git 仓库后，将自动生成业务流与接口列表"
        />
      )}
    </div>
  );
}

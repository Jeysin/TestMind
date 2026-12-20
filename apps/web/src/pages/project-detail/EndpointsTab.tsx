import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import { type SystemEndpoint, systemModelApi } from '@/services/api';
import { SystemModelActions } from './SystemModelActions';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const RISK_COLORS: Record<string, string> = { high: 'red', medium: 'orange', low: 'green' };
const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};

function pretty(value: unknown): string {
  if (value === undefined || value === null) return '-';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function EndpointsTab({
  projectId,
  role,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  onNavigateTab?: (key: string) => void;
}) {
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [keyword, setKeyword] = useState('');
  const [methodFilter, setMethodFilter] = useState<string | undefined>();
  const [detail, setDetail] = useState<SystemEndpoint | null>(null);

  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const { hasActiveTask } = useGenerationTasks(projectId, () => {
    modelQuery.refetch();
  });
  const createTask = useCreateGenerationTask(projectId);
  const model = modelQuery.data?.model ?? null;

  const endpoints = useMemo(() => {
    const list = model?.endpoints ?? [];
    const q = keyword.trim().toLowerCase();
    return list.filter((item) => {
      if (methodFilter && item.method !== methodFilter) return false;
      if (!q) return true;
      return (
        item.path.toLowerCase().includes(q) ||
        (item.summary ?? '').toLowerCase().includes(q) ||
        (item.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [model, keyword, methodFilter]);

  if (!model && !modelQuery.isLoading) {
    return (
      <Card>
        <Empty description="尚未接入系统，暂无接口">
          <Space wrap style={{ marginTop: 8 }}>
            <SystemModelActions projectId={projectId} role={role} />
          </Space>
        </Empty>
      </Card>
    );
  }

  return (
    <div>
      <Card
        title={model ? `${model.title} · 接口列表（${model.endpoints.length}）` : '接口列表'}
        style={{ marginBottom: 16 }}
        extra={
          <Space wrap>
            <SystemModelActions projectId={projectId} role={role} size="small" />
            <Button
              type="primary"
              size="small"
              disabled={!canEdit || !model || hasActiveTask}
              loading={createTask.isPending}
              onClick={() => createTask.mutate({ type: 'api_cases' })}
            >
              AI 生成接口用例
            </Button>
            {onNavigateTab && (
              <Button size="small" onClick={() => onNavigateTab('test-cases')}>
                查看接口用例
              </Button>
            )}
          </Space>
        }
      >
        {model && (
          <div style={{ marginBottom: 12 }}>
            <Tag>来源：{model.sourceType}</Tag>
            <Tag>{model.sourceRef}</Tag>
            <Typography.Text type="secondary">{model.summary}</Typography.Text>
          </div>
        )}
        <Space wrap style={{ marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder="搜索路径 / 说明 / 标签"
            style={{ width: 260 }}
            onSearch={(value) => setKeyword(value)}
            onChange={(event) => {
              if (!event.target.value) setKeyword('');
            }}
          />
          <Select
            allowClear
            placeholder="请求方法"
            style={{ width: 130 }}
            value={methodFilter}
            onChange={setMethodFilter}
            options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => ({
              value: method,
              label: method,
            }))}
          />
          <Typography.Text type="secondary">共 {endpoints.length} 个接口</Typography.Text>
        </Space>
        <Table<SystemEndpoint>
          rowKey="id"
          size="small"
          loading={modelQuery.isLoading}
          dataSource={endpoints}
          pagination={{ pageSize: 20 }}
          columns={[
            {
              title: '方法',
              dataIndex: 'method',
              width: 90,
              render: (value: string) => <Tag color={METHOD_COLORS[value] ?? 'blue'}>{value}</Tag>,
            },
            { title: '路径', dataIndex: 'path' },
            { title: '说明', dataIndex: 'summary', render: (value: string) => value || '-' },
            {
              title: '标签',
              dataIndex: 'tags',
              width: 160,
              render: (value: string[]) =>
                value && value.length > 0 ? (
                  <Space size={4} wrap>
                    {value.map((tag) => (
                      <Tag key={tag}>{tag}</Tag>
                    ))}
                  </Space>
                ) : (
                  '-'
                ),
            },
            {
              title: '鉴权',
              dataIndex: 'requiresAuth',
              width: 80,
              render: (value: boolean) => (value ? '是' : '否'),
            },
            {
              title: '风险',
              dataIndex: 'riskLevel',
              width: 90,
              render: (value: string) => <Tag color={RISK_COLORS[value]}>{value}</Tag>,
            },
            {
              title: '操作',
              width: 110,
              fixed: 'right',
              render: (_, record) => (
                <Button type="link" size="small" onClick={() => setDetail(record)}>
                  查看数据模型
                </Button>
              ),
            },
          ]}
        />
      </Card>

      {!model && !modelQuery.isLoading && (
        <Alert type="info" showIcon message="导入 OpenAPI 或接入 Git 仓库后，将自动生成接口列表" />
      )}

      <Drawer
        title={detail ? `${detail.method} ${detail.path}` : '接口详情'}
        open={Boolean(detail)}
        width={760}
        onClose={() => setDetail(null)}
        destroyOnHidden
      >
        {detail && (
          <div>
            <Descriptions size="small" bordered column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label="方法">
                <Tag color={METHOD_COLORS[detail.method] ?? 'blue'}>{detail.method}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="风险">
                <Tag color={RISK_COLORS[detail.riskLevel]}>{detail.riskLevel}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="路径" span={2}>
                {detail.path}
              </Descriptions.Item>
              <Descriptions.Item label="说明" span={2}>
                {detail.summary || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="鉴权">
                {detail.requiresAuth ? '是' : '否'}
              </Descriptions.Item>
              <Descriptions.Item label="成功状态码">{detail.successCode}</Descriptions.Item>
              <Descriptions.Item label="标签" span={2}>
                {detail.tags && detail.tags.length > 0 ? detail.tags.join('、') : '-'}
              </Descriptions.Item>
            </Descriptions>

            <Card size="small" title="请求参数（Parameters）" style={{ marginBottom: 12 }}>
              {detail.parameters && detail.parameters.length > 0 ? (
                <pre style={{ margin: 0, maxHeight: 280, overflow: 'auto' }}>
                  {pretty(detail.parameters)}
                </pre>
              ) : (
                <Typography.Text type="secondary">无请求参数</Typography.Text>
              )}
            </Card>

            <Card size="small" title="请求数据模型（Request Schema）" style={{ marginBottom: 12 }}>
              {detail.requestSchema ? (
                <pre style={{ margin: 0, maxHeight: 320, overflow: 'auto' }}>
                  {pretty(detail.requestSchema)}
                </pre>
              ) : (
                <Typography.Text type="secondary">未定义请求数据模型</Typography.Text>
              )}
            </Card>

            <Card size="small" title="响应数据模型（Response Schema）">
              {detail.responseSchema ? (
                <pre style={{ margin: 0, maxHeight: 320, overflow: 'auto' }}>
                  {pretty(detail.responseSchema)}
                </pre>
              ) : (
                <Typography.Text type="secondary">未定义响应数据模型</Typography.Text>
              )}
            </Card>
          </div>
        )}
      </Drawer>
    </div>
  );
}
